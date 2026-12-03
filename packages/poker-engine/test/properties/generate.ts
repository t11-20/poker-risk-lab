/**
 * Seeded hands for the pot and betting properties. Mulberry32 keeps every draw reproducible
 * without adding a dependency. The deck uses the engine's test RNG at the same seed; actions
 * use this stream, so a failing seed replays the same cards and the same choices.
 */

import { legalActions } from '../../src/betting.ts';
import { applyAction, type SeatSetup, startHand, timeoutAction } from '../../src/machine.ts';
import { createDeterministicRandomForTests } from '../../src/rng.ts';
import type { Action, HandState } from '../../src/types.ts';

/** 200 hands. The package suite stays well under the extra 20s budget at this count. */
export const HAND_CASES = 200;
export const HAND_SEED_FIRST = 1;

/** mulberry32. `seed` is mixed as a uint32. Returns a float in [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function intBelow(next: () => number, bound: number): number {
  return Math.floor(next() * bound);
}

export interface TableDraw {
  readonly seed: number;
  readonly seats: readonly SeatSetup[];
  readonly buttonSeat: number;
  readonly smallBlind: number;
  readonly bigBlind: number;
  readonly ante: number;
  readonly maxSeats: number;
}

const BLINDS = [
  { smallBlind: 1, bigBlind: 2 },
  { smallBlind: 5, bigBlind: 10 },
  { smallBlind: 10, bigBlind: 20 },
] as const;

/**
 * One table. Stacks include 0 (sitting out), 1 chip, a short blind and a deep stack.
 * The engine deals at most 6 seats, so 7–9 are not drawn here.
 */
export function drawTable(seed: number): TableDraw {
  const next = mulberry32(seed);
  const dealt = 2 + intBelow(next, 5);
  const blinds = BLINDS[intBelow(next, BLINDS.length)] ?? BLINDS[0];
  const anteRoll = intBelow(next, 3);
  const ante = anteRoll === 0 ? 0 : anteRoll === 1 ? 1 : blinds.bigBlind;
  const stacks: number[] = [];
  for (let seat = 0; seat < dealt; seat += 1) {
    const scale = intBelow(next, 5);
    if (scale === 0) stacks.push(0);
    else if (scale === 1) stacks.push(1);
    else if (scale === 2) stacks.push(1 + intBelow(next, blinds.bigBlind));
    else if (scale === 3) stacks.push(blinds.bigBlind + intBelow(next, blinds.bigBlind * 4));
    else stacks.push(blinds.bigBlind * (4 + intBelow(next, 36)));
  }
  // A seat with chips that sits out still has a stack the view must not price.
  const withSpectator = dealt < 6 && intBelow(next, 4) === 0;
  if (withSpectator) stacks.push(blinds.bigBlind * 10);

  const playing = stacks
    .map((stack, seat) => ({ stack, seat }))
    .filter((entry) => entry.stack > 0 && !(withSpectator && entry.seat === stacks.length - 1))
    .map((entry) => entry.seat);
  const buttonSeat = playing.length === 0 ? 0 : (playing[intBelow(next, playing.length)] ?? 0);
  return {
    seed,
    seats: stacks.map((stack, seat) => ({
      seat,
      playerId: `p${seat}`,
      stack,
      ...(withSpectator && seat === stacks.length - 1 ? { sittingOut: true } : {}),
    })),
    buttonSeat,
    smallBlind: blinds.smallBlind,
    bigBlind: blinds.bigBlind,
    ante,
    maxSeats: stacks.length,
  };
}

export interface PlayedHand {
  readonly seed: number;
  readonly draw: TableDraw;
  readonly initialChips: number;
  readonly states: readonly HandState[];
  /** Set when `startHand` refuses the draw. The message is the engine's. */
  readonly refused: string | null;
}

const played = new Map<number, PlayedHand>();

function chooseAction(state: HandState, next: () => number): { action: Action; automatic: boolean } {
  const seat = state.toAct;
  if (seat === null) throw new Error('no seat to act');
  // Timeouts are part of the action mix. The server checks when the call is free and folds otherwise.
  if (intBelow(next, 8) === 0) return { action: timeoutAction(state, seat), automatic: true };

  const legal = legalActions(state, seat);
  const aggressive = legal.find((entry) => entry.type === 'bet' || entry.type === 'raise');
  const roll = intBelow(next, 100);
  if (aggressive !== undefined && roll < 32) {
    const minTo = aggressive.minTo ?? 0;
    const maxTo = aggressive.maxTo ?? minTo;
    const mode = intBelow(next, 3);
    const to = mode === 0 ? minTo : mode === 1 ? maxTo : minTo + intBelow(next, maxTo - minTo + 1);
    const action: Action = aggressive.type === 'bet' ? { type: 'bet', to } : { type: 'raise', to };
    return { action, automatic: false };
  }
  if (roll < 48 && legal.some((entry) => entry.type === 'fold'))
    return { action: { type: 'fold' }, automatic: false };
  if (legal.some((entry) => entry.type === 'check')) return { action: { type: 'check' }, automatic: false };
  if (legal.some((entry) => entry.type === 'call')) return { action: { type: 'call' }, automatic: false };
  return { action: { type: 'fold' }, automatic: false };
}

/** Deals `seed` and plays it out. The same seed always returns the same states. */
export function playSeed(seed: number): PlayedHand {
  const cached = played.get(seed);
  if (cached !== undefined) return cached;

  const draw = drawTable(seed);
  const initialChips = draw.seats.reduce((sum, seat) => sum + seat.stack, 0);
  const next = mulberry32(seed ^ 0x9e3779b9);
  let state: HandState;
  try {
    state = startHand({
      handId: `prop_${seed}`,
      roomId: 'properties',
      handNumber: seed,
      config: {
        smallBlind: draw.smallBlind,
        bigBlind: draw.bigBlind,
        ante: draw.ante,
        maxSeats: draw.maxSeats,
        actionTimeoutSeconds: 30,
      },
      buttonSeat: draw.buttonSeat,
      seats: draw.seats,
      random: createDeterministicRandomForTests(seed),
    }).state;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const refused: PlayedHand = { seed, draw, initialChips, states: [], refused: message };
    played.set(seed, refused);
    return refused;
  }

  const states: HandState[] = [state];
  let guard = 0;
  while (state.street !== 'complete') {
    const seat = state.toAct;
    if (seat === null) throw new Error(`seed ${seed} stalled on ${state.street} with nobody to act`);
    const chosen = chooseAction(state, next);
    state = applyAction(state, seat, chosen.action, {
      automatic: chosen.automatic,
      actionId: `s${seed}a${guard}`,
    }).state;
    states.push(state);
    guard += 1;
    if (guard > 400) throw new Error(`seed ${seed} did not finish after 400 actions`);
  }
  const result: PlayedHand = { seed, draw, initialChips, states, refused: null };
  played.set(seed, result);
  return result;
}

export function eachPlayedHand(check: (hand: PlayedHand) => void): void {
  for (let offset = 0; offset < HAND_CASES; offset += 1) check(playSeed(HAND_SEED_FIRST + offset));
}
