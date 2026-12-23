'use client';

/**
 * One scenario, staged: the situation, the decision, the assumptions, then the analysis.
 *
 * The assumptions are always open on the page, never collapsed (guardrail 3). They follow the buttons
 * so a phone reader reaches the choice first. There is no score and no "correct". The reveal opens
 * with the result in words, then the reasoning, then the way onward. Detail comes after that.
 *
 * Committing posts to `POST /content/scenarios/:id/attempt` from the browser, which holds the CSRF
 * token, and the panel shows the server's `consistentWithAnalysis`, the verdict that was recorded.
 * When the request fails the shared rule runs locally and the panel says so.
 *
 * Committing moves focus to the reveal, because the reader pressed the button. Table types come from
 * `@prl/ui`, so no engine code is one autocomplete away from the browser bundle.
 */

import type {
  CoachReport,
  GlossaryEntry,
  Scenario,
  ScenarioAttemptRequest,
  ScenarioAttemptResponse,
} from '@prl/contracts';
import {
  ActionBar,
  AssumptionList,
  Button,
  Callout,
  CardText,
  Chip,
  CoachPanel,
  formatSignedUnits,
  formatUnits,
  HandGlance,
  type LegalAction,
  Panel,
  type PlayerView,
  PokerTable,
  type TableAction,
} from '@prl/ui';
import { type ReactElement, useEffect, useId, useRef, useState } from 'react';
import { API_PATHS, apiSend, safeFetch } from '../lib/api.ts';
import {
  type Consistency,
  foldAssumptionSentence,
  judgeConsistency,
  nearestPricedSentence,
  readingSpanWords,
  type ScenarioAction,
} from '../lib/consistency.ts';
import { writeToken } from '../lib/guest-session.ts';
import { decidedView } from '../lib/scenario-view.ts';
import {
  allowanceUnits,
  beyondTheCountNote,
  resultSentence,
  verdictRuleSentence,
} from '../lib/verdict-rule.ts';
import { Detail } from './Detail.tsx';
import { FoldEquityControl } from './FoldEquityControl.tsx';
import { GlossaryMeaning } from './GlossaryMeaning.tsx';

export interface ScenarioStageProps {
  readonly scenario: Scenario;
  readonly analysis: CoachReport;
  /**
   * Required, because `judgeConsistency` measures its margin in big blinds and a `CoachReport` does
   * not carry the stakes. Without it the verdict would use the margin for a one-chip blind.
   */
  readonly bigBlind: number;
  readonly view: PlayerView;
  readonly legalActions: readonly LegalAction[];
  readonly seatNames: Readonly<Record<number, string>>;
  readonly glossary: readonly GlossaryEntry[];
  /** Where "next scenario" goes, or null when this is the last one in the current filter. */
  readonly nextHref: string | null;
  /** Absent when the comparison could not price this spot as the Lab shows it. */
  readonly compareHref?: string | undefined;
  /** The lesson on this scenario's topic, or null when no lesson teaches it. */
  readonly lesson?: { readonly href: string; readonly title: string } | null | undefined;
}

interface Committed {
  readonly action: ScenarioAction;
  readonly to: number | null;
}

/**
 * `'unavailable'` means the request could not be made. Not an error, because the shared rule gives
 * the same verdict locally and the panel says which one it shows.
 */
type ServerVerdict =
  | { readonly state: 'pending' }
  | { readonly state: 'unavailable' }
  | {
      readonly state: 'live';
      readonly consistent: boolean;
      readonly reasoning: string;
      readonly recorded: boolean;
    };

const ACTION_WORD: Readonly<Record<ScenarioAction, string>> = {
  fold: 'Fold',
  check: 'Check',
  call: 'Call',
  bet: 'Bet',
  raise: 'Raise',
};

function toCommitted(action: TableAction): Committed {
  if (action.type === 'bet' || action.type === 'raise') return { action: action.type, to: action.to };
  return { action: action.type, to: null };
}

/** The benchmark rows of the Verdict panel, or nothing for an action not judged. See the call site. */
function BenchmarkRows({
  judgement,
  action,
}: {
  readonly judgement: Consistency;
  readonly action: ScenarioAction;
}): ReactElement | null {
  const { behindBenchmarkUnits: behind } = judgement;
  if (behind === null) return null;
  const distance = Number(Math.abs(behind).toFixed(1));
  return (
    <>
      <div className="prl-stage__ev-row">
        <dt className="prl-label">Judged against</dt>
        {/* A fold is judged against the best no-fold row, which can be negative. */}
        {action === 'fold' ? (
          <dd className="prl-stage__ev-value prl-stage__ev-words">
            {`the best row that assumes no folds, worth ${formatSignedUnits(judgement.benchmarkEv, { decimals: 1 })}`}
          </dd>
        ) : (
          <dd className="prl-stage__ev-value">
            <span className="prl-stage__ev-words">folding, worth</span> 0
          </dd>
        )}
      </div>
      <div className="prl-stage__ev-row">
        <dt className="prl-label">Distance from that</dt>
        {distance === 0 ? (
          <dd className="prl-stage__ev-value prl-stage__ev-words">level with it</dd>
        ) : (
          <dd className="prl-stage__ev-value">
            {formatUnits(distance, { decimals: 1 })}{' '}
            <span className="prl-stage__ev-words">{behind > 0 ? 'behind it' : 'ahead of it'}</span>
          </dd>
        )}
      </div>
      {/* Only where it decided the verdict. */}
      {judgement.close ? (
        <div className="prl-stage__ev-row">
          <dt className="prl-label">Allowance</dt>
          <dd className="prl-stage__ev-value prl-stage__ev-words">
            {`Close means within ${allowanceUnits(judgement)}, a quarter of a big blind.`}
          </dd>
        </div>
      ) : null}
    </>
  );
}

function chosenWorth(judgement: Consistency): string {
  if (judgement.chosenEv !== null) return formatSignedUnits(judgement.chosenEv, { decimals: 1 });
  // Left out by the scenario, so "did not price" would read as a gap in the analysis.
  return judgement.setAside ? 'not evaluated in this scenario' : 'the analysis did not price this action';
}

function unpricedChip(judgement: Consistency): string {
  if (judgement.pricing === 'beyond-the-count') return 'The chip count cannot judge this choice';
  if (judgement.setAside) return 'this scenario does not evaluate that action';
  return judgement.pricing === 'sizing-not-priced'
    ? 'this analysis did not price that size'
    : 'this analysis did not price that action';
}

function unpricedNote(judgement: Consistency): string {
  return judgement.setAside
    ? 'The assumptions above set that action aside, so there is nothing to compare it with. This is not a judgement on your decision.'
    : 'The analysis has no figure for your size, so there is nothing to compare it with. This is not a judgement on your decision.';
}

/** What became of the choice: kept, not kept, or still being sent. */
function serverNote(judgement: Consistency, server: ServerVerdict): string | null {
  if (server.state === 'pending') {
    return 'Checking your action. Your browser worked this out by the same rule.';
  }
  if (server.state === 'unavailable') {
    return 'Your decision could not be sent, so nothing was recorded. Your browser worked out this verdict by the same rule.';
  }
  if (!server.recorded) return 'Nothing was recorded, because a guest session could not be started.';
  // "How the verdict works" says what a judged choice leaves on the record. The other has its own note.
  if (judgement.pricing === 'priced' || judgement.pricing === 'beyond-the-count') return null;
  return unpricedNote(judgement);
}

/** The rule in words with this action's numbers, so the figures do not read as contradictions. */
function VerdictRule(props: {
  readonly judgement: Consistency;
  readonly action: ScenarioAction;
  readonly report: CoachReport;
}): ReactElement | null {
  const rule = verdictRuleSentence(props.judgement, props.action, props.report);
  return rule === null ? null : <p className="prl-prose prl-stage__verdict-rule">{rule}</p>;
}

/** The chip and what was recorded, under the result sentence. */
export function VerdictChip({
  judgement,
  action,
  server,
  beyondReason,
}: {
  readonly judgement: Consistency;
  readonly action: ScenarioAction;
  readonly server: ServerVerdict;
  /** What the scenario's fold rests on that chips do not count, when it says so. */
  readonly beyondReason?: string | undefined;
}): ReactElement {
  // The server's answer wins when there is one, because it is the verdict that was recorded.
  const consistent = server.state === 'live' ? server.consistent : judgement.consistent;
  const beyond =
    judgement.pricing === 'beyond-the-count' && beyondReason !== undefined
      ? beyondTheCountNote(judgement, beyondReason)
      : null;
  const note = serverNote(judgement, server);
  return (
    <>
      <div className="prl-stage__verdict">
        {/*
        An action the verdict does not judge gets an `info` chip, and so does a close one. Neither is a
        caution, because the learner made no mistake.
      */}
        {judgement.pricing !== 'priced' ? (
          <Chip tone="info" glyph="?">
            {unpricedChip(judgement)}
          </Chip>
        ) : consistent && judgement.close ? (
          <Chip tone="info" glyph="≈">
            Close either way
          </Chip>
        ) : (
          <Chip tone={consistent ? 'accent' : 'caution'} glyph={consistent ? '=' : '≠'}>
            {consistent ? 'Consistent with the analysis' : 'Not the line the analysis leans towards'}
          </Chip>
        )}
        {/* Shown whatever the server said, because no result sentence stands above it. */}
        {beyond === null ? null : <span className="prl-note">{beyond}</span>}
        {note === null ? null : <span className="prl-note">{note}</span>}
      </div>

      {/* Beside the "did not price that size" chip, the next step. Only a typed or dragged total reaches this. */}
      {judgement.nearestPriced === null ? null : (
        <p className="prl-note">{nearestPricedSentence(action, judgement.nearestPriced, formatUnits)}</p>
      )}
    </>
  );
}

/** The figures the verdict follows from, then the rule, so the reader can check and dispute it. */
export function Verdict({
  judgement,
  action,
  report,
}: {
  readonly judgement: Consistency;
  readonly action: ScenarioAction;
  readonly report: CoachReport;
}): ReactElement {
  return (
    <>
      <dl className="prl-stage__ev">
        <div className="prl-stage__ev-row">
          <dt className="prl-label">Your action is worth</dt>
          <dd
            className={
              judgement.chosenEv === null ? 'prl-stage__ev-value prl-stage__ev-words' : 'prl-stage__ev-value'
            }
          >
            {chosenWorth(judgement)}
          </dd>
        </div>
        {judgement.reading === null ? null : (
          <div className="prl-stage__ev-row">
            <dt className="prl-label">
              {judgement.pricing === 'beyond-the-count' ? 'Counting chips only' : 'One reading of this spot'}
            </dt>
            <dd className="prl-stage__ev-value">
              {formatSignedUnits(judgement.reading.ev, { decimals: 1 })}{' '}
              <span className="prl-stage__ev-words">{`— ${judgement.reading.name}`}</span>
            </dd>
            {judgement.reading.span === null ? null : (
              <dd className="prl-note">{readingSpanWords(judgement.reading.span, formatUnits)}</dd>
            )}
          </div>
        )}
        {/*
          The rule asks whether the action beats folding, so the benchmark rows show it. The distance
          is `behindBenchmarkUnits`, not `shortfallUnits`, which is zero for a consistent action. None
          render for an action the verdict does not judge.
        */}
        <BenchmarkRows judgement={judgement} action={action} />
      </dl>

      <VerdictRule judgement={judgement} action={action} report={report} />
    </>
  );
}

function GlossaryRow({ entry }: { readonly entry: GlossaryEntry }): ReactElement {
  return (
    <div className="prl-stage__glossary-row">
      <dt>{entry.term}</dt>
      <dd>
        <GlossaryMeaning entry={entry} />
        {entry.formula === undefined ? null : (
          <span className="prl-mono prl-stage__glossary-formula">{entry.formula}</span>
        )}
      </dd>
    </div>
  );
}

/** One line each: the lesson behind the spot, the comparison, then the next scenario. */
function Onward({
  lesson,
  compareHref,
  nextHref,
}: Pick<ScenarioStageProps, 'lesson' | 'compareHref' | 'nextHref'>): ReactElement {
  return (
    <div className="prl-stage__onward">
      {lesson === undefined || lesson === null ? null : (
        <a className="prl-btn prl-btn--secondary" href={lesson.href}>
          {`Lesson: ${lesson.title}`}
        </a>
      )}
      {compareHref === undefined ? null : (
        <a className="prl-btn prl-btn--secondary" href={compareHref}>
          Compare this spot against the AI profiles
        </a>
      )}
      {nextHref === null ? null : (
        <a className="prl-btn prl-btn--primary" href={nextHref}>
          Next scenario
        </a>
      )}
    </div>
  );
}

export function ScenarioStage(props: ScenarioStageProps): ReactElement {
  const {
    scenario,
    analysis,
    bigBlind,
    view,
    legalActions,
    seatNames,
    glossary,
    nextHref,
    compareHref,
    lesson,
  } = props;
  const [committed, setCommitted] = useState<Committed | null>(null);
  const [server, setServer] = useState<ServerVerdict>({ state: 'pending' });
  const revealRef = useRef<HTMLDivElement>(null);
  const revealId = useId();

  const decisionId = useId();
  /** Set by "Choose again" and nothing else, so a first render never moves focus. */
  const choseAgain = useRef(false);

  useEffect(() => {
    // Only the reader's own commit makes `committed` non-null.
    if (committed !== null) {
      // Focus without scrolling, then align the reveal's start. A bare focus call left the heading
      // under the sticky bar (360x640), so it uses the document's `--prl-scroll-pad-start` clearance.
      const reveal = revealRef.current;
      reveal?.focus({ preventScroll: true });
      reveal?.scrollIntoView({ block: 'start' });
      return;
    }
    // "Choose again" unmounts the focused button, dropping focus to `<body>`. Focus goes to the first
    // action instead.
    if (!choseAgain.current) return;
    choseAgain.current = false;
    const decision = document.getElementById(decisionId);
    const first =
      decision?.querySelector<HTMLElement>('.prl-action-bar__actions button:not(:disabled)') ??
      decision?.querySelector<HTMLElement>('button:not(:disabled)');
    first?.focus();
  }, [committed, decisionId]);

  /**
   * Grades the committed action on the server, aborting on unmount or a second commit. Sent from the
   * browser, because only it holds the CSRF token and cookie. Every failure is `'unavailable'`.
   */
  useEffect(() => {
    if (committed === null) return;
    const controller = new AbortController();
    setServer({ state: 'pending' });
    void (async () => {
      const token = await writeToken(controller.signal);
      // An abort resolves as a failure, and a late "unavailable" would outlive "Choose again".
      if (controller.signal.aborted) return;
      if (token === null) {
        setServer({ state: 'unavailable' });
        return;
      }
      const attempt = await safeFetch<ScenarioAttemptResponse>(() =>
        apiSend<ScenarioAttemptResponse>(
          'POST',
          API_PATHS.scenarioAttempt(scenario.id),
          {
            action: committed.action,
            ...(committed.to === null ? {} : { to: committed.to }),
          } satisfies ScenarioAttemptRequest,
          { csrfToken: token, signal: controller.signal },
        ),
      );
      if (controller.signal.aborted) return;
      setServer(
        attempt.ok
          ? {
              state: 'live',
              consistent: attempt.data.consistentWithAnalysis,
              reasoning: attempt.data.reasoning,
              recorded: attempt.data.recorded,
            }
          : { state: 'unavailable' },
      );
    })();
    return () => controller.abort();
  }, [committed, scenario.id]);

  const hero = view.seats.find((seat) => seat.isSelf);
  const hole = hero?.holeCards ?? null;
  // The hero's plate is the felt's last row, which can sit under the fold while the buttons show.
  const glance = hole === null ? undefined : <HandGlance hole={hole} board={view.board} labelled />;
  const judgement =
    committed === null
      ? null
      : judgeConsistency(
          analysis,
          committed.action,
          committed.to === null ? undefined : committed.to,
          bigBlind,
          scenario.actionsSetAside,
          scenario.beyondTheCount?.actions,
        );
  const result =
    judgement === null || committed === null
      ? null
      : resultSentence(judgement, committed.action, analysis, scenario.actionsSetAside);

  return (
    <div className="prl-stage">
      {/* 1 and 2 share a block, so a wide stage can set the decision beside the table it prices. */}
      <div className="prl-stage__spot">
        {/* 1. The situation. The question and title are already the page's standfirst and heading. */}
        <Panel title="The situation" headingLevel={2}>
          <p className="prl-note">{scenario.facingAction}</p>
          <PokerTable
            view={committed === null ? view : decidedView(view)}
            seatNames={seatNames}
            title={`The table, ${scenario.street}`}
          />
          <p className="prl-note">
            These cards are set for the example. No hand is dealt, so there is no deck to check.
          </p>
        </Panel>

        {/* 2. The decision. */}
        <Panel title="Your decision" headingLevel={2} id={decisionId}>
          {committed === null ? (
            <>
              <p className="prl-prose">Choose first, then read the analysis. Nothing is scored.</p>
              <ActionBar
                legalActions={legalActions}
                onAct={(action) => setCommitted(toCommitted(action))}
                pot={view.potTotal}
                toCall={view.amountToCall}
                committedThisStreet={hero?.committedThisStreet ?? 0}
                context={glance}
                idleText="This scenario offers no decision to make. That is a fault in the scenario, not something you did."
              />
            </>
          ) : (
            <div className="prl-stage__chosen">
              <p className="prl-stage__chosen-line">
                <span className="prl-label">You chose</span>
                <span className="prl-stage__chosen-action">
                  {ACTION_WORD[committed.action]}
                  {committed.to === null ? '' : ` to ${formatUnits(committed.to)}`}
                </span>
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  choseAgain.current = true;
                  setCommitted(null);
                  // The next commit renders once before its effect resets this, showing the last verdict.
                  setServer({ state: 'pending' });
                }}
              >
                Choose again and compare the other line
              </Button>
            </div>
          )}
        </Panel>
      </div>

      {/* 3. The assumptions. Open on the page, never collapsed, and above every figure they move. */}
      <Panel title="What this analysis assumes" tone="inset" headingLevel={2}>
        <div className="prl-stage__assumptions">
          <AssumptionList
            items={scenario.assumptions}
            headingLevel={3}
            intro="Every number below rests on these. Change one and the numbers change."
          />
        </div>
      </Panel>

      {/* 4. The reveal. */}
      {committed === null || judgement === null ? null : (
        /*
          `aria-label`, not `aria-labelledby` on the Panel. `Panel` puts the id on its `<section>`, so
          the name was the whole panel's text, read on every entry to the landmark.
        */
        <section
          className="prl-stage__reveal"
          id={revealId}
          ref={revealRef}
          tabIndex={-1}
          aria-label="The analysis of your decision"
        >
          <div className="prl-live-region" role="status" aria-live="polite">
            {`The analysis for ${scenario.title} is now shown below your decision.`}
          </div>

          <Panel title="What your choice was worth" headingLevel={2}>
            {result === null ? null : <p className="prl-prose prl-stage__result">{result}</p>}
            <VerdictChip
              judgement={judgement}
              action={committed.action}
              server={server}
              beyondReason={scenario.beyondTheCount?.reason}
            />
          </Panel>

          <Panel title="The reasoning" className="prl-stage__half" headingLevel={2}>
            {scenario.reasoning.split('\n\n').map((paragraph) => (
              <p className="prl-prose" key={paragraph.slice(0, 48)}>
                <CardText text={paragraph} />
              </p>
            ))}
          </Panel>

          <Panel title="Ways this spot is commonly misread" className="prl-stage__half" headingLevel={2}>
            <ul className="prl-stage__mistakes">
              {scenario.commonMistakes.map((mistake) => (
                <li key={mistake.slice(0, 48)}>{mistake}</li>
              ))}
            </ul>
          </Panel>

          {/* Before the detail: on a phone the next step used to sit 6,500px under the result. */}
          <Onward lesson={lesson} compareHref={compareHref} nextHref={nextHref} />

          <Panel title="Optional detail" className="prl-stage__details" headingLevel={2}>
            <Detail summary="How the verdict works">
              <Verdict judgement={judgement} action={committed.action} report={analysis} />

              <Callout tone="note" title="This is a comparison, not a mark">
                {foldAssumptionSentence(analysis)}
                {/* Only when a row was written, which `recorded` says. */}
                {server.state === 'live' && server.recorded ? (
                  <>
                    {' '}
                    There is no score. Your record keeps the action you chose.
                    {judgement.pricing === 'priced'
                      ? ' It notes whether yours matched only where the analysis supports one action.'
                      : null}
                  </>
                ) : null}
              </Callout>
            </Detail>

            {/* Folds move only raise rows here, and a scenario that sets raising aside has none. */}
            {scenario.actionsSetAside?.includes('raise') ? null : <FoldEquityControl report={analysis} />}

            {glossary.length === 0 ? null : (
              <Detail summary="Terms used here">
                <dl className="prl-stage__glossary">
                  {glossary.map((entry) => (
                    <GlossaryRow key={entry.id} entry={entry} />
                  ))}
                </dl>
              </Detail>
            )}
          </Panel>

          <CoachPanel
            report={analysis}
            title="The analysis in full"
            unnestOnPhone
            uncounted={scenario.beyondTheCount?.reason}
          />
        </section>
      )}
    </div>
  );
}
