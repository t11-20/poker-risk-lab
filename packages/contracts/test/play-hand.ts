/** Plays a hand on the real engine from a stacked deck, so a test reads pots and awards the engine settled. */

import {
  type Action,
  applyAction,
  createDeterministicRandomForTests,
  type HandResult,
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

export function playHand(hand: PlayedHand): HandResult {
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
  if (state.result === null) throw new Error('the hand did not settle');
  return state.result;
}

export const fold: Action = { type: 'fold' };
export const check: Action = { type: 'check' };
export const call: Action = { type: 'call' };
export const raise = (to: number): Action => ({ type: 'raise', to });
export const bet = (to: number): Action => ({ type: 'bet', to });

/** A round of checks in `order` on each of `streets` streets, from the flop. */
export function checkedDown(order: readonly number[], streets = 3): (readonly [number, Action])[] {
  return Array.from({ length: streets }, () => order.map((seat) => [seat, check] as const)).flat();
}
