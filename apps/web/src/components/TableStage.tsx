'use client';

/**
 * The play screen's stage: the table, the decision controls and the Coach.
 *
 * Design system section 10 says that at 1280px and up the pot, the player's cards, the price and
 * the Coach's equity figure must be visible at once. The ActionBar is never pinned, because a pinned
 * band covers the block above it (`layout-guarantees.test.ts` asserts
 * no sticky, fixed or absolute on `.prl-play__decision`). Below 600px the Coach is a bottom sheet whose
 * handle is a real `<button>`, and focus entering it expands it (WCAG 2.4.11).
 *
 * Without `onAct` the stage runs from a fixture and says nothing was sent. It never simulates the
 * betting rules, because the server is the only authority on a hand.
 *
 * Three channels speak. The table's narration and whose turn it is are polite, in separate regions
 * because their frames arrive back to back. A refusal is a `role="alert"`, the only assertive one.
 */

import { type CoachReport, potPayout, showdownWinners } from '@prl/contracts';
import {
  ActionBar,
  Button,
  Callout,
  CardRow,
  CoachPanel,
  formatChips,
  HandGlance,
  HandRankings,
  latestAction,
  type NetBySeat,
  type PlayerView,
  PokerTable,
  resolveSizedAction,
  type SizingContext,
  type StyleWithVars,
  streetSummary,
  type TableAction,
  type TableRoster,
  type TurnClock,
  TurnTimer,
  UndealtTable,
  useFocusRescue,
} from '@prl/ui';
import Link from 'next/link';
import {
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import { coachBodyFor, handleWord } from '@/lib/coach-body.ts';
import { coachOpenDelta } from '@/lib/follow-the-table.ts';
import { heldHand } from '@/lib/held-hand.ts';
import { seatName, tableStory } from '@/lib/table-story.ts';
import { turnWarningDelay, turnWarningText } from '@/lib/turn-warning.ts';
// A value import, not a cycle: `use-live-table.ts` imports this file's types with `import type`.
import { spokenDecision } from '@/lib/use-live-table.ts';

/**
 * Pointer-gesture thresholds, not design tokens. How far the sheet visibly moves is clamped in CSS
 * (`--prl-play-sheet-travel` in `styles/play.css`) from the raw delta, `--prl-play-sheet-drag`.
 */
const SWIPE_SLOP_PX = 6;
const SWIPE_COMMIT_PX = 28;

/** `idle` is the lobby. `undealt` is an open table with no hand in progress. */
export type TableStageStatus = 'idle' | 'loading' | 'undealt' | 'ready' | 'error' | 'complete';

/**
 * A decision the caller sent, and what became of it. Only meaningful alongside `onAct`.
 *
 * `pending` and `held` disable the controls. `held` means there is no connection and the caller
 * replays the decision on reconnect. `not-sent` means this page refused it (its own rate limiter, or
 * a frame it could not send), so the controls come back and the message is an alert.
 */
export interface TableSubmission {
  readonly action: TableAction;
  readonly status: 'pending' | 'held' | 'accepted' | 'rejected' | 'not-sent';
  /** The server's own wording where the server had any. */
  readonly message: string;
}

interface TableStagePropsBase {
  readonly view: PlayerView | null;
  readonly report: CoachReport | null;
  readonly turn?: TurnClock | null;
  readonly seatNames?: Readonly<Record<number, string>>;
  readonly announcement?: string;
  /** Empty unless the decision is the reader's. The caller diffs frames (`turnAnnouncementFor`). */
  readonly turnAnnouncement?: string;
  readonly highlightedCards?: readonly number[];
  readonly highlightLabel?: string;
  /** Only for a view whose `result` is null. A live table's plates read the nets from the view. */
  readonly netBySeat?: NetBySeat;
  readonly summary?: readonly string[];
  readonly errorMessage?: string;
  /** What the reader can do before there is a hand to show. */
  readonly idleMessage?: ReactNode;
  readonly idleTitle?: string;
  /** Omit for the fixture path. Acting then disables the controls and says nothing was sent. */
  readonly onAct?: (action: TableAction) => void;
  /** Supplying it hands in-flight state to the caller, which alone knows when a frame was acknowledged. */
  readonly submission?: TableSubmission | null;
  readonly coachUnavailableReason?: string;
  readonly onRetryCoach?: () => void;
  readonly reviewHref?: string | undefined;
  /** Set when the server acted because the clock ran out. See `autoActed` in `lib/use-live-table.ts`. */
  readonly autoActed?: string | null;
  /** For a caller that keeps the band in view. The stage itself never scrolls. */
  readonly decisionRef?: RefObject<HTMLDivElement | null>;
  /** A standing notice for the band, such as out of units. Not announced. */
  readonly decisionNotice?: ReactNode;
  /** Available in the band between hands. Without `onDeal` it is the fixture's, with no table to deal at. */
  readonly dealNext?:
    | { readonly onDeal: () => void }
    | { readonly onDeal?: undefined; readonly disabled: true }
    | undefined;
  readonly idleAction?: ReactNode;
}

/** `undealt` draws the room itself, so it cannot be typed without the roster it draws. */
export type TableStageStatusShape =
  | { readonly status: 'undealt'; readonly roster: TableRoster }
  | { readonly status: Exclude<TableStageStatus, 'undealt'>; readonly roster?: TableRoster };

export type TableStageProps = TableStagePropsBase & TableStageStatusShape;

/** Skeletons at the real content's dimensions, so nothing reflows when the data lands. */
function StageSkeleton(): ReactElement {
  return (
    <div className="prl-play__skeletons">
      <span className="prl-skeleton prl-play__skeleton--header" />
      <span className="prl-skeleton prl-play__skeleton--field" />
      <p className="prl-play__skeleton-note">Loading the table.</p>
    </div>
  );
}

function IdleCopy({
  message,
  title,
  undealt,
}: {
  readonly message: ReactNode;
  readonly title?: string | undefined;
  readonly undealt: boolean;
}): ReactElement {
  return (
    <div className="prl-play__idle-text">
      <p className="prl-play__idle-title">{title ?? (undealt ? 'No hand in progress' : 'No table yet')}</p>
      <p>{message ?? (undealt ? 'No hand is in progress.' : 'Nothing has been dealt yet.')}</p>
    </div>
  );
}

/** The table before anybody asked for one. An empty state, not a skeleton, since nothing is loading. */
function IdleTable({
  message,
  title,
}: {
  readonly message: ReactNode;
  readonly title: string | undefined;
}): ReactElement {
  return (
    <div className="prl-play__idle">
      <div aria-hidden="true" className="prl-play__idle-table">
        {IDLE_SEATS.map((seat) => (
          <span className="prl-play__idle-seat" data-seat={seat} key={seat}>
            {seat === 'you' ? 'You' : null}
          </span>
        ))}
      </div>
      <IdleCopy message={message} title={title} undealt={false} />
    </div>
  );
}

function UndealtIdleTable({
  message,
  roster,
}: {
  readonly message: ReactNode;
  readonly roster: TableRoster;
}): ReactElement {
  return (
    <UndealtTable roster={roster}>
      <IdleCopy message={message} undealt />
    </UndealtTable>
  );
}

const IDLE_SEATS = ['top-left', 'top', 'top-right', 'bottom-right', 'you', 'bottom-left'] as const;

function CoachSkeleton(): ReactElement {
  return (
    <div className="prl-play__skeletons">
      <span className="prl-skeleton prl-play__skeleton--metric" />
      <span className="prl-skeleton prl-play__skeleton--panel" />
      <p className="prl-play__skeleton-note">Loading the analysis.</p>
    </div>
  );
}

/** Not a skeleton, because nothing is arriving. Offers no number without the state it came from. */
function CoachUnavailable({
  reason,
  onRetry,
}: {
  readonly reason: string | undefined;
  readonly onRetry: (() => void) | undefined;
}): ReactElement {
  return (
    <div className="prl-empty">
      <p className="prl-label">No analysis</p>
      <p>{reason ?? 'The Coach appears when it is your turn.'}</p>
      {onRetry === undefined ? null : (
        <Button variant="ghost" size="sm" onClick={onRetry}>
          Refresh the analysis
        </Button>
      )}
    </div>
  );
}

/** What the panel says once the hand is over, in place of any analysis. See `lib/coach-body.ts`. */
function CoachHandOver({ reviewHref }: { readonly reviewHref: string | undefined }): ReactElement {
  return (
    <div className="prl-empty">
      <p className="prl-label">Hand over</p>
      {reviewHref === undefined ? (
        <p>Nothing left to decide.</p>
      ) : (
        <>
          <Link className="prl-btn prl-btn--secondary prl-btn--sm prl-play__coach-review" href={reviewHref}>
            Review this hand
          </Link>
          <p className="prl-play__coach-review-note">Find the review below the table.</p>
        </>
      )}
    </div>
  );
}

interface HeroReadoutProps {
  readonly view: PlayerView;
  readonly turn: TurnClock | null;
}

/** The figures a decision is made from, beside the buttons, since the seat plate can scroll away. */
function HeroReadout({ view, turn }: HeroReadoutProps): ReactElement | null {
  const hero = view.seats.find((seat) => seat.isSelf);
  if (hero === undefined || hero.holeCards === null) return null;

  return (
    <div className="prl-play__hud" data-tour="hole-cards">
      {/* The seat's own clock clips its digits, and is the one in the tree. */}
      {hero.isToAct && turn !== null ? (
        <span aria-hidden="true" className="prl-play__hud-clock">
          <TurnTimer clock={turn} />
        </span>
      ) : null}
      <CardRow cards={hero.holeCards} label="Your cards" size="md" tight />
      <dl className="prl-play__hud-stats">
        <dt className="prl-label">Stack</dt>
        <dd className="prl-play__hud-value">{formatChips(hero.stack)}</dd>
        {hero.committedThisStreet > 0 ? (
          <>
            <dt className="prl-label">
              {'Bet'}
              <span className="prl-visually-hidden">{' this round'}</span>
            </dt>
            <dd className="prl-play__hud-value">{formatChips(hero.committedThisStreet)}</dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

/** This street's actions in one line. Not a live region, because the narration already said each. */
function StreetLine({
  view,
  seatNames,
}: {
  readonly view: PlayerView | null;
  readonly seatNames: Readonly<Record<number, string>> | undefined;
}): ReactElement | null {
  const line = view === null ? null : streetSummary(view, seatNames);
  if (line === null) return null;
  return (
    <p className="prl-play__street">
      <span className="prl-play__street-heading">
        <span className="prl-label">{line.label}</span>
        {line.earlier > 0 ? (
          <span className="prl-play__street-earlier">
            <span aria-hidden="true">{' …'}</span>
            <span className="prl-visually-hidden">{`, after ${String(line.earlier)} earlier,`}</span>
          </span>
        ) : null}
      </span>
      {line.actions.map((phrase, index) => (
        // A street's actions are only appended to, so index plus phrase names one action for good.
        <span key={`${String(line.earlier + index)}:${phrase}`}>
          {index === 0 ? (
            ' '
          ) : (
            <span aria-hidden="true" className="prl-play__street-separator">
              {' · '}
            </span>
          )}
          {index === 0 ? null : <span className="prl-visually-hidden">{'; '}</span>}
          {phrase}
        </span>
      ))}
    </p>
  );
}

interface TableRegionPropsBase {
  readonly view: PlayerView | null;
  readonly turn: TurnClock | null;
  readonly seatNames: Readonly<Record<number, string>> | undefined;
  readonly highlightedCards: readonly number[] | undefined;
  readonly highlightLabel: string | undefined;
  readonly netBySeat: NetBySeat | undefined;
  readonly announcement: string;
  readonly errorMessage: string | undefined;
  readonly idleMessage: ReactNode;
  readonly idleTitle: string | undefined;
  readonly autoActed: string | null;
}

type TableRegionProps = TableRegionPropsBase & TableStageStatusShape;

/** The table, or the empty state, the skeleton or the error that stands in for it. Exactly one. */
function TableRegion(props: TableRegionProps): ReactElement {
  const { view, turn, seatNames, highlightedCards, highlightLabel, netBySeat } = props;
  const { announcement, errorMessage, idleMessage, idleTitle, autoActed } = props;

  return (
    <div className="prl-play__table">
      {/*
        Mounted unconditionally and empty, here rather than in `PokerTable`. A region inserted with its
        first sentence is silent, and a hand's first events and first view land in one commit.
      */}
      <div aria-atomic="true" aria-live="polite" className="prl-live-region" role="status">
        {announcement}
      </div>

      {props.status === 'idle' ? <IdleTable message={idleMessage} title={idleTitle} /> : null}
      {props.status === 'undealt' ? <UndealtIdleTable message={idleMessage} roster={props.roster} /> : null}
      {props.status === 'loading' ? <StageSkeleton /> : null}

      {/*
        `role="alert"` fires on insertion, so the node is mounted only in the error state (WCAG 2.2 SC
        4.1.3). `statusSentence` in `LiveTable.tsx` must not contradict it with "Ready to connect."
      */}
      {props.status === 'error' ? (
        <div className="prl-error" role="alert">
          <p className="prl-error__title">
            <span aria-hidden="true">{'▲ '}</span>
            Error — table unavailable
          </p>
          <p>{errorMessage ?? 'The table could not be reached.'}</p>
        </div>
      ) : null}

      {view === null || props.status === 'loading' || props.status === 'idle' ? null : (
        <PokerTable
          view={view}
          {...(seatNames === undefined ? {} : { seatNames })}
          {...(props.roster === undefined ? {} : { roster: props.roster })}
          {...(highlightedCards === undefined ? {} : { highlightedCards })}
          {...(highlightLabel === undefined ? {} : { highlightLabel })}
          {...(netBySeat === undefined ? {} : { netBySeat })}
          turn={turn}
          showLastActions
        />
      )}

      {/*
        Not a live region, since the narration said it. It stays until the next deal, above the band, so
        the reason a hand was folded is read before Deal.
      */}
      {autoActed === null ? null : (
        <Callout tone="warning" title="The clock ran out">
          {autoActed}
        </Callout>
      )}
    </div>
  );
}

/** Pot by pot only when the bar's one sentence cannot tell it all: several pots, or no sentence. */
function HandSummary({
  summary,
  told,
}: {
  readonly summary: readonly string[];
  readonly told: boolean;
}): ReactElement {
  const note = (
    <p className="prl-play__summary-note">
      One result says little about how well you chose. The hand’s review checks each decision.
    </p>
  );
  if (told) return note;
  return (
    <Callout tone="note" title="How the hand ended">
      <ul className="prl-play__summary">
        {summary.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {note}
    </Callout>
  );
}

function contestedPots(result: NonNullable<PlayerView['result']>): PlayerView['pots'] {
  return result.pots.filter((pot) => pot.eligibleSeats.length >= 2);
}

/** No idle line: the lobby says how to start once, above the table. */
const NO_VIEW_LINE: Readonly<Record<'error' | 'waiting', string>> = {
  error: 'No controls while the table is unreachable.',
  waiting: 'Waiting for the table.',
};

interface DecisionBandProps {
  readonly status: TableStageStatus;
  readonly view: PlayerView | null;
  readonly turn: TurnClock | null;
  readonly seatNames: Readonly<Record<number, string>> | undefined;
  readonly highlightedCards: readonly number[] | undefined;
  readonly highlightLabel: string | undefined;
  readonly submission: TableSubmission | null;
  readonly turnAnnouncement: string;
  readonly isLive: boolean;
  readonly onAct: (action: TableAction) => void;
  readonly decisionRef: RefObject<HTMLDivElement | null> | undefined;
  readonly notice: ReactNode;
  readonly dealNext: TableStageProps['dealNext'];
  readonly idleAction: ReactNode;
  readonly reviewHref: string | undefined;
}

/** Each title names who decided, the server or this browser, so the reader knows to wait or act. */
const SUBMISSION_TITLE: Readonly<Record<TableSubmission['status'], string>> = {
  pending: 'Decision sent',
  held: 'Held — no connection to the table',
  accepted: 'Decision applied',
  rejected: 'The server refused it',
  'not-sent': 'This page did not send it',
};

/** Fates the reader must act on. Only these interrupt, so an alert keeps meaning something. */
const SUBMISSION_ALERTS: ReadonlySet<TableSubmission['status']> = new Set<TableSubmission['status']>([
  'rejected',
  'not-sent',
]);

/** The statuses that keep the controls disabled, because the decision is still in flight. */
const SUBMISSION_IN_FLIGHT: ReadonlySet<TableSubmission['status']> = new Set<TableSubmission['status']>([
  'pending',
  'held',
]);

/**
 * The cards, board, clock and latest action for the bar, until the hand is over. On a phone the band held
 * from a sized decision keeps the plate off the top, so a call or fold needs them here too.
 */
function handGlanceFor(
  view: PlayerView,
  turn: TurnClock | null,
  seatNames: Readonly<Record<number, string>> | undefined,
): ReactElement | null {
  const hero = view.seats.find((seat) => seat.isSelf);
  const hole = hero?.holeCards ?? null;
  if (hole === null || view.street === 'complete') return null;
  return (
    <HandGlance
      hole={hole}
      board={view.board}
      clock={hero?.isToAct === true ? turn : null}
      latest={latestAction(streetSummary(view, seatNames))}
    />
  );
}

/** "A", "A and B", "A, B and C". */
function listed(names: readonly string[]): string {
  const last = names.at(-1) ?? '';
  return names.length < 2 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
}

/**
 * What each showdown winner won or split, by seat. Pots are named only when several were contested,
 * because two seats both marked "won" did not say who won what. A pot only one seat could win is no win.
 */
function winsBySeat(result: NonNullable<PlayerView['result']>): ReadonlyMap<number, string> {
  const contested = contestedPots(result);
  const potName = (index: number): string => {
    if (contested.length === 1) return 'the pot';
    return index === 0 ? 'the main pot' : `side pot ${String(index)}`;
  };
  return new Map(
    showdownWinners(result).map((seat) => {
      const alone: string[] = [];
      const shared: string[] = [];
      for (const { index } of contested) {
        const paid = new Set(
          result.awards.filter((award) => award.potIndex === index).map((award) => award.seat),
        );
        if (paid.has(seat)) (paid.size === 1 ? alone : shared).push(potName(index));
      }
      if (contested.length === 1 && alone.length > 0) return [seat, 'won'];
      const wins = [
        ...(alone.length === 0 ? [] : [`won ${listed(alone)}`]),
        ...(shared.length === 0 ? [] : [`split ${listed(shared)}`]),
      ];
      return [seat, wins.join(' and ')];
    }),
  );
}

function ShowdownGlance({
  view,
  seatNames,
  highlightedCards,
  highlightLabel,
}: Pick<DecisionBandProps, 'seatNames' | 'highlightedCards' | 'highlightLabel'> & {
  readonly view: PlayerView;
}): ReactElement {
  const paidOut = view.result === null ? view.potTotal : potPayout(view.result).total;
  const wins = view.result === null ? null : winsBySeat(view.result);
  const highlights = {
    ...(highlightedCards === undefined ? {} : { highlightedCards }),
    ...(highlightLabel === undefined ? {} : { highlightLabel }),
  };
  return (
    <div className="prl-play__showdown">
      <p className="prl-play__showdown-pot">
        <span className="prl-label">Pot paid out</span> <strong>{formatChips(paidOut)}</strong>
      </p>
      {view.board.length === 0 ? null : (
        <CardRow
          className="prl-play__showdown-board"
          label="Board"
          cards={view.board}
          size="sm"
          tight
          {...highlights}
        />
      )}
      {view.result?.showdowns.map(({ seat, holeCards }) => {
        // The ring's rule in words, because colour alone does not say who won.
        const label = [seatName(view, seat, seatNames), wins?.get(seat)].join(' ').trim();
        return <CardRow key={seat} cards={holeCards} label={label} size="sm" tight {...highlights} />;
      })}
    </div>
  );
}

function committedByReader(view: PlayerView): number {
  return view.seats.find((seat) => seat.isSelf)?.committedThisStreet ?? 0;
}

/** What the action bar sizes from, for the Coach to name its buttons. Undefined where it offers no size. */
function barSizing(view: PlayerView | null): SizingContext | undefined {
  const sized = view === null ? null : resolveSizedAction(view.legalActions);
  if (view === null || sized === null) return undefined;
  return {
    bounds: sized.bounds,
    pot: view.potTotal,
    toCall: view.amountToCall,
    committedThisStreet: committedByReader(view),
  };
}

interface DecisionControlsProps {
  readonly status: TableStageStatus;
  readonly view: PlayerView | null;
  readonly turn: TurnClock | null;
  readonly seatNames: Readonly<Record<number, string>> | undefined;
  readonly highlightedCards: readonly number[] | undefined;
  readonly highlightLabel: string | undefined;
  readonly pending: boolean;
  readonly dealOffer: NonNullable<TableStageProps['dealNext']> | undefined;
  readonly idleAction: ReactNode;
  readonly reviewHref: string | undefined;
  readonly warning: string | null;
  readonly isLive: boolean;
  readonly onAct: (action: TableAction) => void;
}

function DecisionControls({
  status,
  view,
  turn,
  seatNames,
  highlightedCards,
  highlightLabel,
  pending,
  dealOffer,
  idleAction,
  reviewHref,
  warning,
  isLive,
  onAct,
}: DecisionControlsProps): ReactElement | null {
  if (status === 'undealt' || status === 'idle') return null;
  if (view === null) {
    return <p className="prl-play__decision-idle">{NO_VIEW_LINE[status === 'error' ? status : 'waiting']}</p>;
  }
  const self = view.seats.find((seat) => seat.isSelf);
  const hole = self?.status === 'folded' ? null : (self?.holeCards ?? null);
  const held = hole === null || view.street === 'complete' ? null : heldHand(hole, view.board);
  const next =
    dealOffer === undefined ? (
      idleAction
    ) : (
      <Button variant="primary" onClick={dealOffer.onDeal} disabled={dealOffer.onDeal === undefined}>
        Deal the next hand
      </Button>
    );
  // A button, not the card's link, because the review is where the feedback is and Deal skipped past it.
  const review =
    status === 'complete' && reviewHref !== undefined ? (
      <Link className="prl-btn prl-btn--secondary prl-btn--md prl-play__band-review" href={reviewHref}>
        Review this hand
      </Link>
    ) : null;
  return (
    <>
      <ActionBar
        legalActions={view.legalActions}
        onAct={onAct}
        pot={view.potTotal}
        toCall={view.amountToCall}
        committedThisStreet={committedByReader(view)}
        disabled={pending}
        focusFirstTurn={isLive}
        notice={warning === null ? null : <p className="prl-play__clock-warning">{warning}</p>}
        context={
          <>
            {held === null ? null : <p className="prl-play__held">{`You have ${held.name}.`}</p>}
            {handGlanceFor(view, turn, seatNames)}
          </>
        }
        help={
          <>
            <HandRankings current={held?.category ?? null} />
            {/* The same tab would leave the hand, and the clock runs on. */}
            <a className="prl-play__glossary" href="/learn/glossary" target="_blank" rel="noopener">
              Glossary (opens in a new tab)
            </a>
          </>
        }
        idleText={
          status === 'complete'
            ? (tableStory(view, seatNames) ?? 'Hand over.')
            : 'Waiting for another player to act.'
        }
        idleAction={
          review === null ? (
            next
          ) : (
            <div className="prl-btn-row">
              {review}
              {next}
            </div>
          )
        }
      />
      {/* After the sentence and the buttons: what happened and what next come before the cards. */}
      {view.street === 'complete' ? (
        <ShowdownGlance
          view={view}
          seatNames={seatNames}
          highlightedCards={highlightedCards}
          highlightLabel={highlightLabel}
        />
      ) : null}
    </>
  );
}

/** The warning for the reader's own turn, set once when 30 seconds are left and cleared with the turn. */
function useTurnWarning(view: PlayerView | null, turn: TurnClock | null): string | null {
  const acting =
    view !== null && view.legalActions.length > 0 && view.seats.some((s) => s.isSelf && s.isToAct);
  const clock = acting ? turn : null;
  const deadline = clock?.deadlineMs ?? null;
  // Timed from the turn's first frame, so a later frame cannot cancel a warning still to come.
  const first = useRef<{ readonly deadline: number | null; readonly delay: number | null }>({
    deadline: null,
    delay: null,
  });
  if (first.current.deadline !== deadline) first.current = { deadline, delay: turnWarningDelay(clock) };
  const [warnedFor, setWarnedFor] = useState<number | null>(null);
  useEffect(() => {
    const { delay } = first.current;
    if (delay === null || deadline === null) return;
    const handle = window.setTimeout(() => setWarnedFor(deadline), delay);
    return () => window.clearTimeout(handle);
  }, [deadline]);
  if (deadline === null || warnedFor !== deadline) return null;
  return turnWarningText(view?.legalActions.some((action) => action.type === 'check') ?? false);
}

/** Never pinned, see the module comment. */
function DecisionBand(props: DecisionBandProps): ReactElement {
  const { status, view, turn, seatNames, submission, turnAnnouncement, isLive, onAct } = props;
  const { decisionRef, dealNext } = props;
  const pending = submission !== null && SUBMISSION_IN_FLIGHT.has(submission.status);
  const rejected = submission !== null && SUBMISSION_ALERTS.has(submission.status);

  /**
   * Where the caret goes when a decision is submitted. Disabling the focused button blurs it to the
   * document, and `ActionBar`'s own rescue waits for the next frame, which never comes on the fixture
   * path. The acknowledgement says what became of the decision.
   */
  const acknowledgementRef = useRef<HTMLDivElement | null>(null);
  const focus = useFocusRescue();
  const warning = useTurnWarning(view, turn);

  useEffect(() => {
    if (submission !== null) focus.rescue(acknowledgementRef.current);
  }, [submission, focus]);

  /**
   * The band's Deal unmounts when the next hand's first frame lands. The bar's idle line survives that
   * frame; when the reader acts first there is none, and the sizer is the first thing they choose.
   */
  const band = useRef<HTMLDivElement | null>(null);
  const offeringDeal = status === 'complete' && dealNext !== undefined;
  const wasOfferingDeal = useRef(offeringDeal);
  useEffect(() => {
    const dealt = wasOfferingDeal.current && !offeringDeal;
    wasOfferingDeal.current = offeringDeal;
    if (!dealt) return;
    focus.rescue(
      band.current?.querySelector<HTMLElement>('.prl-action-bar__idle') ??
        band.current?.querySelector<HTMLElement>('.prl-action-bar__actions'),
    );
  }, [offeringDeal, focus]);

  const setBand = (node: HTMLDivElement | null): void => {
    band.current = node;
    if (decisionRef !== undefined) decisionRef.current = node;
  };

  return (
    <div
      className="prl-play__decision"
      onBlurCapture={focus.onBlurCapture}
      onFocusCapture={focus.onFocusCapture}
      ref={setBand}
    >
      {/* Mounted empty on first render, because a region that arrives with its text is missed. */}
      <div aria-atomic="true" aria-live="polite" className="prl-live-region" role="status">
        {turnAnnouncement}
      </div>
      {/* Its own parent, because each region must be the first child of an element that always mounts. */}
      <div className="prl-visually-hidden">
        <div aria-atomic="true" aria-live="polite" className="prl-live-region" role="status">
          {warning}
        </div>
      </div>

      {/* Before the plate, so from 46rem it spans the grid and the controls stay on row two. */}
      {status === 'complete' ? null : <StreetLine view={view} seatNames={seatNames} />}

      {view === null || status === 'complete' ? null : <HeroReadout view={view} turn={turn} />}

      {/* A restack can add Deal. Keep it below the reset so it cannot push the focused control down. */}
      {props.notice}

      <DecisionControls
        status={status}
        view={view}
        turn={turn}
        seatNames={seatNames}
        highlightedCards={props.highlightedCards}
        highlightLabel={props.highlightLabel}
        pending={pending}
        dealOffer={offeringDeal ? dealNext : undefined}
        idleAction={props.idleAction}
        reviewHref={props.reviewHref}
        warning={warning}
        isLive={isLive}
        onAct={(action) => {
          focus.claim();
          onAct(action);
        }}
      />

      {/*
        One wrapper gives the focus rescue a single target. `role="status"` with a label, because
        Chrome 151 does not report a focused `group` as the focused node. Rendered only when there is
        something to say. A refusal is wrapped in an alert, which fires on insertion.
      */}
      {submission === null ? null : (
        <div
          aria-label="What happened to your decision"
          className="prl-play__ack"
          ref={acknowledgementRef}
          role="status"
          tabIndex={-1}
        >
          {rejected ? (
            <div role="alert">
              {/* Titled from the status, because this page's own refusal is not the server's. */}
              <Callout
                tone="warning"
                title={isLive ? SUBMISSION_TITLE[submission.status] : 'Nothing was sent'}
              >
                {submission.message}
              </Callout>
            </div>
          ) : (
            <Callout
              // `held` is a warning, not a note, because the table is unreachable.
              tone={isLive && submission.status !== 'held' ? 'note' : 'warning'}
              title={isLive ? SUBMISSION_TITLE[submission.status] : 'Nothing was sent'}
            >
              {submission.message}
            </Callout>
          )}
        </div>
      )}
    </div>
  );
}

/** The Coach: a rail from 900px, a panel from 600px, a bottom sheet below. `styles/play.css` decides. */
interface CoachSheetProps {
  readonly report: CoachReport | null;
  readonly sizing: SizingContext | undefined;
  readonly status: TableStageStatus;
  readonly coachUnavailableReason: string | undefined;
  readonly onRetryCoach: (() => void) | undefined;
  readonly reviewHref: string | undefined;
}

function CoachSheet({
  report,
  sizing,
  status,
  coachUnavailableReason,
  onRetryCoach,
  reviewHref,
}: CoachSheetProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [dragPx, setDragPx] = useState<number | null>(null);
  const dragStart = useRef<number | null>(null);
  const dragMoved = useRef(false);
  const handleRef = useRef<HTMLButtonElement | null>(null);
  const handleRowRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const focus = useFocusRescue();
  const [presses, setPresses] = useState(0);
  const handledPresses = useRef(0);
  const retry =
    onRetryCoach === undefined
      ? undefined
      : (): void => {
          if (bodyRef.current?.contains(document.activeElement)) focus.claim();
          setPresses((count) => count + 1);
          onRetryCoach();
        };

  // The pressed button leaves with the failure. Once per press, so a later unmount moves nothing.
  const retryShown = onRetryCoach !== undefined;
  useEffect(() => {
    if (presses === handledPresses.current) return;
    handledPresses.current = presses;
    if (!retryShown) focus.rescue(bodyRef.current);
  }, [presses, retryShown, focus]);

  useEffect(() => {
    const sheet = sheetRef.current;
    const row = handleRowRef.current;
    if (sheet === null || row === null || typeof ResizeObserver === 'undefined') return;
    const measure = (): void => {
      sheet.style.setProperty('--prl-play-handle-height', `${row.getBoundingClientRect().height}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row, { box: 'border-box' });
    return () => observer.disconnect();
  }, []);

  /** Only where the Coach is a fixed sheet: the open sheet and the row stuck on it hide what is below. */
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!open || sheet === null || window.getComputedStyle(sheet).position !== 'fixed') return;
    const bar = sheet.closest('.prl-play__stage')?.querySelector('.prl-play__decision .prl-action-bar');
    const price = bar?.querySelector('.prl-action-bar__price');
    const row = bar?.querySelector<HTMLElement>('.prl-action-bar__actions');
    if (bar == null || price == null || row == null) return;
    const glance = bar.querySelector('.prl-hand-glance')?.getBoundingClientRect();
    const delta = coachOpenDelta({
      priceTop: price.getBoundingClientRect().top,
      keepBottom:
        glance !== undefined && glance.height > 0 ? glance.bottom : price.getBoundingClientRect().bottom,
      viewTop:
        Number.parseFloat(window.getComputedStyle(document.documentElement).scrollPaddingBlockStart) || 0,
      rowTop: window.innerHeight - sheet.offsetHeight - row.offsetHeight,
      viewHeight: window.innerHeight,
    });
    if (delta !== 0) window.scrollBy({ top: delta, behavior: 'instant' });
  }, [open]);

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>): void => {
    if (!event.isPrimary) return;
    dragStart.current = event.clientY;
    dragMoved.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLButtonElement>): void => {
    const start = dragStart.current;
    if (start === null) return;
    const delta = event.clientY - start;
    if (Math.abs(delta) > SWIPE_SLOP_PX) dragMoved.current = true;
    // Direction only. CSS clamps the distance from tokens.
    setDragPx(open ? Math.max(delta, 0) : Math.min(delta, 0));
  };

  const endDrag = (event: PointerEvent<HTMLButtonElement>): void => {
    const start = dragStart.current;
    dragStart.current = null;
    setDragPx(null);
    if (start === null) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const delta = event.clientY - start;
    if (delta <= -SWIPE_COMMIT_PX) setOpen(true);
    else if (delta >= SWIPE_COMMIT_PX) setOpen(false);
  };

  const onHandleClick = (): void => {
    // A swipe ends with a click on most touch stacks, and committing twice would undo the gesture.
    if (dragMoved.current) {
      dragMoved.current = false;
      return;
    }
    setOpen((current) => !current);
  };

  /** Focus arriving inside a collapsed sheet reveals it, so no control is ever focused off-screen. */
  const onFocusWithin = (event: FocusEvent<HTMLDivElement>): void => {
    if (open) return;
    const target = event.target;
    if (target instanceof Node && handleRef.current?.contains(target) === true) return;
    setOpen(true);
  };

  // Reopen at the start of the analysis even if the reader closed it from deep in the report.
  useEffect(() => {
    if (!open) sheetRef.current?.scrollTo({ top: 0 });
  }, [open]);

  /** Focus left inside a closed sheet is off the screen, so it goes back to the handle. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || !open) return;
    setOpen(false);
    handleRef.current?.focus({ preventScroll: true });
  };

  const body = coachBodyFor(status, report !== null);
  const style: StyleWithVars | undefined =
    dragPx === null ? undefined : { '--prl-play-sheet-drag': `${dragPx}px` };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: onFocus reveals and Escape closes for keyboard users; the control is the <button> inside
    <div
      ref={sheetRef}
      className="prl-play__coach"
      data-tour="coach"
      data-open={open ? 'true' : 'false'}
      style={style}
      onFocus={onFocusWithin}
      onKeyDown={onKeyDown}
    >
      <div className="prl-play__handle-row" ref={handleRowRef}>
        <button
          ref={handleRef}
          type="button"
          className="prl-play__handle"
          aria-expanded={open}
          onClick={onHandleClick}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <span className="prl-play__handle-grip" aria-hidden="true" />
          <span className="prl-play__handle-word">{handleWord(body, open)}</span>
        </button>
      </div>
      {body === 'report' ? (
        <p className="prl-play__handle-note">These numbers rest on assumptions, listed at the bottom.</p>
      ) : null}

      <div className="prl-play__coach-body" ref={bodyRef} tabIndex={-1} onBlurCapture={focus.onBlurCapture}>
        {body === 'hand-over' ? (
          <CoachHandOver reviewHref={reviewHref} />
        ) : body === 'report' && report !== null ? (
          <CoachPanel report={report} sizing={sizing} />
        ) : body === 'skeleton' ? (
          <CoachSkeleton />
        ) : (
          <CoachUnavailable reason={coachUnavailableReason} onRetry={retry} />
        )}
      </div>
    </div>
  );
}

export function TableStage(props: TableStageProps): ReactElement {
  const {
    status,
    view,
    report,
    turn = null,
    seatNames,
    announcement,
    turnAnnouncement = '',
    highlightedCards,
    summary,
    errorMessage,
    idleMessage,
    onAct,
  } = props;
  const highlightLabel = props.highlightLabel;
  const isLive = onAct !== undefined;

  /** The fixture path's own record of a press. Stays null when the caller passes `submission`. */
  const [pressed, setPressed] = useState<TableSubmission | null>(null);
  const submission = props.submission !== undefined ? props.submission : isLive ? null : pressed;

  const act = (action: TableAction): void => {
    if (props.submission === undefined && !isLive) {
      setPressed({
        action,
        status: 'pending',
        message:
          'This table is a typed fixture with no server behind it, so the decision was not applied. ' +
          'The controls are disabled to show the state a real table would be in while it waited for ' +
          'confirmation.',
      });
    }
    if (onAct !== undefined) onAct(action);
  };

  /**
   * On the live path the caller's reducer already folded the decision echo into `announcement`.
   * Prepending it here re-read the echo on every frame, because the region is atomic. Only the
   * fixture path, which sets `pressed`, composes it here.
   */
  const spoken =
    pressed === null ? (announcement ?? '') : `${spokenDecision(pressed.action)} ${announcement ?? ''}`;
  return (
    <div className="prl-play__stage" data-state={status}>
      <div className="prl-play__main">
        <TableRegion
          {...(props.status === 'undealt'
            ? { status: props.status, roster: props.roster }
            : props.roster === undefined
              ? { status: props.status }
              : { status: props.status, roster: props.roster })}
          view={view}
          turn={turn}
          seatNames={seatNames}
          highlightedCards={highlightedCards}
          highlightLabel={highlightLabel}
          netBySeat={props.netBySeat}
          announcement={spoken}
          errorMessage={errorMessage}
          idleMessage={idleMessage}
          idleTitle={props.idleTitle}
          autoActed={props.autoActed ?? null}
        />
        <DecisionBand
          status={status}
          view={view}
          turn={turn}
          submission={submission}
          turnAnnouncement={turnAnnouncement}
          isLive={isLive}
          onAct={act}
          decisionRef={props.decisionRef}
          seatNames={seatNames}
          highlightedCards={highlightedCards}
          highlightLabel={highlightLabel}
          notice={props.decisionNotice}
          dealNext={props.dealNext}
          idleAction={props.idleAction}
          reviewHref={props.reviewHref}
        />
        {status === 'complete' && summary !== undefined && summary.length > 0 ? (
          <HandSummary
            summary={summary}
            told={
              view?.result != null &&
              contestedPots(view.result).length < 2 &&
              tableStory(view, seatNames) !== null
            }
          />
        ) : null}
      </div>

      <CoachSheet
        report={report}
        sizing={barSizing(view)}
        status={status}
        coachUnavailableReason={props.coachUnavailableReason}
        onRetryCoach={props.onRetryCoach}
        reviewHref={props.reviewHref}
      />
    </div>
  );
}
