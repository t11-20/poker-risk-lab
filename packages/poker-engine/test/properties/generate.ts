/**
 * Seeded hands for the pot and betting properties. Mulberry32 keeps every draw reproducible
 * without adding a dependency. The deck uses the engine's test RNG at the same seed; actions
 * use this stream, so a failing seed replays the same cards and the same choices.
 */

import { legalActions } from '../../src/betting.ts';
import { applyAction, type SeatSetup, startHand, timeoutAction } from '../../src/machine.ts';
import { createDeterministicRandomForTests } from '../../src/rng.ts';
import type { Action, HandState } from '../../src/types.ts';
import { stackedDeck } from '../helpers.ts';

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

export interface ShortAllInDraw {
  readonly seed: number;
  readonly smallBlind: number;
  readonly bigBlind: number;
  readonly openTo: number;
  /** All-in total of the first short raise. Above the open, short of a full raise. */
  readonly firstShortTo: number;
  /** Second short all-in. Absent when the draw stops after one short raise. */
  readonly secondShortTo: number | null;
}

const SHORT_BLINDS = [
  { smallBlind: 1, bigBlind: 2 },
  { smallBlind: 5, bigBlind: 10 },
  { smallBlind: 10, bigBlind: 20 },
] as const;

const OPEN_IN_BIG_BLINDS = [4, 8, 10] as const;
/** Share of the full increment the first shove takes. Each is strictly inside (0, 1). */
const FIRST_SHORT_EIGHTHS = [2, 4, 6] as const;

/**
 * Stacks and an opening size that force short all-ins. A random stack almost never puts two
 * incomplete raises in a row whose increments add to one full raise, so that clause stayed at zero.
 */
function buildShortAllInDraws(pairs: boolean, seedFirst: number): readonly ShortAllInDraw[] {
  const draws: ShortAllInDraw[] = [];
  let seed = seedFirst;
  for (const blinds of SHORT_BLINDS) {
    for (const openBlinds of OPEN_IN_BIG_BLINDS) {
      const openTo = openBlinds * blinds.bigBlind;
      const fullIncrement = openTo - blinds.bigBlind;
      for (const eighth of FIRST_SHORT_EIGHTHS) {
        const firstExtra = Math.max(1, Math.floor((fullIncrement * eighth) / 8));
        if (firstExtra >= fullIncrement) continue;
        const firstShortTo = openTo + firstExtra;
        if (!pairs) {
          draws.push({ seed, ...blinds, openTo, firstShortTo, secondShortTo: null });
          seed += 1;
          continue;
        }
        // The low end equals one full raise since the open. The high end is still one chip short
        // of reopening on its own. Both ends are the same integer when the first shove added 1.
        const lowSecond = openTo + fullIncrement;
        const highSecond = firstShortTo + fullIncrement - 1;
        const seconds = lowSecond === highSecond ? [lowSecond] : [lowSecond, highSecond];
        for (const secondShortTo of seconds) {
          draws.push({ seed, ...blinds, openTo, firstShortTo, secondShortTo });
          seed += 1;
        }
      }
    }
  }
  return draws;
}

/** Two consecutive short all-ins. Seeds start clear of the random hands. */
export const SHORT_PAIR_DRAWS = buildShortAllInDraws(true, 10_001);
/** One short all-in, which must not reopen. Same grid, without the second shove. */
export const SINGLE_SHORT_DRAWS = buildShortAllInDraws(false, 20_001);

const shortPlayed = new Map<number, PlayedHand>();

function applyStep(
  state: HandState,
  seat: number,
  action: Action,
  label: string,
  states: HandState[],
): HandState {
  if (state.toAct !== seat) {
    throw new Error(
      `${label}: expected seat ${seat} to act, got ${String(state.toAct)} ` +
        `(street ${state.street}, bet ${state.betLevel})`,
    );
  }
  const next = applyAction(state, seat, action, { actionId: `${label}-a${states.length}` }).state;
  states.push(next);
  return next;
}

/**
 * Four-handed, button on seat 0: the under-the-gun seat opens, the button calls, then the blinds
 * shove short. A second shove is omitted when `secondShortTo` is null and that blind calls instead.
 */
function playShortAllIn(draw: ShortAllInDraw): PlayedHand {
  const cached = shortPlayed.get(draw.seed);
  if (cached !== undefined) return cached;

  const label = `short_${draw.seed}`;
  const cover = (draw.secondShortTo ?? draw.firstShortTo) + draw.openTo;
  const blindStack = draw.secondShortTo ?? cover;
  const seats: SeatSetup[] = [
    { seat: 0, playerId: 'p0', stack: cover },
    { seat: 1, playerId: 'p1', stack: draw.firstShortTo },
    { seat: 2, playerId: 'p2', stack: blindStack },
    { seat: 3, playerId: 'p3', stack: cover },
  ];
  let state = startHand({
    handId: label,
    roomId: 'properties',
    handNumber: draw.seed,
    config: {
      smallBlind: draw.smallBlind,
      bigBlind: draw.bigBlind,
      ante: 0,
      maxSeats: 4,
      actionTimeoutSeconds: 30,
    },
    buttonSeat: 0,
    seats,
    random: createDeterministicRandomForTests(draw.seed),
  }).state;

  const states: HandState[] = [state];
  state = applyStep(state, 3, { type: 'raise', to: draw.openTo }, label, states);
  state = applyStep(state, 0, { type: 'call' }, label, states);
  state = applyStep(state, 1, { type: 'raise', to: draw.firstShortTo }, label, states);
  if (draw.secondShortTo === null) {
    state = applyStep(state, 2, { type: 'call' }, label, states);
  } else {
    state = applyStep(state, 2, { type: 'raise', to: draw.secondShortTo }, label, states);
  }

  let guard = 0;
  while (state.street !== 'complete') {
    const seat = state.toAct;
    if (seat === null) throw new Error(`${label} stalled on ${state.street} with nobody to act`);
    const legal = legalActions(state, seat);
    const call = legal.find((entry) => entry.type === 'call');
    const check = legal.find((entry) => entry.type === 'check');
    const chosen = call ?? check;
    if (chosen === undefined) {
      const offered = legal.map((entry) => entry.type).join(',');
      throw new Error(`${label}: seat ${seat} cannot call or check (${offered})`);
    }
    const action: Action = chosen.type === 'call' ? { type: 'call' } : { type: 'check' };
    state = applyStep(state, seat, action, label, states);
    guard += 1;
    if (guard > 40) throw new Error(`${label} did not finish after the short all-ins`);
  }

  const result: PlayedHand = {
    seed: draw.seed,
    draw: {
      seed: draw.seed,
      seats,
      buttonSeat: 0,
      smallBlind: draw.smallBlind,
      bigBlind: draw.bigBlind,
      ante: 0,
      maxSeats: 4,
    },
    initialChips: cover * 2 + draw.firstShortTo + blindStack,
    states,
    refused: null,
  };
  shortPlayed.set(draw.seed, result);
  return result;
}

export function eachShortAllInPair(check: (hand: PlayedHand) => void): void {
  for (const draw of SHORT_PAIR_DRAWS) check(playShortAllIn(draw));
}

export function eachSingleShort(check: (hand: PlayedHand) => void): void {
  for (const draw of SINGLE_SHORT_DRAWS) check(playShortAllIn(draw));
}

export const ALL_IN_SEED_FIRST = 30_001;
export const ALL_IN_CASES = 240;

const RANK_CHARS = '23456789TJQKA';
const SUIT_CHARS = 'cdhs';

/**
 * Hole cards drawn from one to three shared rank pairs, over a board whose suits run c d h s c. No
 * suit can reach five, so seats holding the same ranks tie exactly and split whatever they both reach.
 */
function tieProneCards(
  next: () => number,
  seats: readonly number[],
): { holes: Record<number, string>; board: string } {
  const used = new Set<string>();
  const takeRank = (rank: number, suit: number): string | null => {
    const text = `${RANK_CHARS[rank]}${SUIT_CHARS[suit]}`;
    if (used.has(text)) return null;
    used.add(text);
    return text;
  };
  const board: string[] = [];
  for (const suit of [0, 1, 2, 3, 0]) {
    let card: string | null = null;
    while (card === null) card = takeRank(intBelow(next, 13), suit);
    board.push(card);
  }
  const classes = 1 + intBelow(next, 3);
  const pairs: (readonly [number, number])[] = [];
  for (let index = 0; index < classes; index += 1) {
    const high = intBelow(next, 13);
    const other = intBelow(next, 12);
    pairs.push([high, other >= high ? other + 1 : other]);
  }
  const holes: Record<number, string> = {};
  const anySuit = (rank: number): string | null => {
    const start = intBelow(next, 4);
    for (let step = 0; step < 4; step += 1) {
      const card = takeRank(rank, (start + step) % 4);
      if (card !== null) return card;
    }
    return null;
  };
  for (const seat of seats) {
    let pair = pairs[intBelow(next, classes)] ?? [12, 0];
    let first = anySuit(pair[0]);
    let second = first === null ? null : anySuit(pair[1]);
    // A rank pair can run out of suits; a fresh pair keeps the deal valid.
    while (first === null || second === null) {
      const high = intBelow(next, 13);
      const other = intBelow(next, 12);
      pair = [high, other >= high ? other + 1 : other];
      if (first !== null) used.delete(first);
      first = anySuit(pair[0]);
      second = first === null ? null : anySuit(pair[1]);
    }
    holes[seat] = `${first} ${second}`;
  }
  return { holes, board: board.join(' ') };
}

/**
 * Three to six distinct stacks shoving into each other, so every depth is a pot boundary and a
 * hand holds up to five pots. Sometimes a seat flats instead, and sometimes the small blind folds
 * its blind in as dead money, which is what makes a split side pot odd.
 */
function playAllIn(seed: number): HandState {
  const next = mulberry32(seed);
  const seatCount = 3 + intBelow(next, 4);
  const blinds = intBelow(next, 2) === 0 ? { smallBlind: 1, bigBlind: 2 } : { smallBlind: 5, bigBlind: 10 };
  const ante = intBelow(next, 2);
  const stacks: number[] = [];
  while (stacks.length < seatCount) {
    const stack = blinds.bigBlind + 1 + intBelow(next, blinds.bigBlind * 60);
    if (!stacks.includes(stack)) stacks.push(stack);
  }
  const buttonSeat = intBelow(next, seatCount);
  const dealOrder = stacks.map((_, seat) => (buttonSeat + 1 + seat) % seatCount);
  const { holes, board } = tieProneCards(next, dealOrder);
  let state = startHand({
    handId: `allin_${seed}`,
    roomId: 'properties',
    handNumber: seed,
    config: { ...blinds, ante, maxSeats: seatCount, actionTimeoutSeconds: 30 },
    buttonSeat,
    seats: stacks.map((stack, seat) => ({ seat, playerId: `p${seat}`, stack })),
    random: createDeterministicRandomForTests(seed),
    fixedDeck: stackedDeck(holes, dealOrder, board),
  }).state;
  const folder = intBelow(next, 3) === 0 ? state.smallBlindSeat : null;
  let guard = 0;
  while (state.street !== 'complete') {
    const seat = state.toAct;
    if (seat === null) throw new Error(`all-in seed ${seed} stalled on ${state.street}`);
    const legal = legalActions(state, seat);
    const aggressive = legal.find((entry) => entry.type === 'bet' || entry.type === 'raise');
    let action: Action;
    if (seat === folder) action = { type: 'fold' };
    else if (aggressive !== undefined && intBelow(next, 3) !== 0) {
      action = { type: aggressive.type === 'bet' ? 'bet' : 'raise', to: aggressive.maxTo ?? 0 };
    } else if (legal.some((entry) => entry.type === 'call')) action = { type: 'call' };
    else action = { type: 'check' };
    state = applyAction(state, seat, action, { actionId: `allin_${seed}_a${guard}` }).state;
    guard += 1;
    if (guard > 60) throw new Error(`all-in seed ${seed} did not finish after 60 actions`);
  }
  return state;
}

export function eachMultiwayAllIn(inspect: (state: HandState, seed: number) => void): void {
  for (let offset = 0; offset < ALL_IN_CASES; offset += 1) {
    const seed = ALL_IN_SEED_FIRST + offset;
    inspect(playAllIn(seed), seed);
  }
}
