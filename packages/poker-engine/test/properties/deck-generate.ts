import assert from 'node:assert/strict';
import { applyAction, type StartHandOptions, startHand } from '../../src/machine.ts';
import { createDeterministicRandomForTests, type RandomSource } from '../../src/rng.ts';
import type { Action, BettingStreet, HandEvent, HandState, SeatIndex } from '../../src/types.ts';

export const ENDINGS = ['checked-down', 'folded-out', 'one-folded', 'all-in-runout'] as const;
export const HAND_SEEDS = Array.from({ length: 16 }, (_, offset) => offset + 1);
export type Ending = (typeof ENDINGS)[number];

interface PlayedAction {
  readonly seat: SeatIndex;
  readonly street: BettingStreet;
  readonly action: Action;
}

export interface PrivacyFrame {
  readonly state: HandState;
  readonly played: readonly PlayedAction[];
  readonly events: readonly HandEvent[];
}

/** A deck order to deal, and the positions whose 32-byte salts are inverted from the seed's stream. */
export interface Twin {
  readonly deck: readonly number[];
  readonly resalted: readonly number[];
}

/** A twin deals its own order with the same seat plan, actions and salt stream as any other deck. */
export function handOptions(seed: number, ending: Ending, twin?: Twin): StartHandOptions {
  let word = seed;
  const next = (): number => {
    word ^= word << 13;
    word ^= word >>> 17;
    word ^= word << 5;
    return word >>> 0;
  };
  const random = createDeterministicRandomForTests(seed);
  const maxSeats = 6;
  const minPlayers = ending === 'one-folded' ? 3 : 2;
  const playerCount = minPlayers + (seed % (maxSeats - minPlayers + 1));
  const chairs = new Set<SeatIndex>();
  while (chairs.size < Math.min(playerCount + 1, maxSeats)) chairs.add(next() % maxSeats);
  const stack = 30 + (next() % 200);
  const seats = [...chairs].map((seat, index) => ({
    seat,
    playerId: `player-${seed}-${index}`,
    stack,
    sittingOut: index === playerCount,
  }));
  const button = seats[next() % playerCount];
  assert.ok(button);
  return {
    roomId: 'property-牌桌',
    handId: `${seed}-${ending}`,
    handNumber: seed,
    config: { maxSeats, smallBlind: 5, bigBlind: 10, ante: 0, actionTimeoutSeconds: 30 },
    buttonSeat: button.seat,
    seats,
    random: twin === undefined ? random : resalting(random, twin.resalted),
    ...(twin === undefined ? {} : { fixedDeck: twin.deck }),
  };
}

/** A fixed deck draws nothing but its 52 salts, so the one 1,664-byte draw is the salt block. */
function resalting(random: RandomSource, positions: readonly number[]): RandomSource {
  return {
    ...random,
    bytes(count) {
      const bytes = random.bytes(count);
      assert.equal(count, 52 * 32, 'a fixed deck drew something other than its salts');
      for (const position of positions) {
        for (let at = position * 32; at < (position + 1) * 32; at++) bytes[at] = (bytes[at] ?? 0) ^ 0xff;
      }
      return bytes;
    },
  };
}

function chooseAction(
  state: HandState,
  played: readonly PlayedAction[],
  ending: Ending,
  pivot: BettingStreet,
): Action {
  if (ending === 'folded-out' && state.street === pivot) return { type: 'fold' };
  if (
    ending === 'one-folded' &&
    state.street === pivot &&
    !played.some(({ action }) => action.type === 'fold')
  ) {
    return { type: 'fold' };
  }
  const actor = state.seats.find(({ seat }) => seat === state.toAct);
  assert.ok(actor);
  if (
    ending === 'all-in-runout' &&
    state.street === pivot &&
    !played.some(({ street }) => street === pivot)
  ) {
    return { type: pivot === 'preflop' ? 'raise' : 'bet', to: actor.stack + actor.committedThisStreet };
  }
  return { type: actor.committedThisStreet < state.betLevel ? 'call' : 'check' };
}

/** The street a hand's scripted fold or shove happens on; a later fold-out still owes a board proof. */
export function pivotFor(seed: number): BettingStreet {
  return PIVOTS[seed % PIVOTS.length] ?? 'preflop';
}

const PIVOTS: readonly BettingStreet[] = ['preflop', 'flop', 'turn', 'river'];

export function playHand(seed: number, ending: Ending, twin?: Twin): readonly PrivacyFrame[] {
  const { state, events } = startHand(handOptions(seed, ending, twin));
  const frames: PrivacyFrame[] = [{ state, played: [], events }];
  let current = state;
  let played: readonly PlayedAction[] = [];
  const pivot = pivotFor(seed);
  while (current.street !== 'complete') {
    const { street, toAct } = current;
    const context = `seed ${seed}, ${ending}, ${street}`;
    assert.ok(toAct !== null && street !== 'showdown', `${context}: hand stalled`);
    assert.ok(played.length < 32, `${context}: hand exceeded its scripted action budget`);
    const action = chooseAction(current, played, ending, pivot);
    played = [...played, { seat: toAct, street, action: { ...action } }];
    const applied = applyAction(current, toAct, action);
    current = applied.state;
    frames.push({ state: current, played, events: applied.events });
  }
  return frames;
}
