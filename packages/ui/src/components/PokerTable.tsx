/**
 * The table (phase spine, pot, board and every seat), drawn from the server's redacted `PlayerView`,
 * with `RoomSummary.members` filling chairs the hand did not deal in. A flat felt oval with a rail,
 * seats placed round it by a grid (`seatSlot` in `Seat.tsx`, the PokerTable block of components.css),
 * so no seat can overlap another or the board at any width.
 * DOM order is pot and board, the ring of seats, then the viewer when the hand has one. The undealt
 * ring starts at the reader, the grid places the seats rather than `order`, and the narration region
 * lives in `TableStage`, outside the conditional that renders this, so the first hand is announced.
 */

import { type RoomSummary, unmatchedPartOf } from '@prl/contracts';
import type { ReactElement, ReactNode } from 'react';
import { listCardNames } from '../cards.ts';
import { cx } from '../cx.ts';
import { formatChips, formatIndex, formatUnits } from '../format.ts';
import type { NetBySeat } from '../net-words.ts';
import { lastActionsThisStreet } from '../seat-actions.ts';
import type { PlayerView, PotLayer, SeatView, Street } from '../view-types.ts';
import { CardRow } from './CardRow.tsx';
import { PotDisplay } from './PotDisplay.tsx';
import { RosterSeat, Seat } from './Seat.tsx';
import type { TurnClock } from './TurnTimer.tsx';

/** How a complete hand ended, when the caller knows it but `PlayerView.result` cannot say. */
export type TableTerminalOutcome = 'interrupted' | 'uncontested' | 'showdown';

export interface TableRoster {
  readonly room: Pick<RoomSummary, 'maxSeats' | 'members'>;
  readonly viewerId: string | null;
}

export interface PokerTableProps {
  readonly view: PlayerView;
  readonly roster?: TableRoster;
  readonly title?: string;
  /** `playerId` is opaque and never shown. */
  readonly seatNames?: Readonly<Record<number, string>>;
  readonly highlightedCards?: readonly number[];
  /** Appended to each marked card's accessible name, because the ring is a visual cue only. */
  readonly highlightLabel?: string;
  /** Absent or `null` renders the active seat's other two cues without a ring. */
  readonly turn?: TurnClock | null;
  /** Off by default. Review and the Lab already narrate a hand step by step. */
  readonly showLastActions?: boolean;
  /**
   * The ending a complete hand had. Omit it on live and Lab tables: those infer the same semantics
   * from `street`, `board` and `result`, and a replay passes it because its result is always null.
   */
  readonly terminalOutcome?: TableTerminalOutcome;
  /**
   * Each seat's net for a settled hand. Omit it on a live table, which reads `view.result`; a replay or
   * fixture, whose result is null, passes the nets it has.
   */
  readonly netBySeat?: NetBySeat;
  /**
   * A recorded state, not one waiting for input. The header names who was to act and drops the caution
   * tone, so a replay's past decision does not read as "Your turn" now.
   */
  readonly history?: boolean;
  readonly className?: string;
}

const BOARD_SIZE = 5;

/** Five steps, not the engine's six streets. `showdown` and `complete` are one phase to a reader. */
const PHASES = ['preflop', 'flop', 'turn', 'river', 'showdown'] as const;
type Phase = (typeof PHASES)[number];

const PHASE_OF_STREET: Readonly<Record<Street, Phase>> = {
  preflop: 'preflop',
  flop: 'flop',
  turn: 'turn',
  river: 'river',
  showdown: 'showdown',
  complete: 'showdown',
};

type PhaseState = 'done' | 'current' | 'pending';

/** The viewer first. Done in the DOM, not CSS `order`, because the reading order has to match. */
function rotateToViewer(seats: readonly SeatView[], viewerSeat: number | null): readonly SeatView[] {
  if (viewerSeat === null) return seats;
  const at = seats.findIndex((seat) => seat.seat === viewerSeat);
  if (at <= 0) return seats;
  return [...seats.slice(at), ...seats.slice(0, at)];
}

function namesInHand(
  seats: readonly SeatView[],
  seatNames: PokerTableProps['seatNames'],
  roster: TableRoster | undefined,
): Readonly<Record<number, string>> {
  const names: Record<number, string> = {};
  for (const seat of seats) {
    const name =
      seat.displayName ??
      (roster === undefined
        ? seatNames?.[seat.seat]
        : roster.room.members.find(({ userId }) => userId === seat.playerId)?.displayName);
    if (name !== undefined) names[seat.seat] = name;
  }
  return names;
}

/** The board's accessible name, so it is announced as one group. */
function boardName(board: readonly number[]): string {
  if (board.length === 0) return 'community cards: none dealt yet';
  return `community cards: ${listCardNames(board)}`;
}

interface PhaseSpineProps {
  readonly view: Pick<PlayerView, 'street' | 'board'>;
  readonly outcome: TableTerminalOutcome | null;
}

const PHASE_OF_BOARD: readonly Phase[] = ['preflop', 'preflop', 'preflop', 'flop', 'turn', 'river'];

/**
 * The spine step a hand is on, or for a finished hand the step it ended on. Only a showdown reaches
 * the last step; a pot won uncontested or returned after an interruption ends where betting stopped.
 */
function phaseOf(view: PhaseSpineProps['view'], outcome: TableTerminalOutcome | null): Phase {
  if (view.street === 'complete' && outcome !== null && outcome !== 'showdown') {
    return PHASE_OF_BOARD[view.board.length] ?? 'river';
  }
  return PHASE_OF_STREET[view.street];
}

function PhaseSpine({ view, outcome }: PhaseSpineProps): ReactElement {
  const current = phaseOf(view, outcome);
  const currentAt = PHASES.indexOf(current);
  const over = view.street === 'complete';

  return (
    <ol className="prl-table__spine">
      {PHASES.map((phase, position) => {
        let state: PhaseState = 'pending';
        if (position < currentAt) state = 'done';
        else if (position === currentAt) state = 'current';
        return (
          <li
            className="prl-table__step"
            key={`phase-${phase}`}
            data-state={state}
            /** With an accent underline, heavier weight and hidden text, so not hue alone. */
            {...(state === 'current' ? { 'aria-current': 'step' as const } : {})}
          >
            <span className="prl-table__step-index prl-index" aria-hidden="true">
              {formatIndex(position + 1)}
            </span>
            <span className="prl-table__step-name">{phase}</span>
            {state === 'current' ? (
              <span className="prl-visually-hidden">
                {over ? ' (where the hand ended)' : ' (current phase)'}
              </span>
            ) : null}
            {state === 'done' ? <span className="prl-visually-hidden">{' (done)'}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** Once paid, chips that went back unmatched were never contested, so they are not shown as a pot. */
function potsShown(view: PlayerView): { readonly total: number; readonly pots: readonly PotLayer[] } {
  const result = view.result;
  if (result === null) return { total: view.potTotal, pots: view.pots };
  const back = result.pots.reduce((sum, pot) => sum + unmatchedPartOf(pot, result.pots), 0);
  const pots = view.pots
    .map((pot) => ({ ...pot, amount: pot.amount - unmatchedPartOf(pot, view.pots) }))
    .filter((pot) => pot.amount > 0);
  return { total: view.potTotal - back, pots };
}

/** The most anybody has put in on this street, which a call has to match. None once the pot is paid. */
function currentBet(view: Pick<PlayerView, 'seats' | 'street'>): number {
  if (view.street === 'complete') return 0;
  return Math.max(0, ...view.seats.map((seat) => seat.committedThisStreet));
}

const OUTCOME_BADGE: Readonly<
  Record<TableTerminalOutcome, { readonly label: string; readonly className: string }>
> = {
  interrupted: { label: 'Interrupted', className: 'prl-badge--caution' },
  uncontested: { label: 'No showdown', className: '' },
  showdown: { label: 'Showdown', className: 'prl-badge--accent' },
};

/**
 * A caller's explicit ending wins. Without one the table keeps its established inference, because a
 * Lab fixture or an old consumer can send a complete view with no result payload.
 */
function outcomeOf(
  view: PlayerView,
  explicit: TableTerminalOutcome | undefined,
): TableTerminalOutcome | null {
  if (view.street !== 'complete') return null;
  if (explicit !== undefined) return explicit;
  if (view.result !== null && view.result.showdowns.length === 0) return 'uncontested';
  return 'showdown';
}

function potLabel(view: PlayerView, outcome: TableTerminalOutcome | null): string {
  if (view.street !== 'complete') return 'Pot';
  return outcome === 'interrupted' ? 'Pot returned' : 'Pot paid out';
}

/** Nets, not awards: an award counts a raiser's own uncalled chips, so a +15 fold-out read "won 115". */
function settledNets(view: PlayerView, given: NetBySeat | undefined): NetBySeat {
  if (view.street !== 'complete') return {};
  return given ?? view.result?.netBySeat ?? {};
}

/** By position, the name the plates use. Found by chair: the view lists only dealt-in seats. */
export function toActText(view: Pick<PlayerView, 'toAct' | 'viewerSeat' | 'seats'>, history = false): string {
  if (view.toAct === null) return '';
  if (view.toAct === view.viewerSeat) return history ? 'You to act' : 'Your turn';
  const seat = view.seats.find((candidate) => candidate.seat === view.toAct);
  return seat?.position == null ? `Seat ${String(view.toAct + 1)} to act` : `${seat.position} to act`;
}

function chairOrder(capacity: number, start: number): readonly number[] {
  return Array.from({ length: capacity }, (_, index) => (start + index) % capacity);
}

function readerChair({ room, viewerId }: TableRoster): number {
  return room.members.find((member) => member.userId === viewerId)?.seat ?? 0;
}

export function UndealtTable({
  roster,
  children,
}: {
  readonly roster: TableRoster;
  readonly children: ReactNode;
}): ReactElement {
  const { room, viewerId } = roster;
  const firstChair = readerChair(roster);
  return (
    <div className="prl-table">
      <div className="prl-table__field">
        <div className="prl-table__centre prl-table__centre--undealt">{children}</div>
        <ul aria-label="Table seats" className="prl-table__opponents">
          {chairOrder(room.maxSeats, firstChair).map((chair, index) => (
            <RosterSeat
              key={chair}
              member={room.members.find((member) => member.seat === chair)}
              chair={chair}
              ringIndex={index}
              ringCount={room.maxSeats}
              viewerId={viewerId}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}

export function PokerTable(props: PokerTableProps): ReactElement {
  const { view, title, seatNames, roster, highlightedCards, highlightLabel, terminalOutcome } = props;
  const { turn = null, className, showLastActions = false, history = false } = props;
  const lastActions = showLastActions ? lastActionsThisStreet(view) : {};
  const nets = settledNets(view, props.netBySeat);

  const seats = rotateToViewer(view.seats, view.viewerSeat);
  const handNames = namesInHand(seats, seatNames, roster);
  // Match by player as well as chair because a finished hand can outlast a player's move to a new seat.
  const missing =
    roster?.room.members.filter(
      (member) =>
        member.seat !== null &&
        !view.seats.some((seat) => seat.seat === member.seat || seat.playerId === member.userId),
    ) ?? [];
  const chairs =
    roster !== undefined && missing.length > 0
      ? chairOrder(roster.room.maxSeats, view.viewerSeat ?? readerChair(roster))
      : seats.map((seat) => seat.seat);
  const heading = title ?? `Hand ${formatChips(view.handNumber)}`;
  const headingId = `prl-table-heading-${view.handId}`;
  const board = [...view.board];
  const shown = potsShown(view);
  const bet = currentBet(view);
  const outcome = outcomeOf(view, terminalOutcome);
  // The badge belongs to the explicit replay contract. Inferring one on a live table would add a
  // visual element there too, when the prop was meant to leave those consumers unchanged.
  const outcomeBadge = terminalOutcome === undefined || outcome === null ? null : OUTCOME_BADGE[outcome];

  // A dealt-in viewer's plate sits outside the opponents list. A seated reader the hand skipped stays
  // inside it as a roster plate, so the ring can start there.
  const hero = seats.find((seat) => seat.isSelf) ?? null;

  const highlightProps = {
    ...(highlightedCards === undefined ? {} : { highlightedCards }),
    ...(highlightLabel === undefined ? {} : { highlightLabel }),
  };

  return (
    <section
      className={cx('prl-table', history && 'prl-table--history', className)}
      aria-labelledby={headingId}
    >
      <div className="prl-table__header">
        <h2 className="prl-table__heading" id={headingId}>
          {heading}
        </h2>
        <ul className="prl-table__meta">
          {outcomeBadge === null ? null : (
            <li className={cx('prl-badge', outcomeBadge.className)}>{outcomeBadge.label}</li>
          )}
          <li className="prl-badge">
            {`Blinds ${formatChips(view.config.smallBlind)}/${formatChips(view.config.bigBlind)}`}
          </li>
          {view.toAct === null ? null : <li className="prl-badge">{toActText(view, history)}</li>}
          {view.amountToCall > 0 ? (
            <li className={cx('prl-badge', !history && 'prl-badge--caution')}>
              {`${formatUnits(view.amountToCall)} to call`}
            </li>
          ) : null}
        </ul>
        <PhaseSpine view={view} outcome={outcome} />
      </div>

      <div className="prl-table__field">
        <div className="prl-table__centre">
          {/* Once settled these chips are in the winners' stacks, so a bare "Pot" would count them twice. */}
          <PotDisplay
            total={shown.total}
            pots={shown.pots}
            label={potLabel(view, outcome)}
            seatNames={handNames}
          />
          {bet > 0 ? (
            <p className="prl-table__bet">
              <span className="prl-table__bet-label">
                {'Bet'}
                <span className="prl-visually-hidden">{' this round'}</span>
              </span>{' '}
              <span className="prl-table__bet-value">{formatChips(bet)}</span>
            </p>
          ) : null}
          <div className="prl-table__board">
            <CardRow
              cards={board}
              label={boardName(board)}
              showLabel={false}
              {...highlightProps}
              emptyText="no community cards yet"
              slots={BOARD_SIZE}
              className="prl-card-row--dealing"
            />
          </div>
        </div>

        <ul className="prl-table__opponents">
          {chairs.map((chair, index) => {
            const seat = seats.find((entry) => entry.seat === chair);
            if (seat === undefined) {
              const member = missing.find((entry) => entry.seat === chair);
              return member === undefined ? null : (
                <RosterSeat
                  key={chair}
                  member={member}
                  chair={chair}
                  ringIndex={index}
                  ringCount={chairs.length}
                  viewerId={roster?.viewerId ?? null}
                  missedHand
                />
              );
            }
            return seat.isSelf ? null : (
              <Seat
                key={chair}
                seat={seat}
                street={view.street}
                name={handNames[seat.seat] ?? `Seat ${seat.seat + 1}`}
                ringIndex={index}
                ringCount={chairs.length}
                turn={seat.isToAct ? turn : null}
                lastAction={lastActions[seat.seat] ?? null}
                net={nets[seat.seat] ?? null}
                {...highlightProps}
                as="li"
              />
            );
          })}
        </ul>

        {hero === null ? null : (
          <div className="prl-table__hero">
            <Seat
              seat={hero}
              street={view.street}
              name={handNames[hero.seat] ?? `Seat ${hero.seat + 1}`}
              ringIndex={chairs.indexOf(hero.seat)}
              ringCount={chairs.length}
              turn={hero.isToAct ? turn : null}
              lastAction={lastActions[hero.seat] ?? null}
              net={nets[hero.seat] ?? null}
              {...highlightProps}
              as="div"
            />
          </div>
        )}
      </div>
    </section>
  );
}
