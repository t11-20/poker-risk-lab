'use client';

/**
 * The hand replay: a scrubbable reconstruction of a recorded hand, with the analysis for each of the
 * reader's own decisions.
 *
 * The only state here is the step index. Each step's `PlayerView` is rebuilt on the server by
 * `src/lib/hand-replay.ts`, so no engine code reaches the browser bundle. An opponent's decision gets
 * an explanation, not an analysis, because a report needs their two cards, which are sealed or belong
 * to another learner.
 *
 * Previous and Next move between the reader's own decisions and the result; the timeline reaches every
 * action. Motion follows section 5.4 and collapses under reduced motion. Focus moves only to rescue the
 * caret when a transport button disables itself, or when a jump button unmounts.
 */

import type { HandReviewResponse } from '@prl/contracts';
import {
  Button,
  browserAbandonedFocus,
  CoachPanel,
  formatHalfWidth,
  formatUnits,
  Metric,
  netWord,
  Panel,
  PokerTable,
  type PokerTableProps,
  pluralise,
  SPLIT_POTS,
  UI_LABELS,
} from '@prl/ui';
import { type ReactElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { type EndingFrame, replayTableOutcome } from '../lib/hand-ending.ts';
import type { HandReplay as Replay, ReplayStep } from '../lib/hand-replay.ts';
import { revealReplayStage, type TimelineSelectionSource } from '../lib/replay-navigation.ts';
import {
  adjacentStop,
  automaticAside,
  automaticSentence,
  endingFrame,
  markerActor,
  markerShort,
  nearestOwnDecision,
  openingStepIndex,
  stepCounter,
} from '../lib/replay-steps.ts';
import { worthALook } from '../lib/worth-a-look.ts';
import { CommitmentVerifier } from './CommitmentVerifier.tsx';
import { DecisionTimeline, type TimelineMarker, type TimelineStreet } from './DecisionTimeline.tsx';

export interface HandReplayProps {
  readonly review: HandReviewResponse;
  readonly replay: Replay;
  readonly sampleNote?: ReactElement | null;
  /** For tests: a server render opens on a decision, so the terminal frame is otherwise unreachable. */
  readonly initialStepIndex?: number;
}

/** Past tense, because a replay describes what happened rather than what is on offer. */
const ACTION_VERB: Readonly<Record<string, string>> = {
  fold: 'folded',
  check: 'checked',
  call: 'called',
  bet: 'bet',
  raise: 'raised to',
};

/** "folded", "raised to 60 units", "called 20 units": the verb and the amount, with no actor. */
function actionPhrase(step: ReplayStep): string {
  const decision = step.decision;
  if (decision === null) return '';
  const verb = ACTION_VERB[decision.action] ?? decision.action;
  const amount =
    decision.action === 'raise' && decision.to !== null
      ? ` ${formatUnits(decision.to)}`
      : decision.amountPaid > 0
        ? ` ${formatUnits(decision.amountPaid)}`
        : '';
  return `${verb}${amount}`;
}

/** The whole sentence a screen reader gets for a marker, and the one the live region carries. */
function markerDescription(step: ReplayStep, replay: Replay): string {
  const decision = step.decision;
  if (decision === null) return endingFrame(replay).announcement;
  const names = replay.seatNames;
  const who = step.isViewerDecision ? 'you' : (names[decision.seat] ?? `seat ${decision.seat + 1}`);
  const automatic = automaticSentence(step);
  const analysis =
    step.analysis !== null
      ? ' An analysis is attached to this decision.'
      : step.isViewerDecision
        ? ' No analysis is attached to this decision.'
        : '';
  return `${decision.street}: ${who} ${actionPhrase(step)}.${automatic}${analysis}`;
}

/**
 * Starts with who is to act because the felt shows the state before their decision. Not a live
 * region, because J6.2 fails a step announced twice.
 */
function stepHeadline(step: ReplayStep, names: Readonly<Record<number, string>>, frame: EndingFrame): string {
  const actor = markerActor(step, names);
  if (actor === null) return frame.headline;
  const pronoun = step.isViewerDecision ? 'you' : 'they';
  const automatic = automaticAside(step);
  return `${actor} to act — ${pronoun} ${actionPhrase(step)}${automatic}.`;
}

/**
 * A glyph plus words visually hidden below 600px, so the name stays "Previous decision" (J6.5 finds
 * it) while the row fits one line at 360px.
 */
function TransportLabel({ glyph, words }: { readonly glyph: string; readonly words: string }): ReactElement {
  return (
    <>
      <span className="prl-replay__step-glyph" aria-hidden="true">
        {glyph}
      </span>
      <span className="prl-replay__step-words">{words}</span>
    </>
  );
}

/** The street word for the transport: "Preflop", "Flop", or "Settled" for the terminal frame. */
function stepStreet(step: ReplayStep): string {
  const key = step.decision === null ? 'settled' : step.decision.street;
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function buildMarkers(replay: Replay): readonly TimelineMarker[] {
  return replay.steps.map((step) => ({
    index: step.index,
    street: step.decision === null ? 'settled' : step.decision.street,
    actor: markerActor(step, replay.seatNames),
    short: markerShort(step, replay),
    description: markerDescription(step, replay),
    isViewer: step.isViewerDecision,
    hasAnalysis: step.analysis !== null,
    isTerminal: step.decision === null,
  }));
}

function buildStreets(replay: Replay): readonly TimelineStreet[] {
  return replay.streets.map((street) => ({
    key: street.key,
    label: street.label,
    phaseNumber: street.phaseNumber,
    markerIndexes: street.stepIndexes,
  }));
}

/** Pot, stack and equity. An opponent's step has no equity, and the tile says why instead of a dash. */
function StepMetrics({ step }: { readonly step: ReplayStep }): ReactElement {
  const analysis = step.analysis;
  const seat = step.view.seats.find((candidate) => candidate.isSelf);
  const interval =
    analysis === null || analysis.equity.confidenceHalfWidthPoints === null
      ? undefined
      : formatHalfWidth(analysis.equity.confidenceHalfWidthPoints);
  const method =
    analysis === null
      ? undefined
      : analysis.equity.method === 'monte-carlo'
        ? `${pluralise(analysis.equity.trials, 'run')} sampled.`
        : `${pluralise(analysis.equity.trials, 'board')}, every one counted.`;
  // Equity over every opponent at once is no one pot's share once an all-in for less splits them.
  const note =
    method !== undefined && analysis?.potOdds.splitAcrossPots === true
      ? `${method} ${SPLIT_POTS.equity}`
      : method;

  return (
    <div className="prl-replay__metrics">
      <Metric label="Pot" value={step.view.potTotal} format="units" countUp size="md" />
      {seat === undefined ? null : (
        <Metric label="Your stack" value={seat.stack} format="units" countUp size="md" />
      )}
      {analysis !== null ? (
        <Metric
          label={UI_LABELS.heroShare}
          value={analysis.equity.heroEquity}
          format="percent"
          countUp
          size="md"
          {...(interval === undefined ? {} : { interval })}
          {...(note === undefined ? {} : { note })}
        />
      ) : step.decision !== null ? (
        <Metric
          label={UI_LABELS.heroShare}
          value={Number.NaN}
          format="percent"
          size="md"
          // `null`, because "— %" reads as a broken figure and the note carries the reason.
          unit={null}
          note="Computed for your own decisions only — see the panel below."
        />
      ) : null}
    </div>
  );
}

/** One settled seat. The sign is in the digits AND in the word, so the colour is the third signal. */
function ResultRow({
  name,
  isBot,
  net,
}: {
  readonly name: string;
  readonly isBot: boolean;
  readonly net: number;
}): ReactElement {
  const sign = net > 0 ? 'positive' : net < 0 ? 'negative' : 'neutral';
  return (
    <div className="prl-replay__result-row">
      <dt>{`${name}${isBot ? ' (bot)' : ''}`}</dt>
      <dd data-sign={sign}>
        {`${net > 0 ? '+' : ''}${formatUnits(net)} `}
        <span className="prl-replay__result-word">{netWord(net)}</span>
      </dd>
    </div>
  );
}

/** Net rows exist only once the server settled them; a live hand's zeroes are placeholders, not results. */
function TerminalPanel({
  review,
  replay,
  frame,
}: {
  readonly review: HandReviewResponse;
  readonly replay: Replay;
  readonly frame: EndingFrame;
}): ReactElement {
  if (!replay.finished) {
    return (
      <Panel title={frame.resultTitle} headingLevel={2}>
        <p className="prl-prose">
          This hand has not finished, so there are no final net figures. The table above is the latest
          recorded state, not a settlement.
        </p>
      </Panel>
    );
  }

  return (
    <Panel title={frame.resultTitle} headingLevel={2}>
      <dl className="prl-replay__result">
        {review.seats.map((seat) => (
          <ResultRow
            key={seat.seat}
            // The replay's names, so the reader's seat is "You" as on the table.
            name={replay.seatNames[seat.seat] ?? seat.displayName}
            isBot={seat.isBot}
            net={seat.net}
          />
        ))}
      </dl>
      <p className="prl-note">
        Net is the change across the whole hand, blinds included. The sign is in the number and the word
        beside it, so it does not depend on noticing a colour.
      </p>
    </Panel>
  );
}

/**
 * Another seat's step. One line and a way back to the reader's own decisions, because the reasoning
 * filled the Coach slot on six of ten steps; it stays, folded.
 */
function OtherSeatPanel({
  name,
  ownStop,
  onJump,
}: {
  readonly name: string;
  readonly ownStop: { readonly index: number; readonly forward: boolean } | null;
  readonly onJump: (index: number) => void;
}): ReactElement {
  return (
    <Panel title="Analysis is only for your own decisions" headingLevel={2}>
      <p className="prl-prose">
        This decision belongs to {name}, and it is not analysed — by design, not because something is missing.
      </p>
      {ownStop === null ? null : (
        <p className="prl-btn-row">
          <Button variant="secondary" size="sm" onClick={() => onJump(ownStop.index)}>
            {ownStop.forward ? 'Next of your decisions' : 'Previous of your decisions'}
          </Button>
        </p>
      )}
      <details className="prl-disclose">
        <summary className="prl-disclose__summary">Why only your own decisions</summary>
        <div className="prl-disclose__body">
          <p className="prl-prose">
            An analysis needs the acting player&rsquo;s two cards. For anybody but you those cards are either
            sealed for good, because they folded and never showed, or they belong to another learner. Whether
            a player who folded was bluffing or holding a monster is the information the whole game is played
            over, and the server will not disclose it after the hand any more than during it.
          </p>
          <p className="prl-prose">
            Picking a plausible hand out of a range and analysing that instead would produce a
            confident-looking report about a spot that never happened. Step to one of your own markers on the
            timeline to see a real one.
          </p>
        </div>
      </details>
    </Panel>
  );
}

/** Outside the sticky band, whose height it would change. On that decision the words replace the button. */
function WorthALook({
  sentence,
  isHere,
  onJump,
}: {
  readonly sentence: string;
  readonly isHere: boolean;
  readonly onJump: () => void;
}): ReactElement {
  return (
    <div className="prl-replay__worth">
      <p>{sentence}</p>
      {isHere ? (
        <span className="prl-replay__worth-here">You are on it</span>
      ) : (
        <Button variant="secondary" size="sm" onClick={onJump}>
          Go to it
        </Button>
      )}
    </div>
  );
}

/** The settled frame rings the winning cards, as the live table does; a decision step rings none. */
function winningHighlight(
  step: ReplayStep,
  replay: Replay,
): Pick<PokerTableProps, 'highlightedCards' | 'highlightLabel'> {
  if (step.decision !== null || replay.winningCards.length === 0) return {};
  return { highlightedCards: replay.winningCards, highlightLabel: 'part of the winning hand' };
}

function ReplayDisclosures({
  shownSeats,
  approximateStacks,
  caption,
  sampleNote,
}: {
  readonly shownSeats: readonly string[];
  readonly approximateStacks: boolean;
  readonly caption: string | null;
  readonly sampleNote: ReactElement | null | undefined;
}): ReactElement | null {
  if (caption === null && shownSeats.length === 0 && !approximateStacks && !sampleNote) return null;

  return (
    <div className="prl-replay__disclosures">
      {caption === null ? null : <p className="prl-replay__caption">{caption}</p>}
      {shownSeats.length === 0 ? null : (
        <p className="prl-replay__caption">
          {`${shownSeats.join(' and ')} showed their cards at the end of this hand,`} so you can see them from
          the first step. The analysis does not use them. It uses the same range of likely hands for each
          opponent, because that is all you knew when you decided.
        </p>
      )}
      {approximateStacks ? (
        <p className="prl-source-note prl-note">
          <span className="prl-label">Estimated stacks</span> This hand had more than one winner, and the
          history does not list the blinds as separate actions. So the replay cannot tell exactly which winner
          paid which blind. The stacks shown are estimates, accurate to within how the pot was split. The pot
          is exact.
        </p>
      ) : null}
      {sampleNote}
    </div>
  );
}

export function HandReplay({ review, replay, sampleNote, initialStepIndex }: HandReplayProps): ReactElement {
  // Opens on the reader's first decision, computed from props so hydration agrees.
  const [stepIndex, setStepIndex] = useState(() => initialStepIndex ?? openingStepIndex(replay));
  const instructionsId = useId();
  /** The transport row. `Button` takes no ref, so the rescue queries this row's two buttons. */
  const transportRef = useRef<HTMLDivElement | null>(null);
  const replayRef = useRef<HTMLDivElement | null>(null);
  const pointerStep = useRef<number | null>(null);
  /** Which control the reader last pressed, so a scrub from the timeline moves nothing. */
  const pressed = useRef<'previous' | 'next' | 'jump' | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `stepIndex` is the TRIGGER, not a value read here — the effect asks the DOM what survived rather than deriving anything from the index. Without it, focus is never rescued at either end of the hand.
  useEffect(() => {
    const which = pressed.current;
    pressed.current = null;
    if (which === null) return;
    const row = transportRef.current;
    if (row === null) return;
    // Each jump button unmounts as it is used. The transport is sticky, so it is on screen.
    if (which === 'jump') {
      const live = row.querySelectorAll<HTMLButtonElement>('button:not([disabled])');
      live[live.length - 1]?.focus({ preventScroll: true });
      return;
    }
    // Chrome blurs a newly disabled button after this effect runs, so the caret may still be on it
    // (J6.5) or already on the document. Both cases rescue to the survivor.
    // If this row grows a third control or remounts, use `ActionBar`'s focus tracking instead.
    const active = document.activeElement;
    const caretOnDisabledControl =
      active instanceof HTMLButtonElement && active.disabled && row.contains(active);
    if (!browserAbandonedFocus() && !caretOnDisabledControl) return;
    row.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  }, [stepIndex]);

  const markers = buildMarkers(replay);
  const streets = buildStreets(replay);
  const total = replay.steps.length;
  // Clamped, because a shorter `steps` could arrive under a stale index.
  const step = replay.steps[Math.min(stepIndex, total - 1)] ?? replay.steps[0];

  useLayoutEffect(() => {
    if (pointerStep.current === null || pointerStep.current !== step?.index) return;
    pointerStep.current = null;
    revealReplayStage(replayRef.current, transportRef.current, window.innerHeight);
  }, [step?.index]);

  if (step === undefined) {
    return (
      <p className="prl-empty">
        This hand has no recorded actions, so there is nothing to replay. That happens when a hand was
        abandoned before anybody acted.
      </p>
    );
  }

  const analysis = step.analysis;
  const counter = stepCounter(step, replay);
  const previousStop = adjacentStop(replay, step.index, -1);
  const nextStop = adjacentStop(replay, step.index, 1);
  const ownStop = step.isViewerDecision ? null : nearestOwnDecision(replay, step.index);
  const worth = worthALook(replay);
  const frame = endingFrame(replay);
  const tableOutcome = step.decision === null ? replayTableOutcome(replay) : null;
  const netBySeat =
    tableOutcome === null || tableOutcome === 'interrupted'
      ? undefined
      : Object.fromEntries(review.seats.map((seat) => [seat.seat, seat.net]));
  // Named on screen, so the reader knows why an opponent's cards show from step one.
  const shownSeats = review.seats
    .filter((seat) => seat.showedDown && seat.holeCards !== null && seat.seat !== replay.viewerSeat)
    .map((seat) => seat.displayName);

  const pickStep = (index: number, via: TimelineSelectionSource): void => {
    if (index === step.index) return;
    pointerStep.current = via === 'pointer' ? index : null;
    setStepIndex(index);
  };

  const jumpTo = (index: number): void => {
    pressed.current = 'jump';
    setStepIndex(index);
  };

  return (
    <div className="prl-replay" ref={replayRef}>
      <div className="prl-replay__transport-column">
        <div className="prl-replay__transport" ref={transportRef}>
          <Button
            variant="secondary"
            size="sm"
            className="prl-replay__step-button"
            disabled={previousStop === null}
            onClick={() => {
              if (previousStop === null) return;
              pressed.current = 'previous';
              setStepIndex(previousStop);
            }}
          >
            <TransportLabel glyph="‹" words="Previous decision" />
          </Button>
          {/* Plain text, not a live region. J6.2 fails a step announced from two places. */}
          <div className="prl-replay__now">
            <p className="prl-replay__position">
              <span className="prl-label">{counter.label}</span>
              <span className="prl-replay__position-value">{counter.value}</span>
              {step.decision === null ? null : (
                <span className="prl-label prl-replay__street">{stepStreet(step)}</span>
              )}
            </p>
            <p className="prl-replay__headline">{stepHeadline(step, replay.seatNames, frame)}</p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="prl-replay__step-button"
            disabled={nextStop === null}
            onClick={() => {
              if (nextStop === null) return;
              pressed.current = 'next';
              setStepIndex(nextStop);
            }}
          >
            <TransportLabel glyph="›" words="Next decision" />
          </Button>
        </div>
      </div>

      {worth === null ? null : (
        <WorthALook
          sentence={worth.sentence}
          isHere={worth.index === step.index}
          onJump={() => jumpTo(worth.index)}
        />
      )}

      {/* Polite, and never focused. The sentence is the same one the marker announces. */}
      <div className="prl-live-region" role="status" aria-live="polite">
        {`Step ${step.index + 1} of ${total}. ${markerDescription(step, replay)} Pot ${formatUnits(
          step.view.potTotal,
        )}.`}
      </div>

      {replay.potDerivationDisagrees ? (
        <div className="prl-error" role="note">
          <p className="prl-error__title">
            <span aria-hidden="true">! </span>
            Error — the reconstruction disagrees with the recorded pot
          </p>
          <p>
            The stacks and street commitments on this table are rebuilt from the action log, and at least one
            step of that rebuild did not add up to the pot the server recorded. The pot figure below is the
            server&rsquo;s and is right; treat the per-seat stacks as unreliable for this hand.
          </p>
        </div>
      ) : null}

      {/* Keyed on the step, so a change replays the transform/opacity keyframe. */}
      <div className="prl-replay__stage" key={step.index}>
        <div className="prl-replay__table-column">
          <PokerTable
            view={step.view}
            seatNames={replay.seatNames}
            title={`Hand ${review.hand.handNumber} — ${step.decision === null ? frame.tableWord : step.decision.street}`}
            history
            {...(tableOutcome === null ? {} : { terminalOutcome: tableOutcome })}
            {...(netBySeat === undefined ? {} : { netBySeat })}
            {...winningHighlight(step, replay)}
          />
        </div>

        <StepMetrics step={step} />
      </div>

      {/* Straight after the figures it explains. On a phone the timeline pushed it 1,200px further down. */}
      {analysis !== null ? (
        <CoachPanel report={analysis} title="Your decision, analysed" />
      ) : step.decision === null ? (
        <TerminalPanel review={review} replay={replay} frame={frame} />
      ) : step.isViewerDecision ? (
        <Panel title="No analysis for this decision" headingLevel={2}>
          <p className="prl-prose">
            This decision is yours, but it has no analysis. A review covers a limited number of decisions per
            hand. It also skips any spot it cannot rebuild exactly. It shows nothing rather than a figure it
            cannot stand behind.
          </p>
        </Panel>
      ) : (
        <OtherSeatPanel
          name={replay.seatNames[step.decision.seat] ?? `seat ${step.decision.seat + 1}`}
          ownStop={ownStop}
          onJump={jumpTo}
        />
      )}

      {/* The key list stays in the description where a touch screen hides it (J6.1). */}
      <div className="prl-replay__rail">
        <p className="prl-note prl-replay__instructions" id={instructionsId}>
          Pick any action to see it.
          <span className="prl-timeline__keys">
            {' '}
            Arrow keys move one action, Page Up and Page Down one round, Home and End to either end.
          </span>
        </p>
        <DecisionTimeline
          markers={markers}
          streets={streets}
          activeIndex={step.index}
          onSelect={pickStep}
          instructionsId={instructionsId}
        />
      </div>

      <ReplayDisclosures
        shownSeats={shownSeats}
        approximateStacks={replay.forcedBetsApproximate}
        caption={step.decision === null ? frame.caption : null}
        sampleNote={sampleNote}
      />

      <CommitmentVerifier
        commitmentRoot={review.commitmentRoot}
        commitmentContext={review.commitmentContext}
        reveal={review.reveal}
        shown={review}
        serverVerification={review.verification}
        interrupted={replay.ending === 'interrupted'}
      />
    </div>
  );
}
