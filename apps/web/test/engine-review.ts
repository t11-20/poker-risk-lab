/**
 * Plays a hand on the real engine from a stacked deck and returns the review the API would send for
 * it, so a replay test reads nets, pots and odd chips the engine settled rather than ones typed in.
 */

import { type HandReviewResponse, showdownWinners } from '@prl/contracts';
import {
  type Action,
  applyAction,
  cardToString,
  createDeterministicRandomForTests,
  type HandState,
  orderedDeck,
  orderFrom,
  parseCards,
  startHand,
} from '@prl/poker-engine';

export interface PlayedHand {
  readonly stacks: readonly number[];
  readonly blinds: readonly [small: number, big: number];
  readonly ante?: number;
  readonly buttonSeat: number;
  /** Seat → two cards, e.g. `'9h 8h'`. */
  readonly hole: Readonly<Record<number, string>>;
  readonly board: string;
  readonly actions: readonly (readonly [seat: number, action: Action])[];
  readonly viewerSeat: number;
}

export interface Played {
  readonly state: HandState;
  readonly review: HandReviewResponse;
}

const MAX_SEATS = 6;

/** Hole cards one at a time, twice round from left of the button, then a burn-free board. */
function stackedDeck(hand: PlayedHand): number[] {
  const occupied = hand.stacks.map((_, seat) => seat);
  const order = orderFrom(hand.buttonSeat, MAX_SEATS, occupied);
  const sequence: number[] = [];
  for (const round of [0, 1]) {
    for (const seat of order) {
      const card = parseCards(hand.hole[seat] ?? '')[round];
      if (card === undefined) throw new Error(`seat ${seat} needs two hole cards`);
      sequence.push(card);
    }
  }
  sequence.push(...parseCards(hand.board));
  const used = new Set(sequence);
  if (used.size !== sequence.length) throw new Error('the stacked deck repeats a card');
  return [...sequence, ...orderedDeck().filter((card) => !used.has(card))];
}

export function dealAndAct(hand: PlayedHand): HandState {
  const [smallBlind, bigBlind] = hand.blinds;
  let state = startHand({
    handId: 'hand-engine',
    roomId: 'room-engine',
    handNumber: 1,
    config: { smallBlind, bigBlind, ante: hand.ante ?? 0, maxSeats: MAX_SEATS, actionTimeoutSeconds: 30 },
    buttonSeat: hand.buttonSeat,
    seats: hand.stacks.map((stack, seat) => ({ seat, playerId: `p${seat}`, stack })),
    random: createDeterministicRandomForTests(1),
    fixedDeck: stackedDeck(hand),
  }).state;
  for (const [index, [seat, action]] of hand.actions.entries()) {
    if (state.toAct !== seat)
      throw new Error(`action ${index}: seat ${String(state.toAct)} is to act, not ${seat}`);
    state = applyAction(state, seat, action).state;
  }
  return state;
}

function decisionsOf(state: HandState): HandReviewResponse['decisions'] {
  return state.actions.map((logged) => ({
    sequence: logged.sequence,
    street: logged.street,
    seat: logged.seat,
    action: logged.action.type,
    to: 'to' in logged.action ? logged.action.to : null,
    amountPaid: logged.amountPaid,
    potBefore: logged.potAfter - logged.amountPaid,
    wasAutomatic: false,
    automaticReason: null,
    analysis: null,
  }));
}

export function playHand(hand: PlayedHand): Played {
  const state = dealAndAct(hand);
  return { state, review: settledReview(state, hand.viewerSeat, hand.stacks) };
}

/** The review the API would send `viewerSeat` for any hand the engine settled. */
export function settledReview(
  state: HandState,
  viewerSeat: number,
  stacks: readonly number[],
): HandReviewResponse {
  const result = state.result;
  if (result === null) throw new Error('the hand did not settle');

  const shown = new Set(result.showdowns.map((showdown) => showdown.seat));
  return {
    hand: {
      id: state.handId,
      roomId: state.roomId,
      handNumber: state.handNumber,
      startedAt: '2026-12-01T10:00:00.000Z',
      completedAt: '2026-12-01T10:01:00.000Z',
      board: state.board.map(cardToString),
      heroNet: result.netBySeat[viewerSeat] ?? 0,
      endedByFold: result.endedByFold,
      potTotal: state.seats.reduce((sum, seat) => sum + seat.committedTotal, 0),
    },
    commitmentRoot: state.commitment.root,
    commitmentContext: state.commitment.context,
    buttonSeat: state.buttonSeat,
    reveal: null,
    verification: { ok: true, verifiedPositions: 0 },
    seats: state.seats.map((seat) => ({
      seat: seat.seat,
      displayName: seat.seat === viewerSeat ? 'You' : `Bot ${seat.seat}`,
      isBot: seat.seat !== viewerSeat,
      startingStack: stacks[seat.seat] ?? 0,
      net: result.netBySeat[seat.seat] ?? 0,
      // Redacted as the API redacts: a seat's cards are public only if it showed, or it is yours.
      holeCards:
        shown.has(seat.seat) || seat.seat === viewerSeat ? (seat.holeCards?.map(cardToString) ?? null) : null,
      showedDown: shown.has(seat.seat),
    })),
    // As the API computes it from the stored result.
    showdownWinners: showdownWinners(result),
    decisions: decisionsOf(state),
  };
}

/** The pots and awards `abandonInterruptedHands` stores for a hand a restart closed. */
const ABANDONED_RESULT = { pots: [], awards: [] } as const;

/**
 * The hand, seats and winners of the review the API sends for a hand acted on only this far: still in
 * play, or closed by a restart. Neither settled, so every net reads 0 and only your own cards show.
 */
export function unsettledReview(hand: PlayedHand, ending: 'in-play' | 'interrupted'): HandReviewResponse {
  const state = dealAndAct(hand);
  if (state.result !== null) throw new Error('the hand settled');
  const interrupted = ending === 'interrupted';
  return {
    hand: {
      id: state.handId,
      roomId: state.roomId,
      handNumber: state.handNumber,
      startedAt: '2026-12-01T10:00:00.000Z',
      completedAt: interrupted ? '2026-12-01T10:01:00.000Z' : null,
      board: state.board.map(cardToString),
      heroNet: interrupted ? 0 : null,
      endedByFold: false,
      ...(interrupted ? { interrupted: true as const } : {}),
      potTotal: state.seats.reduce((sum, seat) => sum + seat.committedTotal, 0),
    },
    commitmentRoot: state.commitment.root,
    commitmentContext: state.commitment.context,
    buttonSeat: state.buttonSeat,
    reveal: null,
    verification: { ok: true, verifiedPositions: 0 },
    seats: state.seats.map((seat) => ({
      seat: seat.seat,
      displayName: seat.seat === hand.viewerSeat ? 'You' : `Bot ${seat.seat}`,
      isBot: seat.seat !== hand.viewerSeat,
      startingStack: hand.stacks[seat.seat] ?? 0,
      net: 0,
      holeCards: seat.seat === hand.viewerSeat ? (seat.holeCards?.map(cardToString) ?? null) : null,
      showedDown: false,
    })),
    // The API reads no stored result for a hand in play, and the abandoned one for an interrupted hand.
    showdownWinners: interrupted ? showdownWinners(ABANDONED_RESULT) : [],
    decisions: decisionsOf(state),
  };
}

export const fold: Action = { type: 'fold' };
export const check: Action = { type: 'check' };
export const call: Action = { type: 'call' };
export const raise = (to: number): Action => ({ type: 'raise', to });
export const bet = (to: number): Action => ({ type: 'bet', to });
