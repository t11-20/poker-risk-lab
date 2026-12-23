'use client';

/**
 * The live table as React state: one reducer over the server's frames, and the reader's verbs.
 * Everything on screen came from a frame. Nothing here moves a chip on a click, and enabled buttons
 * come only from `view.legalActions`.
 * One `actionId` per decision, replayed unchanged with the same `expectedSequence` across a reconnect,
 * so a dropped response cannot become a second bet. A stale sequence is refused and applies nothing.
 * State is sent whole (ADR 0009), so reconnect just renders the next view. `revision` is monotonic
 * per socket and resets on `welcome`.
 * Announcements are diffed in the reducer, the only place the previous frame exists, so whole-state
 * frames do not make the live region speak on every frame.
 */

import {
  type CoachReport,
  type CreateRoomRequest,
  type ErrorCode,
  inSecondPerson,
  type RoomSummary,
  showdownWinners,
  WS_CLOSE,
  type WsServerMessage,
} from '@prl/contracts';
import type { PlayerView, TableAction, TurnClock } from '@prl/ui';
import { formatUnits } from '@prl/ui/format';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { TableSubmission } from '@/components/TableStage.tsx';
import { ApiRequestError, notifySessionChanged } from './api.ts';
import { ensureSessionWhenBusy, type SignupRetry, STILL_BUSY } from './busy-signup.ts';
import { unreadableCoachReason } from './coach-body.ts';
import { type TableOver, tableOverOf } from './deal-next.ts';
import { SignupBusyError } from './guest-session.ts';
import {
  BOT_TABLE_REQUEST,
  createLegendMatch,
  createRoom,
  FRIENDS_TABLE_REQUEST,
  firstFreeSeat,
  joinRoomByInviteCode,
  type LegendMatch,
  listRooms,
  normaliseInviteCode,
  READER_SEAT,
  type RoomsHeld,
  type TableSession,
  tableOnPageLoad,
} from './table-rooms.ts';
import {
  type CloseMeaning,
  newRequestId,
  openTableSocket,
  type RawSocketFactory,
  type Scheduler,
  type SendOutcome,
  systemScheduler,
  type TableSocketHandle,
  type TableSocketStatus,
  tableSocketUrl,
} from './table-socket.ts';
import {
  createsPracticeTable,
  type PracticeTableInPlay,
  type PracticeTableKind,
  tablesAPressMeets,
} from './table-switch.ts';

/** When the header re-reads the session after a hand settles. */
export const SETTLED_ASK_MS = 1_000;
export const SETTLED_RETRY_MS = 5_000;

/** Where the tab remembers its room, so a reload rejoins instead of creating another table. */
const ROOM_STORAGE_KEY = 'prl.play.roomId';

function rememberRoom(roomId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (roomId === null) window.sessionStorage.removeItem(ROOM_STORAGE_KEY);
    else window.sessionStorage.setItem(ROOM_STORAGE_KEY, roomId);
  } catch {
    // Storage can be disabled or full. Losing it costs one extra room, not correctness.
  }
}

/**
 * "Stay at my bot table" and "Keep my other Legends match" go to that table's page, which resumes the
 * remembered room. A table opened since would be that room, so the one the warning names is remembered
 * first.
 */
export function rememberTableToStayAt(warning: SwitchWarning): void {
  rememberRoom(warning.other.roomId);
}

function rememberedRoom(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(ROOM_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Replayed unchanged across a reconnect. */
export interface PendingDecision {
  readonly action: TableAction;
  readonly actionId: string;
  readonly expectedSequence: number;
  readonly requestId: string;
}

export interface TableState {
  readonly room: RoomSummary | null;
  readonly userId: string | null;
  readonly seat: number | null;
  /** A finished hand is kept across a reconnect's null snapshot; otherwise null means undealt. */
  readonly view: PlayerView | null;
  /** The most recent `state` has no hand in progress. */
  readonly betweenHands: boolean;
  readonly deadlineMs: number | null;
  readonly serverTimeMs: number;
  /**
   * This turn's budget, `deadlineMs - serverTimeMs` from the first frame with this deadline. The server
   * gives a person alone with bots 240s, not the room's 60s, so the room clock is only a floor (see
   * `turnClockFor`).
   */
  readonly turnBudgetMs: number | null;
  /**
   * Set when the server acted because the reader's clock ran out, until the next deal. `wasAutomatic`
   * alone also covers a seat that stood up mid-hand, so this needs `clockExpiredSeat`.
   */
  readonly autoActed: string | null;
  /**
   * The seat a `seatTimedOut` just named, until its automatic action arrives. The server sends that
   * event immediately before the action. A stand-up fold has none. Unknown is never reported as a
   * timeout.
   */
  readonly clockExpiredSeat: number | null;
  /** Resets on `welcome`. */
  readonly revision: number;
  readonly announcement: string;
  /**
   * The deal sentence held back until the forced bets of the same notice. Two writes into one atomic
   * polite region are one announcement. See `onEventFrame`.
   */
  readonly carried: string;
  /**
   * The reader's own turn, separate from `announcement` because `state` and `event` frames for one
   * change race, and one field would let either overwrite the other. Empty when not their turn, so
   * the next turn re-announces.
   */
  readonly turnAnnouncement: string;
  readonly summary: readonly string[];
  /** `key` is the spot the request was SENT for, not the one on screen. See `onCoachFrame`. */
  readonly coach: { readonly key: string; readonly report: CoachReport } | null;
  /** A `coach` frame carries only a `requestId`, so this is the only record of its spot. */
  readonly coachRequest: { readonly requestId: string; readonly key: string } | null;
  /** Why there is no analysis, when the reason is something other than "none was asked for". */
  readonly coachProblem: string | null;
  /** False after Expert Legends or a `coach_not_available` refusal. */
  readonly coachDuringHand: boolean;
  /**
   * The server's own wording for `coach_not_available`, so the panel does not claim an Expert
   * difficulty it never saw, as in a reused room on plain `/play`. Null while Coach is on or when
   * this page chose Expert itself.
   */
  readonly coachRefusal: string | null;
  readonly pending: PendingDecision | null;
  readonly submission: TableSubmission | null;
  /** The server's wording for the last refusal that was not about a decision. */
  readonly notice: string | null;
  /**
   * The contract code beside `notice`, so the UI branches on the code and never on prose. Only
   * `enrolment_required` gets its own treatment today.
   */
  readonly noticeCode: ErrorCode | null;
  /**
   * Set when this client refused a `state` frame for unentitled hole cards. Not `notice`, whose panel
   * says the server refused something. Sticky until `reset`, because a leaking server resends the view.
   */
  readonly dataRefusal: string | null;
}

export const EMPTY_TABLE_STATE: TableState = {
  room: null,
  userId: null,
  seat: null,
  view: null,
  betweenHands: true,
  deadlineMs: null,
  serverTimeMs: 0,
  turnBudgetMs: null,
  autoActed: null,
  clockExpiredSeat: null,
  revision: 0,
  announcement: '',
  carried: '',
  turnAnnouncement: '',
  summary: [],
  coach: null,
  coachRequest: null,
  coachProblem: null,
  coachDuringHand: true,
  coachRefusal: null,
  pending: null,
  submission: null,
  notice: null,
  noticeCode: null,
  dataRefusal: null,
};

export type TableEvent =
  | { readonly kind: 'frame'; readonly frame: WsServerMessage }
  /** `delivery` has no default. Only the caller knows whether the frame went out. */
  | { readonly kind: 'submit'; readonly pending: PendingDecision; readonly delivery: SendOutcome }
  | { readonly kind: 'coachRequested'; readonly requestId: string; readonly key: string }
  | { readonly kind: 'coachFailed'; readonly reason: string }
  | { readonly kind: 'notice'; readonly message: string | null; readonly code?: ErrorCode | null }
  /** Seats, not a sentence, so the reducer owns the wording. */
  | { readonly kind: 'dataRefused'; readonly seats: readonly number[] }
  | { readonly kind: 'reset' };

export function decisionKey(view: PlayerView | null): string {
  return view === null ? '' : `${view.handId}:${String(view.actionSequence)}`;
}

/** Read from the roster, not remembered. */
function seatFrom(room: RoomSummary, userId: string | null): number | null {
  if (userId === null) return null;
  return room.members.find((member) => member.userId === userId)?.seat ?? null;
}

/**
 * Exported and pure so the reducer, hook and tests agree. The server empties `legalActions` for
 * everybody it is not asking, so an empty list means no decision whatever `toAct` says.
 */
export function isViewersTurn(view: PlayerView | null, betweenHands: boolean): boolean {
  if (view === null || betweenHands) return false;
  return view.viewerSeat !== null && view.toAct === view.viewerSeat && view.legalActions.length > 0;
}

/** No Oxford comma, because this is read aloud. */
function listActions(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1] ?? ''}`;
}

function streetPhrase(street: PlayerView['street']): string {
  if (street === 'preflop') return 'preflop';
  if (street === 'showdown' || street === 'complete') return 'at the end of the hand';
  return `on the ${street}`;
}

/**
 * One sentence on the edge, in decision order, instead of four regions racing. No hole cards (already
 * in the accessibility tree) and no equity figure.
 */
export function turnAnnouncementFor(view: PlayerView): string {
  const hero = view.seats.find((seat) => seat.isSelf) ?? null;
  const price = view.amountToCall > 0 ? `${formatUnits(view.amountToCall)} to call` : 'Nothing to call';
  const stack = hero === null ? '' : `, your stack ${formatUnits(hero.stack)}`;
  const actions = listActions(view.legalActions.map((action) => action.type));
  const offer = actions === '' ? '' : ` You can ${actions}.`;
  return `Your turn ${streetPhrase(view.street)}. ${price}. Pot ${formatUnits(view.potTotal)}${stack}.${offer}`;
}

/** Announced once as a state change, never prefixed, since `role="status"` is atomic. */
export function spokenDecision(action: TableAction): string {
  if (action.type === 'bet' || action.type === 'raise') {
    return `You chose to ${action.type} to ${formatUnits(action.to)}.`;
  }
  return `You chose to ${action.type}.`;
}

/**
 * Exported so tests assert the reducer's output rather than a copied literal. No figures. J3.11 in
 * `scripts/ax-assertions.mjs` keys on the ready sentence's opening words. It names the phone handle,
 * since the panel is a collapsed bottom sheet there.
 */
export const COACH_READY_ANNOUNCEMENT =
  'The analysis of this decision is ready in the Coach panel. On a phone it opens from “Show the analysis”.';
export const COACH_FAILED_ANNOUNCEMENT = 'The analysis could not be shown.';
const COACH_REQUEST_PREFIX = 'coach';

/**
 * Must say the table stopped and nothing was staked. Must not claim the cards were kept from anybody,
 * since they reached this browser. See `hole-card-entitlement.ts`.
 */
export function dataRefusalSentence(seats: readonly number[]): string {
  // 1-based, like every other seat number shown to the reader.
  const named = seats.map((seat) => (seat < 0 ? 'an unnumbered seat' : `seat ${String(seat + 1)}`));
  const one = named.length === 1;
  const list = one ? named[0] : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
  return (
    `The table stopped because the server sent this browser the hole cards of ${list} — cards ` +
    `${one ? 'that seat had' : 'those seats had'} not shown and that are not yours. Nothing was ` +
    'staked and no decision was sent. This page refused the frame rather than drawing those cards, ' +
    'but it cannot unsend them, so the right thing to do is to report it: the hand this happened ' +
    'in is not a fair hand for anybody at the table.'
  );
}

/** Refused by this page, not the server. Nothing retries it, so the sentence says what to do. */
const COACH_NOT_SENT: Readonly<Record<'rate-limited' | 'undeliverable', string>> = {
  'rate-limited': 'Not sent: you asked too quickly. Ask again in a moment.',
  undeliverable: 'Not sent: the connection failed. Ask again, and reload the page if it happens twice.',
};

export const DEAL_ANNOUNCEMENT = 'A new hand was dealt.';

type WireEvent = Extract<WsServerMessage, { type: 'event' }>['event'];

/**
 * Events arrive before the same notice's `state` frame, so mid-hand `viewerSeat` is right and null
 * means not dealt in. Falling back to `state.seat` would make a mid-hand sitter the previous occupant.
 */
function readersSeat(state: TableState): number | null {
  const view = state.view;
  if (view !== null && view.street !== 'complete') return view.viewerSeat;
  return state.seat;
}

/**
 * Seatless sentences (blinds, showdown, awards) carry only a name, and names are not unique. Rewrite
 * only when the reader holds a seat, no other member's name contains theirs as a whole word, and
 * every dealt player is a member. Any doubt leaves the server's sentence.
 */
function onlyTheReaderIsNamed(state: TableState, name: string): boolean {
  if (readersSeat(state) === null) return false;
  const members = state.room?.members ?? [];
  const word = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapedName(name)}(?:$|[^\\p{L}\\p{N}])`, 'u');
  const named = members.some((member) => member.userId !== state.userId && word.test(member.displayName));
  if (named) return false;
  const known = new Set(members.map((member) => member.userId));
  return (state.view?.seats ?? []).every((seat) => known.has(seat.playerId));
}

function escapedName(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * The reader's own sentences in the second person. Actions are matched by seat;
 * seatless events only when `onlyTheReaderIsNamed`. Unrecognised sentences are left as written.
 */
function inReadersWords(event: WireEvent, state: TableState): WireEvent {
  const name = state.room?.members.find((member) => member.userId === state.userId)?.displayName ?? null;
  if (name === null) return event;
  if (event.kind === 'action') {
    const own = event.seat === readersSeat(state);
    return own ? { ...event, description: inSecondPerson(event.description, name) } : event;
  }
  if (!onlyTheReaderIsNamed(state, name)) return event;
  switch (event.kind) {
    case 'forcedBets':
      return { ...event, detail: inSecondPerson(event.detail, name) };
    case 'showdown':
    case 'handComplete':
      return { ...event, summaries: event.summaries.map((line) => inSecondPerson(line, name)) };
    default:
      return event;
  }
}

/**
 * `clockExpired` says the preceding `seatTimedOut` named this seat. `ownSeat` lets seat-numbered
 * sentences say "you" to the reader.
 */
function announce(event: WireEvent, clockExpired = false, ownSeat: number | null = null): string {
  const own = ownSeat !== null && 'seat' in event && event.seat === ownSeat;
  switch (event.kind) {
    case 'handStarted':
      return DEAL_ANNOUNCEMENT;
    case 'forcedBets':
      return event.detail;
    case 'action':
      if (!event.wasAutomatic) return event.description;
      return clockExpired
        ? `${event.description} (the clock ran out, so the server acted)`
        : `${event.description} (the server acted for ${own ? 'you' : 'this seat'})`;
    case 'street':
      return event.newCards.length === 0
        ? `The ${event.street}.`
        : `The ${event.street}: ${event.newCards.join(', ')}.`;
    case 'showdown':
      return `Showdown. ${event.summaries.join(' ')}`;
    case 'handComplete':
      return `The hand is complete. ${event.summaries.join(' ')}`;
    case 'playerJoined':
      return `${event.displayName} joined the table.`;
    case 'playerLeft':
      return `${event.displayName} left the table.`;
    case 'seatTimedOut':
      return own
        ? 'You ran out of time and the server acted for you.'
        : `Seat ${String(event.seat + 1)} ran out of time and the server acted for it.`;
    default:
      return '';
  }
}

/**
 * `handStarted` and `forcedBets` are written back to back in one notice, and two writes into one
 * atomic polite region are heard as only the second. So `handStarted` writes nothing and leaves the
 * deal sentence carried onto the forced bets, one write however the frames arrive. Measured by
 * assertion 3.3 in `scripts/ax-assertions.mjs`. 3.17 catches a sentence left stapled to later ones.
 */
function onEventFrame(state: TableState, frame: Extract<WsServerMessage, { type: 'event' }>): TableState {
  if (frame.event.kind === 'handStarted') {
    // No `announcement`, so a `handStarted` in its own commit cannot re-announce the last sentence.
    return { ...state, carried: announce(frame.event), summary: [], autoActed: null, clockExpiredSeat: null };
  }
  // Consumed by the very next event, since `seatTimedOut` and its action are adjacent in one notice.
  const clockExpired =
    frame.event.kind === 'action' && frame.event.wasAutomatic && frame.event.seat === state.clockExpiredSeat;
  const clockExpiredSeat = frame.event.kind === 'seatTimedOut' ? frame.event.seat : null;
  const event = inReadersWords(frame.event, state);
  const sentence = announce(event, clockExpired, readersSeat(state));
  const announcement = state.carried === '' ? sentence : `${state.carried} ${sentence}`;
  const next: TableState = { ...state, announcement, carried: '', clockExpiredSeat };
  if (event.kind === 'showdown') {
    return { ...next, summary: event.summaries };
  }
  if (event.kind === 'handComplete') {
    // Appended to the showdown's lines, never written over them. `showdown` says what was shown and
    // `handComplete` who was paid. `handStarted` empties the list.
    return { ...next, summary: [...state.summary, ...event.summaries] };
  }
  // Only a clock expiry at the reader's seat. A fold after "Stand up" has no `seatTimedOut`.
  if (clockExpired && frame.event.kind === 'action' && frame.event.seat === state.seat) {
    return { ...next, autoActed: AUTO_ACTED_NOTICE };
  }
  return next;
}

/**
 * States the rule (`timeoutAction` in `packages/poker-engine`), because the event carries prose, not a
 * verb, and parsing prose breaks when it is reworded.
 */
export const AUTO_ACTED_NOTICE =
  'Your time ran out, so the table acted for you. It checks when checking is free and folds otherwise. ' +
  'It never puts more units in.';

function onStateFrame(state: TableState, frame: Extract<WsServerMessage, { type: 'state' }>): TableState {
  // An out-of-order frame would draw the past over the present.
  if (frame.revision <= state.revision) return state;

  // Null means the replacement in-memory table has not dealt. A completed hand this tab holds still
  // exists in the archive; an unfinished one died with that table and cannot be acted on.
  const view = frame.view ?? (state.view?.street === 'complete' ? state.view : null);
  const key = decisionKey(view);
  const movedOn = key !== decisionKey(state.view);
  // Mirrors `LiveTable.handInProgress` in `rooms/table.ts`. A finished hand still carries a view, so
  // "no view" alone would leave "Deal the next hand" disabled forever.
  const betweenHands = view === null || view.street === 'complete';
  // The edge, not the level, keyed on the decision key. Two consecutive decisions of the reader's
  // (closing preflop, first to act on the flop) have no frame between them, so "was their turn last
  // frame" would re-speak the dead sentence.
  const wasTurn = isViewersTurn(state.view, state.betweenHands);
  const nowTurn = isViewersTurn(view, betweenHands);
  const sameTurn = wasTurn && !movedOn;
  const turnAnnouncement =
    nowTurn && view !== null ? (sameTurn ? state.turnAnnouncement : turnAnnouncementFor(view)) : '';
  // A new deadline is a new turn. See `turnBudgetMs`.
  const turnBudgetMs =
    frame.deadlineMs === null
      ? null
      : frame.deadlineMs === state.deadlineMs && state.turnBudgetMs !== null
        ? state.turnBudgetMs
        : Math.max(frame.deadlineMs - frame.serverTimeMs, 0);
  return {
    ...state,
    revision: frame.revision,
    room: frame.room,
    seat: seatFrom(frame.room, state.userId),
    view,
    turnAnnouncement,
    betweenHands,
    deadlineMs: frame.deadlineMs,
    serverTimeMs: frame.serverTimeMs,
    turnBudgetMs,
    // An analysis belongs to its spot, so it and its failure reason drop when the spot changes.
    coach: state.coach !== null && state.coach.key === key ? state.coach : null,
    coachProblem: movedOn ? null : state.coachProblem,
    // The request closes with the spot too, so a late answer from the worker is discarded rather than
    // filed under the new spot.
    coachRequest: movedOn ? null : state.coachRequest,
    // A finished decision stops disabling the controls once the hand has actually moved.
    submission: movedOn && state.pending === null ? null : state.submission,
  };
}

function onAckFrame(state: TableState, frame: Extract<WsServerMessage, { type: 'ack' }>): TableState {
  const pending = state.pending;
  if (pending === null || pending.requestId !== frame.requestId) {
    return { ...state, notice: null, noticeCode: null };
  }
  // The server sends the new state before the ack, so a state frame may already have moved past this
  // decision or ended the hand; "the controls come back" would then sit beside controls already back.
  const overtaken =
    state.view !== null &&
    (state.view.street === 'complete' || state.view.actionSequence !== pending.expectedSequence);
  if (overtaken) return { ...state, pending: null, submission: null };
  // No sequence number in the sentence; it means nothing to a person.
  const detail =
    frame.deduplicated === true
      ? 'This decision had already been applied, so the retry counted as the same one. ' +
        'Nothing was staked twice.'
      : 'Done. The buttons return on your next turn.';
  return {
    ...state,
    pending: null,
    submission: { action: pending.action, status: 'accepted', message: detail },
  };
}

function onErrorFrame(state: TableState, frame: Extract<WsServerMessage, { type: 'error' }>): TableState {
  // The turn can end on the server before the request arrives, so the refusal is about a decision this
  // view has left. Only a refusal of the decision still on screen is a failure the reader can retry.
  if (
    frame.error.code === 'hand_not_active' &&
    frame.requestId?.startsWith(`${COACH_REQUEST_PREFIX}-`) === true
  ) {
    const asked = state.coachRequest;
    if (asked === null || asked.requestId !== frame.requestId) return state;
    const current = asked.key === decisionKey(state.view) && isViewersTurn(state.view, state.betweenHands);
    if (!current) return { ...state, coachRequest: null };
  }
  if (state.coachRequest !== null && frame.requestId === state.coachRequest.requestId) {
    const reviewOnly = frame.error.code === 'coach_not_available';
    return {
      ...state,
      coachRequest: null,
      coach: null,
      coachProblem: reviewOnly ? null : frame.error.message,
      coachDuringHand: reviewOnly ? false : state.coachDuringHand,
      // The only thing this client learns about why Coach is off. See `coachRefusal`.
      coachRefusal: reviewOnly ? frame.error.message : state.coachRefusal,
      announcement: reviewOnly
        ? 'The Coach is off during this hand. It is available in review afterwards.'
        : `${COACH_FAILED_ANNOUNCEMENT} ${frame.error.message}`,
    };
  }
  const pending = state.pending;
  // The server's sentence only, no trailing contract token. The code goes in `noticeCode`.
  if (pending === null || pending.requestId !== frame.requestId) {
    return { ...state, notice: frame.error.message, noticeCode: frame.error.code };
  }
  const stale = frame.error.code === 'stale_action_sequence';
  return {
    ...state,
    pending: null,
    submission: {
      action: pending.action,
      status: 'rejected',
      message: stale
        ? 'The hand moved on before this arrived, so the server applied nothing. It refuses to put a ' +
          'decision into a spot you never saw. The table below is the spot as it is now.'
        : `${frame.error.message} Nothing was applied.`,
    },
  };
}

function onFrame(state: TableState, frame: WsServerMessage): TableState {
  switch (frame.type) {
    case 'welcome':
      return {
        ...state,
        userId: frame.userId,
        room: frame.room,
        seat: frame.seat,
        serverTimeMs: frame.serverTimeMs,
        revision: 0,
        notice: null,
        // The request died with the old socket, since the server matches `requestId` per connection.
        // `coach` stays, because its spot has not changed; `onStateFrame` drops it when it does.
        coachRequest: null,
      };
    case 'state':
      return onStateFrame(state, frame);
    case 'event':
      return onEventFrame(state, frame);
    case 'coach':
      return onCoachFrame(state, frame);
    case 'ack':
      return onAckFrame(state, frame);
    case 'error':
      return onErrorFrame(state, frame);
    case 'pong':
      return state;
    default:
      return state;
  }
}

/**
 * Files an analysis under the spot it was REQUESTED for, or drops it. A `coach` frame carries only a
 * `requestId`, and keying on the spot on screen at arrival would print a flop analysis beside a
 * finished hand. `onStateFrame` closes the request when the spot moves, and this refuses any late
 * frame that slips past.
 */
function onCoachFrame(state: TableState, frame: Extract<WsServerMessage, { type: 'coach' }>): TableState {
  const request = state.coachRequest;
  if (request === null || request.requestId !== frame.requestId) return state;
  // Closed either way; no second answer is coming.
  if (request.key !== decisionKey(state.view)) return { ...state, coachRequest: null };
  return {
    ...state,
    coach: { key: request.key, report: frame.report },
    coachRequest: null,
    coachProblem: null,
    // Announce where the analysis is, never a figure, as `ScenarioStage.tsx` does. Below 600px the
    // panel is a collapsed sheet. Only on this path, since a dropped report fills nothing.
    announcement: COACH_READY_ANNOUNCEMENT,
  };
}

/**
 * One sentence per send outcome, each saying what the reader can do, so a reconnect is never
 * announced as delivered. `held` is not lost.
 * `onFrame` replays it on the next `welcome` with the same `actionId`.
 */
const SUBMISSION_FOR: Readonly<Record<SendOutcome, (action: TableAction) => TableSubmission>> = {
  sent: (action) => ({
    action,
    status: 'pending',
    message: 'Sent. Waiting for the table.',
  }),
  disconnected: (action) => ({
    action,
    status: 'held',
    message:
      'Not sent yet: there is no connection. This page holds your decision and sends it when you ' +
      'reconnect. Reloading the page loses it. It counts once only.',
  }),
  'rate-limited': (action) => ({
    action,
    status: 'not-sent',
    message: 'Not sent: you acted too quickly. Nothing was staked. Choose again in a moment.',
  }),
  undeliverable: (action) => ({
    action,
    status: 'not-sent',
    message:
      'Not sent: the connection failed. Nothing was staked. Choose again, and reload the page if it ' +
      'happens twice.',
  }),
};

/**
 * `pending` disables the controls and is what the reconnect replays, so it is kept only for these.
 * Kept after a refusal nothing retries, it would disable the table forever.
 */
const WILL_STILL_BE_SENT: ReadonlySet<SendOutcome> = new Set<SendOutcome>(['sent', 'disconnected']);

export function tableReducer(state: TableState, event: TableEvent): TableState {
  switch (event.kind) {
    case 'frame':
      return onFrame(state, event.frame);
    case 'submit':
      return {
        ...state,
        pending: WILL_STILL_BE_SENT.has(event.delivery) ? event.pending : null,
        // Said whatever became of the frame, since it echoes the reader's own choice. `turnAnnouncement`
        // is left alone, so a refused decision still has its spot's sentence and nothing is said twice.
        announcement: spokenDecision(event.pending.action),
        submission: SUBMISSION_FOR[event.delivery](event.pending.action),
        // The refusal belongs to `submission` only, or "Decision sent" would sit beside an alert
        // saying it was not.
        notice: null,
        noticeCode: null,
      };
    case 'coachRequested':
      // The key is the only record of which decision the answer will be about. See `onCoachFrame`.
      return {
        ...state,
        coachRequest: { requestId: event.requestId, key: event.key },
        coach: null,
        coachProblem: null,
      };
    case 'coachFailed':
      // The request is over. Announced, since silence reads as "still working", and a reason is
      // complete on its own where a figure is not.
      return {
        ...state,
        coachRequest: null,
        coach: null,
        coachProblem: event.reason,
        announcement: `${COACH_FAILED_ANNOUNCEMENT} ${event.reason}`,
      };
    case 'notice':
      return { ...state, notice: event.message, noticeCode: event.code ?? null };
    case 'dataRefused':
      // The view stays as the last frame this client could vouch for, so the reader can report the hand.
      return { ...state, dataRefusal: dataRefusalSentence(event.seats) };
    case 'reset':
      return EMPTY_TABLE_STATE;
    default:
      return state;
  }
}

/**
 * `budgetSeconds` comes from `turnBudgetMs`, with the room's clock as a floor for a page that arrived
 * mid-turn. Rounded UP, because the first frame reads 239,999ms of a 240s turn.
 */
export function turnClockFor(
  state: Pick<TableState, 'deadlineMs' | 'serverTimeMs' | 'turnBudgetMs' | 'room' | 'betweenHands'>,
): TurnClock | null {
  if (state.deadlineMs === null || state.room === null || state.betweenHands) return null;
  const served = state.turnBudgetMs === null ? 0 : Math.ceil(state.turnBudgetMs / 1000);
  return {
    deadlineMs: state.deadlineMs,
    serverTimeMs: state.serverTimeMs,
    budgetSeconds: Math.max(served, state.room.actionTimeoutSeconds),
  };
}

// ---------------------------------------------------------------------------
// Setup, as a small machine
// ---------------------------------------------------------------------------

export type SetupPhase =
  /** The reader has not opted in. */
  | 'idle'
  | 'preparing'
  /** The socket owns what happens next. */
  | 'ready'
  | 'failed';

/**
 * "Deal me in" takes the seat and asks for the first deal, each only after the server confirmed the
 * step before. A step is sent on the transition OUT of `wantSeat`, so re-runs on every frame and
 * `welcome` send it at most once per press. Every in-flight state exits to `off` (a refusal, a failed
 * send, the socket leaving `live`), so the manual buttons always come back. Only `start` sets it.
 */
export type DealIn = 'off' | 'wantSeat' | 'sitSent' | 'dealSent';

export interface DealInSnapshot {
  readonly live: boolean;
  /** `notice` set means the server refused something that was not a decision. */
  readonly table: Pick<TableState, 'seat' | 'betweenHands' | 'notice' | 'revision' | 'room' | 'userId'>;
  readonly readerSeat: number | null;
}

export type DealInSend = { readonly kind: 'sit'; readonly seat: number } | { readonly kind: 'deal' } | null;

const STAY = (next: DealIn): { readonly next: DealIn; readonly send: DealInSend } => ({ next, send: null });

/**
 * Pure, so `test/deal-me-in.test.ts` drives it with real frames (no renderer, ADR 0008). A seat
 * already held or a hand already in progress converge on the same end state without sending.
 */
export function dealInStep(
  step: DealIn,
  seen: DealInSnapshot,
): { readonly next: DealIn; readonly send: DealInSend } {
  const { table } = seen;
  if (step === 'off') return STAY('off');
  if (table.notice !== null) return STAY('off');
  // Never deal for a reader the roster shows at stack 0: the server deals them out, and an older
  // server would settle the bots-only hand's 0 back over a units reset. Ends at `off`, which brings
  // back the manual buttons and the out-of-units notice.
  // Nor when nobody else has units, which the server refuses.
  const deal: ReturnType<typeof STAY> =
    outOfUnits(table) || tableOverOf(table) !== null
      ? STAY('off')
      : { next: 'dealSent', send: { kind: 'deal' } };
  if (step === 'wantSeat') {
    if (!seen.live) return STAY('wantSeat');
    // `welcome` carries no view, so `betweenHands` is stale until a `state` frame (revision > 0), and
    // reading it earlier would send a deal into a hand in progress.
    if (table.revision === 0) return STAY('wantSeat');
    if (table.seat === null) {
      return seen.readerSeat === null
        ? STAY('off')
        : { next: 'sitSent', send: { kind: 'sit', seat: seen.readerSeat } };
    }
    return table.betweenHands ? deal : STAY('off');
  }
  if (!seen.live) return STAY('off');
  if (step === 'sitSent') {
    if (table.seat === null) return STAY('sitSent');
    return table.betweenHands ? deal : STAY('off');
  }
  return table.betweenHands ? STAY('dealSent') : STAY('off');
}

/**
 * At stack 0 the server deals the reader out but keeps them seated, and nothing said so. Read off the
 * roster, because a seat waiting for the big blind is also absent from the view.
 */
export function outOfUnits(table: Pick<TableState, 'room' | 'userId' | 'seat'>): boolean {
  if (table.room === null || table.userId === null || table.seat === null) return false;
  const me = table.room.members.find((member) => member.userId === table.userId);
  return me !== undefined && me.seat !== null && me.stack <= 0;
}

export type JoinPhase =
  | { readonly state: 'idle' }
  | { readonly state: 'joining' }
  /** The field keeps what was typed so it can be corrected. */
  | { readonly state: 'refused'; readonly message: string }
  | { readonly state: 'joined'; readonly roomName: string };

/** Two kinds, not a boolean, so the panel never states Expert for a server refusal. */
export type CoachOff =
  /** This page opened an Expert Legends match itself. */
  | { readonly kind: 'expertLegends' }
  /**
   * The server refused with `coach_not_available`, which carries no difficulty. `serverReason` is the
   * API's own wording.
   */
  | { readonly kind: 'refusedByServer'; readonly serverReason: string };

/** A busy sign-up while `phase` is `preparing`, or its end after the last try, with `phase` back at `idle`. */
export type BusySignup = SignupRetry | { readonly state: 'stillBusy'; readonly message: string };

export interface LiveTable {
  readonly phase: SetupPhase;
  readonly busySignup: BusySignup | null;
  readonly waitingTable: boolean;
  /** Reconnecting on load to this tab's table, while `phase` stays `idle`. See `tableOnPageLoad`. */
  readonly resuming: boolean;
  readonly status: TableSocketStatus | null;
  readonly closed: CloseMeaning | null;
  readonly setupError: string | null;
  readonly displayName: string | null;
  /**
   * Only for a room THIS page just created. The server stores only `sha256(code)`, so it is held in
   * React state and written nowhere (no storage, no URL). Null when a room was reused.
   */
  readonly inviteCode: string | null;
  readonly join: JoinPhase;
  readonly table: TableState;
  readonly turn: TurnClock | null;
  readonly report: CoachReport | null;
  readonly coachProblem: string | null;
  /** Null while live Coach is on. The copy lives in `app/play/LiveTable.tsx`. */
  readonly coachOff: CoachOff | null;
  readonly seatNames: Readonly<Record<number, string>>;
  readonly highlightedCards: readonly number[];
  readonly isMyTurn: boolean;
  /** The seat `sit()` will ask for, or null when every seat is taken. */
  readonly readerSeat: number | null;
  readonly dealingIn: boolean;
  /** Seated at stack 0, so the server deals every hand without the reader. */
  readonly outOfUnits: boolean;
  /** Between hands with nobody else holding units, so no hand can be dealt. */
  readonly tableOver: TableOver | null;
  /** Set when "Deal me in" would close the reader's other practice table. Nothing was opened or closed. */
  readonly switchWarning: SwitchWarning | null;
  /** Session, room, socket, then the seat and the first deal. Safe to call twice. */
  readonly start: () => void;
  /** The press again, closing the other table. */
  readonly confirmSwitch: () => void;
  readonly keepOtherTable: () => void;
  /** Before following the link back to the table the warning names. */
  readonly stayAtOtherTable: () => void;
  /** Abandons the remembered room, builds a fresh bot table or match, then sits and deals. */
  readonly startFreshTable: () => void;
  /**
   * Separate from `startFreshTable` because the bot table is full by construction, so its code would
   * only earn a `room_full`.
   */
  readonly startPrivateTable: () => void;
  readonly joinByInviteCode: (code: string) => void;
  readonly sit: () => void;
  readonly stand: () => void;
  readonly deal: () => void;
  readonly act: (action: TableAction) => void;
  readonly askCoach: () => void;
}

export interface SwitchWarning {
  readonly other: PracticeTableInPlay;
  readonly starting: PracticeTableKind;
  /** The new table's units. Nothing carries over from the other one. */
  readonly startsWith: number;
}

export interface UseLiveTableOptions {
  /** Test seams. The browser supplies none of these. */
  readonly socketFactory?: RawSocketFactory;
  readonly scheduler?: Scheduler;
  readonly url?: string;
  /** When set, open a Legends match against these profiles instead of the generic bot table. */
  readonly legendMatch?: LegendMatch;
}

/** Bots are named by the server, never here. */
function namesFor(room: RoomSummary | null): Readonly<Record<number, string>> {
  if (room === null) return {};
  const names: Record<number, string> = {};
  for (const member of room.members) {
    if (member.seat !== null) names[member.seat] = member.displayName;
  }
  return names;
}

/** Each showdown winner's best five; a seat paid only from pots it alone was eligible for lost. */
export function winningCards(view: PlayerView | null): readonly number[] {
  const result = view?.result ?? null;
  if (result === null) return [];
  const winners = new Set(showdownWinners(result));
  return result.showdowns.filter((showdown) => winners.has(showdown.seat)).flatMap((s) => [...s.bestFive]);
}

/** Only `ApiRequestError` is worded for a reader. Any other error is for the console. */
export function refusalSentence(cause: unknown): string {
  if (cause instanceof ApiRequestError) return cause.message;
  console.error(cause);
  return 'Something went wrong. Try again.';
}

/** Busy ends at `idle`, not `failed`, whose button is "Try again" and whose alert says the table broke. */
function setupFailure(
  cause: unknown,
  request: CreateRoomRequest,
): Pick<LiveTable, 'phase' | 'busySignup' | 'setupError'> {
  if (!(cause instanceof SignupBusyError)) {
    return { phase: 'failed', busySignup: null, setupError: refusalSentence(cause) };
  }
  const message = request === FRIENDS_TABLE_REQUEST ? STILL_BUSY.private : STILL_BUSY.dealIn;
  return { phase: 'idle', busySignup: { state: 'stillBusy', message }, setupError: null };
}

/**
 * Not `failed`. A wrong code must not throw away a table the reader may be sitting at. There the status
 * line is about that table, so a busy sign-up is said by the field instead.
 */
function joinFailure(cause: unknown, atTable: boolean): Pick<LiveTable, 'phase' | 'busySignup' | 'join'> {
  const busy = cause instanceof SignupBusyError;
  const message = busy ? STILL_BUSY.join : refusalSentence(cause);
  if (atTable) return { phase: 'ready', busySignup: null, join: { state: 'refused', message } };
  return busy
    ? { phase: 'idle', busySignup: { state: 'stillBusy', message }, join: { state: 'idle' } }
    : { phase: 'idle', busySignup: null, join: { state: 'refused', message } };
}

/** Test seams for `openPracticeRoom`. The browser uses the real requests. */
export interface PracticeRoomDependencies {
  readonly listRooms: typeof listRooms;
  readonly createRoom: typeof createRoom;
  readonly createLegendMatch: typeof createLegendMatch;
}

export type PracticeRoomOpening =
  | { readonly kind: 'opened'; readonly room: RoomSummary; readonly inviteCode: string | null }
  /** Nothing was created or closed. The reader is asked before their other table is closed. */
  | { readonly kind: 'confirm'; readonly other: PracticeTableInPlay };

export const LEGEND_MATCH_STARTING_STACK = 1_000;

function switchWarningOf(other: PracticeTableInPlay, legendMatch: LegendMatch | undefined): SwitchWarning {
  return legendMatch === undefined
    ? { other, starting: 'botTable', startsWith: BOT_TABLE_REQUEST.startingStack }
    : { other, starting: 'legendMatch', startsWith: LEGEND_MATCH_STARTING_STACK };
}

/** The warning "Deal me in" would answer with, from the rooms the page load already read. */
export function switchWarningOnArrival(
  held: RoomsHeld | null,
  legendMatch: LegendMatch | undefined,
): SwitchWarning | null {
  if (held === null) return null;
  const { closes } = tablesAPressMeets(held.rooms, held.userId, legendMatch, null);
  return closes === null ? null : switchWarningOf(closes, legendMatch);
}

export async function openPracticeRoom(
  session: { readonly user: { readonly id: string }; readonly csrfToken: string },
  request: CreateRoomRequest,
  legendMatch: UseLiveTableOptions['legendMatch'],
  press: { readonly fresh?: boolean; readonly confirmed?: boolean },
  signal: AbortSignal,
  dependencies: PracticeRoomDependencies = { listRooms, createRoom, createLegendMatch },
): Promise<PracticeRoomOpening> {
  const { fresh = false, confirmed = false } = press;
  const rooms = await dependencies.listRooms(signal);
  const met = tablesAPressMeets(rooms, session.user.id, legendMatch, rememberedRoom());
  const existing = fresh ? null : met.reused;
  // A private table closes nothing, and "Start a fresh table" is already a choice to leave this one.
  const replaces = legendMatch !== undefined || createsPracticeTable(request);
  const other = fresh || confirmed || !replaces ? null : met.closes;
  if (existing !== null) return { kind: 'opened', room: existing, inviteCode: null };
  if (other !== null) return { kind: 'confirm', other };
  if (legendMatch !== undefined) {
    const match = await dependencies.createLegendMatch(
      session.csrfToken,
      {
        profileIds: [legendMatch.profileId],
        difficulty: legendMatch.difficulty,
        startingStack: LEGEND_MATCH_STARTING_STACK,
        smallBlind: 5,
        bigBlind: 10,
      },
      signal,
    );
    const after = await dependencies.listRooms(signal);
    const room = after.find((entry) => entry.id === match.roomId);
    if (room === undefined) {
      throw new Error('the Legends match was created but did not appear in the room list');
    }
    return { kind: 'opened', room, inviteCode: null };
  }
  const created = await dependencies.createRoom(session.csrfToken, request, signal);
  return { kind: 'opened', room: created.room, inviteCode: created.inviteCode };
}

/**
 * `4403` never retries, and the room is gone or not this session's, so the tab lets go of it and
 * "Deal me in" is offered again. The other closes that never retry are about the session, the build or
 * the deployment, which another room would not fix.
 */
export function closeForgetsRoom(meaning: CloseMeaning | null): boolean {
  return meaning?.code === WS_CLOSE.forbidden;
}

/**
 * False for the room already open here. Its socket follows the room id, so disposing it for an id that
 * does not change would leave no socket at all.
 */
export function joinMovesTables(current: string | null, joined: string): boolean {
  return current !== joined;
}

/**
 * Unmount closes the socket, cancels every timer and aborts setup. A socket leaked per navigation hits
 * `maxSocketsPerSession` (four) and locks the reader out with a `4429`.
 */
export function useLiveTable(options: UseLiveTableOptions = {}): LiveTable {
  const [table, dispatch] = useReducer(tableReducer, EMPTY_TABLE_STATE);
  const [phase, setPhase] = useState<SetupPhase>('idle');
  const [setupError, setSetupError] = useState<string | null>(null);
  const [busySignup, setBusySignup] = useState<BusySignup | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [status, setStatus] = useState<TableSocketStatus | null>(null);
  const [closed, setClosed] = useState<CloseMeaning | null>(null);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [join, setJoin] = useState<JoinPhase>({ state: 'idle' });
  const [dealIn, setDealIn] = useState<DealIn>('off');
  const [resuming, setResuming] = useState(false);
  const [waitingTable, setWaitingTable] = useState(false);
  const [switchWarning, setSwitchWarning] = useState<SwitchWarning | null>(null);

  const socketRef = useRef<TableSocketHandle | null>(null);
  const pendingRef = useRef<PendingDecision | null>(null);
  const viewRef = useRef<PlayerView | null>(null);
  const coachAskedRef = useRef<string | null>(null);
  /** Readable from a frame callback. See the `welcome` case below. */
  const coachRequestRef = useRef<TableState['coachRequest']>(null);
  const setupRef = useRef<AbortController | null>(null);

  /** Readable after the join's `await`, where the closure's `roomId` is the one from the press. */
  const roomIdRef = useRef<string | null>(null);
  roomIdRef.current = roomId;
  pendingRef.current = table.pending;
  viewRef.current = table.view;
  coachRequestRef.current = table.coachRequest;

  const { socketFactory, scheduler, url, legendMatch } = options;

  const signIn = useCallback(
    async (signal: AbortSignal): Promise<TableSession> => {
      const session = await ensureSessionWhenBusy(signal, scheduler ?? systemScheduler, setBusySignup);
      setBusySignup(null);
      setDisplayName(session.user.displayName);
      return session;
    },
    [scheduler],
  );

  /**
   * One abortable pass. Unmount aborts it, or a `POST /rooms` left in flight creates an orphan table.
   */
  const prepare = useCallback(
    (press: { readonly fresh?: boolean; readonly confirmed?: boolean }, request = BOT_TABLE_REQUEST) => {
      setupRef.current?.abort();
      setResuming(false);
      setWaitingTable(false);
      setSwitchWarning(null);
      setPhase('preparing');
      setSetupError(null);
      setBusySignup(null);
      const controller = new AbortController();
      setupRef.current = controller;
      void (async (): Promise<void> => {
        try {
          const session = await signIn(controller.signal);
          const opened = await openPracticeRoom(session, request, legendMatch, press, controller.signal);
          if (controller.signal.aborted) return;
          if (opened.kind === 'confirm') {
            setSwitchWarning(switchWarningOf(opened.other, legendMatch));
            setDealIn('off');
            setPhase('idle');
            return;
          }
          rememberRoom(opened.room.id);
          dispatch({ kind: 'reset' });
          setInviteCode(opened.inviteCode);
          setJoin({ state: 'idle' });
          setRoomId(opened.room.id);
          setPhase('ready');
        } catch (cause) {
          if (controller.signal.aborted) return;
          setDealIn('off');
          const failure = setupFailure(cause, request);
          setBusySignup(failure.busySignup);
          setSetupError(failure.setupError);
          setPhase(failure.phase);
        }
      })();
    },
    [legendMatch, signIn],
  );

  useEffect(() => () => setupRef.current?.abort(), []);

  /**
   * A remembered room reconnects without sitting or dealing. A fresh tab only checks whether it can
   * tell the reader that a table is waiting, or that a press would close one.
   */
  useEffect(() => {
    const remembered = rememberedRoom();
    const controller = new AbortController();
    setupRef.current = controller;
    setResuming(remembered !== null);
    void (async (): Promise<void> => {
      try {
        const loaded = await tableOnPageLoad(remembered, controller.signal, legendMatch);
        if (controller.signal.aborted || loaded === null) return;
        if (loaded.kind === 'waiting') {
          setWaitingTable(true);
          return;
        }
        if (loaded.kind === 'gone' || loaded.kind === 'none') {
          // The remembered table is unreachable now. Forget it so the next press does not aim at it. Not
          // on a Legends page, where it may be the bot table that `/play` should still resume.
          if (legendMatch === undefined) rememberRoom(null);
          setSwitchWarning(switchWarningOnArrival(loaded.held, legendMatch));
          return;
        }
        setDisplayName(loaded.session.user.displayName);
        dispatch({ kind: 'reset' });
        setInviteCode(null);
        setJoin({ state: 'idle' });
        setRoomId(loaded.room.id);
        setPhase('ready');
      } catch {
        // A failed reconnect leaves the first-visit page, and "Deal me in" retries with its own errors.
      } finally {
        // Only this pass's flag. A press meanwhile cleared it, and the dev double-mount runs a second
        // pass before the first one's `finally`.
        if (setupRef.current === controller) setResuming(false);
      }
    })();
    return () => controller.abort();
  }, [legendMatch]);

  /** Set by the last fresh press, so "Try again" after it fails does not ask about the table it replaces. */
  const retryFresh = useRef(false);

  const start = useCallback((): void => {
    if (phase === 'preparing' || phase === 'ready') return;
    if (phase !== 'failed') retryFresh.current = false;
    setDealIn('wantSeat');
    prepare(retryFresh.current ? { fresh: true } : {});
  }, [phase, prepare]);

  const confirmSwitch = useCallback((): void => {
    setDealIn('wantSeat');
    prepare({ confirmed: true });
  }, [prepare]);

  const keepOtherTable = useCallback((): void => setSwitchWarning(null), []);

  const stayAtOtherTable = useCallback((): void => {
    if (switchWarning !== null) rememberTableToStayAt(switchWarning);
    setSwitchWarning(null);
  }, [switchWarning]);

  const buildFresh = useCallback(
    (request: CreateRoomRequest, dealIn: DealIn): void => {
      socketRef.current?.dispose();
      socketRef.current = null;
      // The finished table's last `notice` would otherwise end the deal-in before the new room opens.
      dispatch({ kind: 'reset' });
      setDealIn(dealIn);
      setRoomId(null);
      setStatus(null);
      setClosed(null);
      setInviteCode(null);
      setJoin({ state: 'idle' });
      rememberRoom(null);
      prepare({ fresh: true }, request);
    },
    [prepare],
  );

  /** A ref, because a second click in the same tick still reads the old `phase` and would open two tables. */
  const freshPress = useRef(false);
  useEffect(() => {
    if (phase !== 'preparing') freshPress.current = false;
  }, [phase]);

  /** Sits and deals like `start`, so a new table or match is one press. */
  const startFreshTable = useCallback((): void => {
    if (freshPress.current) return;
    freshPress.current = true;
    retryFresh.current = true;
    buildFresh(BOT_TABLE_REQUEST, 'wantSeat');
  }, [buildFresh]);

  /** Never reuses a room, because a code is issued once, only on creation. */
  const startPrivateTable = useCallback(() => {
    retryFresh.current = false;
    buildFresh(FRIENDS_TABLE_REQUEST, 'off');
  }, [buildFresh]);

  /**
   * Session (often a new guest), then `POST /rooms/join`, then the socket. Shares `setupRef`, so the
   * later of a join and a fresh table wins. A refusal shows the server's own words, and the open
   * socket is untouched until the join succeeds.
   */
  const joinByInviteCode = useCallback(
    (code: string): void => {
      const normalised = normaliseInviteCode(code);
      if (normalised === null) {
        // Below eight characters nothing could match, so spend no rate-limit token.
        setJoin({
          state: 'refused',
          message:
            'That is not a complete invite code. They are nineteen characters in four groups, like ' +
            'ABCD-EFGH-JKMN-PQRS — spaces and lower case are fine, and are tidied up for you.',
        });
        return;
      }

      setupRef.current?.abort();
      setResuming(false);
      const controller = new AbortController();
      setupRef.current = controller;
      setDealIn('off');
      setSwitchWarning(null);
      setJoin({ state: 'joining' });
      setSetupError(null);
      setBusySignup(null);
      setPhase('preparing');
      void (async (): Promise<void> => {
        try {
          const session = await signIn(controller.signal);
          const room = await joinRoomByInviteCode(session.csrfToken, normalised, controller.signal);
          if (controller.signal.aborted) return;
          if (joinMovesTables(roomIdRef.current, room.id)) {
            socketRef.current?.dispose();
            socketRef.current = null;
            setStatus(null);
            setClosed(null);
            // Not this session's code; it was issued to the room's creator.
            setInviteCode(null);
            rememberRoom(room.id);
            dispatch({ kind: 'reset' });
            setRoomId(room.id);
          }
          setJoin({ state: 'joined', roomName: room.name });
          setPhase('ready');
        } catch (cause) {
          if (controller.signal.aborted) return;
          const failure = joinFailure(cause, socketRef.current !== null);
          setPhase(failure.phase);
          setBusySignup(failure.busySignup);
          setJoin(failure.join);
        }
      })();
    },
    [signIn],
  );

  /**
   * The socket's lifetime, tied to one room id. Strict mode's double run in development is what
   * would expose a leak as a second socket.
   */
  useEffect(() => {
    if (roomId === null) return;
    const target = url ?? tableSocketUrl(window.location);
    const handle = openTableSocket({
      roomId,
      url: target,
      onStatus: setStatus,
      onClose: (meaning) => {
        setClosed(meaning);
        if (!closeForgetsRoom(meaning)) return;
        if (rememberedRoom() === roomId) rememberRoom(null);
        // The gone room's last `notice` would otherwise stop the next "Deal me in" before it sits.
        dispatch({ kind: 'reset' });
        setRoomId(null);
        // The code and the "Joined" line name the gone table. A join still in flight keeps its own state.
        setInviteCode(null);
        setJoin((current) => (current.state === 'joined' ? { state: 'idle' } : current));
        // A join or a new table still being prepared finishes on its own; "Deal me in" would abort it.
        setPhase((current) => (current === 'preparing' ? current : 'idle'));
      },
      onProblem: (message) => console.warn(`[table-socket] ${message}`),
      /**
       * Most dropped frames are repaired by the next whole `state`. A dropped `coach` frame is not.
       * A hole-card refusal is logged with `console.error`, unfenced by `NODE_ENV`, so it shows in a
       * support screenshot, and `dataRefusal` tells the person at the table.
       */
      onRejected: (rejection) => {
        const unentitled = rejection.unentitledSeats;
        if (unentitled !== undefined && unentitled.length > 0) {
          console.error(`[table-socket] refused a state frame: ${rejection.reason}`);
          dispatch({ kind: 'dataRefused', seats: unentitled });
          return;
        }
        if (rejection.claimedType !== 'coach') return;
        dispatch({ kind: 'coachFailed', reason: unreadableCoachReason(rejection.reason) });
      },
      onFrame: (frame) => {
        dispatch({ kind: 'frame', frame });
        // A reconnect replays an unanswered decision unchanged; the server dedupes by `actionId`.
        if (frame.type === 'welcome') {
          const replay = pendingRef.current;
          if (replay !== null) handle.action(replay);
          /**
           * A Coach request dies with its socket, since the server matches `requestId` per connection,
           * so the memo is dropped or the panel sits on "No analysis" forever after a reconnect.
           * `coachRequestRef` still holds the pre-`welcome` value here because refs are assigned in
           * render. Guarded so a reconnect does not re-ask for an analysis already on screen.
           */
          if (coachRequestRef.current !== null) coachAskedRef.current = null;
        }
      },
      ...(socketFactory === undefined ? {} : { socketFactory }),
      ...(scheduler === undefined ? {} : { scheduler }),
    });
    socketRef.current = handle;
    return () => {
      handle.dispose();
      socketRef.current = null;
    };
  }, [roomId, url, socketFactory, scheduler]);

  /**
   * The seat already held, or the first free one. Seat 0 is the owner's at an invited table. Null
   * means full, and the control is hidden.
   */
  const readerSeat = useMemo<number | null>(() => {
    if (table.room === null || table.userId === null) return READER_SEAT;
    return firstFreeSeat(table.room, table.userId);
  }, [table.room, table.userId]);

  const sit = useCallback((): void => {
    if (readerSeat === null) return;
    socketRef.current?.sit(readerSeat, newRequestId('sit'));
  }, [readerSeat]);

  const stand = useCallback((): void => {
    socketRef.current?.stand(newRequestId('stand'));
  }, []);

  const deal = useCallback((): void => {
    socketRef.current?.startHand(newRequestId('deal'));
  }, []);

  const dealInLive = phase === 'ready' && status === 'live';
  const { seat: dealInSeat, betweenHands, notice, revision, room: dealInRoom, userId: dealInUser } = table;
  /**
   * One step per commit (see `DealIn`). The send's outcome is read, not assumed, because a send that
   * did not go out will never be confirmed and would hide the manual buttons for good.
   */
  useEffect(() => {
    const { next, send } = dealInStep(dealIn, {
      live: dealInLive,
      table: { seat: dealInSeat, betweenHands, notice, revision, room: dealInRoom, userId: dealInUser },
      readerSeat,
    });
    let after = next;
    if (send !== null) {
      const handle = socketRef.current;
      const outcome =
        handle === null
          ? null
          : send.kind === 'sit'
            ? handle.sit(send.seat, newRequestId('sit'))
            : handle.startHand(newRequestId('deal'));
      if (outcome !== 'sent') after = 'off';
    }
    if (after !== dealIn) setDealIn(after);
  }, [dealIn, dealInLive, dealInSeat, betweenHands, notice, revision, dealInRoom, dealInUser, readerSeat]);

  const act = useCallback((action: TableAction): void => {
    const view = viewRef.current;
    const handle = socketRef.current;
    if (view === null || handle === null) return;
    // One id per decision, minted once. A retry with a new id is a second bet.
    const pending: PendingDecision = {
      action,
      actionId: newRequestId('act'),
      expectedSequence: view.actionSequence,
      requestId: newRequestId('req'),
    };
    // Sent BEFORE the dispatch, which carries the outcome, because `sendRaw` cannot be asked later
    // whether the socket was null or throttled.
    dispatch({ kind: 'submit', pending, delivery: handle.action(pending) });
  }, []);

  const view = table.view;
  // The reducer's own predicate, so live buttons and the turn announcement never disagree.
  const isMyTurn = isViewersTurn(view, table.betweenHands);
  const key = decisionKey(view);

  const askCoach = useCallback((): void => {
    const handle = socketRef.current;
    const currentView = viewRef.current;
    if (handle === null || !isViewersTurn(currentView, currentView?.street === 'complete')) return;
    if (pendingRef.current !== null || coachRequestRef.current !== null) return;
    const requestId = newRequestId(COACH_REQUEST_PREFIX);
    const asked = decisionKey(currentView);
    // Sent before the dispatch, as in `act`, so a refused request does not open a pending one.
    const delivery = handle.requestCoach(requestId);
    coachAskedRef.current = asked;
    if (delivery === 'rate-limited' || delivery === 'undeliverable') {
      // No automatic retry. Nothing holds the request, and a re-ask would spend another token.
      dispatch({ kind: 'coachFailed', reason: COACH_NOT_SENT[delivery] });
      return;
    }
    // `disconnected` stays open, since the `welcome` handler drops `coachAskedRef` and the effect asks again.
    dispatch({ kind: 'coachRequested', requestId, key: asked });
  }, []);

  /** Legends Expert is checked first, since this page chose that difficulty itself. See `CoachOff`. */
  const coachOff: CoachOff | null =
    options.legendMatch?.difficulty === 'expert'
      ? { kind: 'expertLegends' }
      : table.coachRefusal !== null
        ? { kind: 'refusedByServer', serverReason: table.coachRefusal }
        : null;
  const coachDuringHand = coachOff === null && table.coachDuringHand;

  /**
   * A dependency, not a ref read, so the effect re-runs after a reconnect clears the dead request
   * while `isMyTurn` and `key` are unchanged. It also stops overlapping asks against the server's
   * thirty Coach requests a minute. The effect asks once per decision, keyed on the spot.
   */
  const coachOutstanding = table.coachRequest !== null;
  const decisionPending = table.pending !== null;

  useEffect(() => {
    if (!coachDuringHand) return;
    if (!isMyTurn || key === '') return;
    if (coachOutstanding || decisionPending) return;
    if (coachAskedRef.current === key) return;
    askCoach();
  }, [coachDuringHand, isMyTurn, key, coachOutstanding, decisionPending, askCoach]);

  const { deadlineMs, serverTimeMs, turnBudgetMs, room } = table;
  const turn = useMemo<TurnClock | null>(
    () => turnClockFor({ deadlineMs, serverTimeMs, turnBudgetMs, room, betweenHands }),
    [deadlineMs, serverTimeMs, turnBudgetMs, room, betweenHands],
  );

  /**
   * Once per settled hand the reader was dealt into, the header is told to re-read the session.
   * The API writes stacks on its archive queue after broadcasting the final frame, measured 12-34ms
   * later, so an immediate ask trailed by one hand. Hence `SETTLED_ASK_MS`, plus a retry for a slow
   * queue. A still-stale answer just keeps the figure the pill already showed.
   */
  const settledHand =
    view !== null && view.street === 'complete' && view.viewerSeat !== null ? view.handId : null;
  // The timers outlive the hand, so pressing Deal does not cancel the re-read. Only unmount clears them.
  const settleTimers = useRef<number[]>([]);
  useEffect(() => {
    if (settledHand === null || typeof window === 'undefined') return;
    for (const ms of [SETTLED_ASK_MS, SETTLED_RETRY_MS]) {
      settleTimers.current.push(window.setTimeout(notifySessionChanged, ms));
    }
  }, [settledHand]);
  useEffect(
    () => () => {
      for (const timer of settleTimers.current) window.clearTimeout(timer);
    },
    [],
  );

  const seatNames = useMemo(() => namesFor(table.room), [table.room]);
  const highlightedCards = useMemo(() => winningCards(view), [view]);
  const report = table.coach !== null && table.coach.key === key ? table.coach.report : null;

  return {
    phase,
    busySignup,
    waitingTable,
    resuming,
    status,
    closed,
    setupError,
    displayName,
    inviteCode,
    join,
    table,
    turn,
    report,
    coachProblem: table.coachProblem,
    coachOff,
    seatNames,
    highlightedCards,
    isMyTurn,
    readerSeat,
    dealingIn: dealIn !== 'off',
    outOfUnits: outOfUnits(table),
    tableOver: tableOverOf(table),
    switchWarning,
    start,
    confirmSwitch,
    keepOtherTable,
    stayAtOtherTable,
    startFreshTable,
    startPrivateTable,
    joinByInviteCode,
    sit,
    stand,
    deal,
    act,
    askCoach,
  };
}
