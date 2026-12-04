/**
 * Property P03: chips nobody still in the hand matched go back to the bettor, and are not narrated as a
 * pot that was won. Hands are dealt and played by the engine from a seeded stream; the oracle reads only
 * each seat's commitment, status and stack before and after, never the pots or awards the narration uses.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type Action,
  applyAction,
  createDeterministicRandomForTests,
  type HandState,
  legalActions,
  type SeatSetup,
  startHand,
} from '@prl/poker-engine';
import { awardSentences, namesFrom } from '../../src/rooms/narration.ts';

const HANDS = 2000;
const SEED_FIRST = 7001;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function below(next: () => number, bound: number): number {
  return Math.floor(next() * bound);
}

interface Played {
  readonly seed: number;
  readonly setup: readonly SeatSetup[];
  readonly final: HandState;
}

/** Uneven stacks and frequent shoves, so a covering stack often meets a shorter caller at showdown. */
function play(seed: number): Played {
  const next = mulberry32(seed);
  const count = 2 + below(next, 5);
  const setup: SeatSetup[] = [];
  for (let seat = 0; seat < count; seat += 1) {
    const stack = below(next, 3) === 0 ? 20 + below(next, 200) : 200 + below(next, 1800);
    setup.push({ seat, playerId: `p${seat}`, stack });
  }
  let state = startHand({
    handId: `narration_${seed}`,
    roomId: 'narration-properties',
    handNumber: seed,
    config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: count, actionTimeoutSeconds: 30 },
    buttonSeat: below(next, count),
    seats: setup,
    random: createDeterministicRandomForTests(seed),
  }).state;
  let actions = 0;
  while (state.street !== 'complete') {
    const seat = state.toAct;
    if (seat === null) throw new Error(`seed ${seed} stalled with nobody to act`);
    const legal = legalActions(state, seat);
    const aggressive = legal.find((entry) => entry.type === 'bet' || entry.type === 'raise');
    const roll = below(next, 100);
    let action: Action;
    if (aggressive !== undefined && roll < 30) {
      const to = below(next, 2) === 0 ? (aggressive.maxTo ?? 0) : (aggressive.minTo ?? 0);
      action = { type: aggressive.type as 'bet' | 'raise', to };
    } else if (roll < 42 && legal.some((entry) => entry.type === 'fold')) action = { type: 'fold' };
    else if (legal.some((entry) => entry.type === 'check')) action = { type: 'check' };
    else if (legal.some((entry) => entry.type === 'call')) action = { type: 'call' };
    else action = { type: 'fold' };
    state = applyAction(state, seat, action, { actionId: `n${seed}a${actions}` }).state;
    actions += 1;
    if (actions > 400) throw new Error(`seed ${seed} did not finish`);
  }
  return { seed, setup, final: state };
}

interface Spoken {
  readonly back: Map<number, number>;
  readonly won: Map<number, number>;
  readonly potNames: string[];
}

const GIVEN_BACK = /^Seat (\d+) gets back ([\d,]+) that nobody still in the hand matched\.$/;
const WON = /^Seat (\d+) wins ([\d,]+) from (the pot|the main pot|side pot \d+)(, split)?\.$/;

/** Every sentence must be one of the two shapes; anything else fails rather than being skipped. */
function listen(sentences: readonly string[]): Spoken {
  const back = new Map<number, number>();
  const won = new Map<number, number>();
  const potNames: string[] = [];
  const add = (into: Map<number, number>, seat: string, chips: string): void => {
    const index = Number(seat) - 1;
    into.set(index, (into.get(index) ?? 0) + Number(chips.replaceAll(',', '')));
  };
  for (const sentence of sentences) {
    const giving = GIVEN_BACK.exec(sentence);
    const winning = WON.exec(sentence);
    if (giving !== null) add(back, giving[1] ?? '', giving[2] ?? '');
    else if (winning !== null) {
      add(won, winning[1] ?? '', winning[2] ?? '');
      potNames.push(winning[3] ?? '');
    } else assert.fail(`unrecognised award sentence: ${JSON.stringify(sentence)}`);
  }
  return { back, won, potNames };
}

interface Expected {
  readonly back: Map<number, number>;
  readonly won: Map<number, number>;
  readonly contenders: number;
  /** True when one contender put in more than any other contender could match. */
  readonly anyBack: boolean;
  /** True when a folded seat's chips sit above the level the other contenders reached. */
  readonly foldedAbove: boolean;
  /** Distinct levels the contenders matched, when no folded seat put chips in; else null. */
  readonly matchedLevels: number | null;
}

/**
 * The rule as a player states it: a contender's chips above what every other contender put in come back
 * to them; everything else a seat collects was won. Chips above every contender's total, which only a
 * folded seat can have, go back to that seat unannounced.
 */
function expect(hand: Played): Expected {
  const start = new Map(hand.setup.map((seat) => [seat.seat, seat.stack]));
  const seats = hand.final.seats.filter((seat) => seat.committedTotal > 0);
  const contenders = seats.filter((seat) => seat.status !== 'folded');
  const highest = Math.max(...contenders.map((seat) => seat.committedTotal));
  const back = new Map<number, number>();
  const won = new Map<number, number>();
  let anyBack = false;
  let secondHighest = highest;
  for (const seat of seats) {
    const received = seat.stack - ((start.get(seat.seat) ?? 0) - seat.committedTotal);
    const silent = Math.max(0, seat.committedTotal - highest);
    let returned = 0;
    if (seat.status !== 'folded' && contenders.length >= 2) {
      const others = contenders.filter((other) => other.seat !== seat.seat);
      const matched = Math.max(...others.map((other) => other.committedTotal));
      returned = Math.max(0, seat.committedTotal - matched);
      if (returned > 0) {
        anyBack = true;
        secondHighest = matched;
      }
    }
    back.set(seat.seat, returned);
    won.set(seat.seat, received - silent - returned);
  }
  const folded = seats.filter((seat) => seat.status === 'folded');
  const foldedAbove = anyBack && folded.some((seat) => seat.committedTotal > secondHighest);
  const matchedLevels =
    folded.length > 0
      ? null
      : new Set(contenders.map((seat) => Math.min(seat.committedTotal, secondHighest))).size;
  return { back, won, contenders: contenders.length, anyBack, foldedAbove, matchedLevels };
}

describe('property P03: unmatched chips are a return, not a win', () => {
  it(`per seat, the narration gives back exactly the unmatched chips and wins exactly the rest, and a pot of only unmatched chips is not named (property-tested, ${HANDS} played hands, seeds ${SEED_FIRST}..${SEED_FIRST + HANDS - 1})`, () => {
    const nameOf = namesFrom(new Map());
    const reach = { returned: 0, returnedAndWonByFolds: 0, onePotWithReturn: 0, foldWins: 0 };
    for (let seed = SEED_FIRST; seed < SEED_FIRST + HANDS; seed += 1) {
      const hand = play(seed);
      const result = hand.final.result;
      assert.ok(result, `seed ${seed}: a complete hand has a result`);
      const spoken = listen(awardSentences(result, nameOf));
      const oracle = expect(hand);
      for (const seat of hand.final.seats) {
        const label = `seed ${seed} seat ${seat.seat}`;
        assert.equal(
          spoken.back.get(seat.seat) ?? 0,
          oracle.back.get(seat.seat) ?? 0,
          `${label}: given back`,
        );
        assert.equal(spoken.won.get(seat.seat) ?? 0, oracle.won.get(seat.seat) ?? 0, `${label}: won`);
      }
      if (oracle.matchedLevels === 1) {
        assert.ok(
          spoken.potNames.every((name) => name === 'the pot'),
          `seed ${seed}: one contested pot is "the pot", heard ${JSON.stringify(spoken.potNames)}`,
        );
        if (oracle.anyBack) reach.onePotWithReturn += 1;
      }
      if (oracle.anyBack) reach.returned += 1;
      if (oracle.foldedAbove) reach.returnedAndWonByFolds += 1;
      if (oracle.contenders === 1) reach.foldWins += 1;
    }
    assert.ok(reach.returned >= 400, `hands with chips given back: ${reach.returned}, floor 400`);
    assert.ok(
      reach.returnedAndWonByFolds >= 30,
      `hands where folded chips sit above the matched level: ${reach.returnedAndWonByFolds}, floor 30`,
    );
    assert.ok(
      reach.onePotWithReturn >= 30,
      `one contested pot plus a return: ${reach.onePotWithReturn}, floor 30`,
    );
    assert.ok(reach.foldWins >= 200, `fold wins, never given back: ${reach.foldWins}, floor 200`);
  });
});
