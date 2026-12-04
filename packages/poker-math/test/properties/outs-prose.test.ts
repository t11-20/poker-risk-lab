/**
 * Every string in a Coach report agrees in number with the counts in it and is true of the street it is
 * shown on. Flop spots are against one known hand and turn spots against one or three equally likely
 * ones, so `showdown-oracle.ts` can play every card still to come and decide each spot's counts.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Card } from '@prl/poker-engine';
import { buildCoachReport } from '../../src/coach.ts';
import { computeOuts } from '../../src/outs.ts';
import { type Combo, exactRange, type ParsedRange } from '../../src/ranges.ts';
import { shares, showdownScores, shuffledDeck, stub } from './showdown-oracle.ts';

interface Spot {
  readonly board: readonly Card[];
  readonly hero: readonly Card[];
  readonly villains: readonly (readonly Card[])[];
}

interface Truth {
  readonly clean: number;
  readonly dirty: number;
  readonly ahead: boolean;
  /** Turn only: a dirty river on which no villain hand beats or ties hero. */
  readonly unbeatenDirtyRiver: boolean;
}

function heroShare(board: readonly Card[], hero: readonly Card[], villain: readonly Card[]): number {
  return shares(showdownScores(board, [hero, villain]), [0, 1])[0] as number;
}

/** Hero's share after each next card, averaged over the river still to come and the villain hands left. */
function truthOf({ board, hero, villains }: Spot): Truth {
  const single = villains.length === 1 ? (villains[0] as readonly Card[]) : null;
  const unseen = stub([...board, ...hero, ...(single ?? [])]);
  const played = new Map<number, number>();
  const runout = (villain: readonly Card[], a: Card, b: Card): number => {
    const key = Math.min(a, b) * 64 + Math.max(a, b);
    let share = played.get(key);
    if (share === undefined) {
      share = heroShare([...board, a, b], hero, villain);
      played.set(key, share);
    }
    return share;
  };
  let clean = 0;
  let dirty = 0;
  let unbeatenDirtyRiver = false;
  for (const next of unseen) {
    let equity: number;
    if (board.length === 4) {
      const possible = villains.filter((villain) => !villain.includes(next));
      const each = possible.map((villain) => heroShare([...board, next], hero, villain));
      equity = each.reduce((sum, share) => sum + share, 0) / each.length;
      if (equity > 0.5 && equity < 0.9 && each.every((share) => share === 1)) unbeatenDirtyRiver = true;
    } else {
      assert.ok(single, 'two cards to come are played against one known hand only');
      const rivers = unseen.filter((card) => card !== next);
      equity = rivers.reduce((sum, river) => sum + runout(single, next, river), 0) / rivers.length;
    }
    if (equity >= 0.9) clean += 1;
    else if (equity > 0.5) dirty += 1;
  }
  let now = 0;
  for (const villain of villains) {
    const left = stub([...board, ...hero, ...villain]);
    if (board.length === 4) {
      now += left.reduce((sum, river) => sum + heroShare([...board, river], hero, villain), 0) / left.length;
    } else {
      let pairs = 0;
      let sum = 0;
      for (let i = 0; i < left.length; i += 1) {
        for (let j = i + 1; j < left.length; j += 1) {
          sum += runout(villain, left[i] as Card, left[j] as Card);
          pairs += 1;
        }
      }
      now += sum / pairs;
    }
  }
  return { clean, dirty, ahead: now / villains.length >= 0.5, unbeatenDirtyRiver };
}

function opponentOf(spot: Spot): ParsedRange {
  if (spot.villains.length === 1) return exactRange(spot.villains[0] as readonly Card[]);
  const combos = spot.villains as readonly Combo[];
  return { notation: 'property range', classes: [], combos, fractionOfAllHands: combos.length / 1326 };
}

function dealt(seed: number, flop: boolean, hands: 1 | 3): Spot {
  const deck = shuffledDeck(seed);
  const villains = Array.from({ length: hands }, (_, i) => deck.slice(6 + 2 * i, 8 + 2 * i));
  return { board: deck.slice(0, flop ? 3 : 4), hero: deck.slice(4, 6), villains };
}

type Counts = { readonly refusal: unknown; readonly cleanCount: number; readonly dirtyCount: number };

/** Flop: keeps board and hero and walks villain hands in deck order until the library's counts match. */
function huntFlop(seed: number, keep: (outs: Counts) => boolean): Spot | null {
  const deck = shuffledDeck(seed);
  const board = deck.slice(0, 3);
  const hero = deck.slice(4, 6);
  const rest = deck.slice(6);
  for (let first = 0; first < rest.length; first += 1) {
    for (let second = first + 1; second < rest.length; second += 1) {
      const villain = [rest[first], rest[second]] as Card[];
      if (keep(computeOuts({ board, heroCards: hero, opponent: exactRange(villain) }))) {
        return { board, hero, villains: [villain] };
      }
    }
  }
  return null;
}

/** Turn: deals seeds against three hands, where a single known hand makes no dirty river. */
function huntTurn(first: number, wanted: number, keep: (outs: Counts) => boolean): Spot[] {
  const found: Spot[] = [];
  for (let seed = first; seed < first + 6_000 && found.length < wanted; seed += 1) {
    const spot = dealt(seed, false, 3);
    if (keep(computeOuts({ board: spot.board, heroCards: spot.hero, opponent: opponentOf(spot) }))) {
      found.push(spot);
    }
  }
  return found;
}

/** One clean out on the turn: hero's pocket pair needs the last card of its rank and the villain holds the third. */
function lastCardOfRank(seed: number): Spot | null {
  const deck = shuffledDeck(seed);
  const rank = Math.floor((deck[0] as Card) / 4);
  const same = deck.filter((card) => Math.floor(card / 4) === rank);
  const others = deck.filter((card) => Math.floor(card / 4) !== rank);
  const board = others.slice(0, 4);
  const hero = same.slice(0, 2);
  for (const kicker of others.slice(4)) {
    const villain = [same[2], kicker] as Card[];
    const outs = computeOuts({ board, heroCards: hero, opponent: exactRange(villain) });
    if (outs.refusal === null && outs.cleanCount === 1) return { board, hero, villains: [villain] };
  }
  return null;
}

function strings(value: unknown, path: string, out: [string, string][]): [string, string][] {
  if (typeof value === 'string') out.push([path, value]);
  else if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) strings(item, `${path}[${i}]`, out);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) strings(item, `${path}.${key}`, out);
  }
  return out;
}

// A digit before "1" would make it part of another number, as in "41 cards" or "1/41".
const ONE = String.raw`(?<![\d.,/])\b1`;
const CHECKS = {
  oneWithPlural: [
    new RegExp(`${ONE} (?:(?:clean|dirty|unseen) )?(?:outs|cards|ones|hands|are|leave|win)\\b`, 'u'),
    new RegExp(`${ONE} of (?:the|your|those) \\d+ (?:[a-z]+ ){1,6}?(?:are|leave|win)\\b`, 'u'),
    /\bthose 1\b/u,
    // One out cannot arrive on both cards.
    /\b1 outs?, \d+ cards unseen\..*?hits twice/u,
  ],
  ofYourOne: [/\bof your 1 /u],
  zeroClean: [/\b0 clean\b/u],
};
// On the turn the card counted is the river; on the flop the river is still to come.
const LATER_CARD =
  /river a way|draw out on the last card|redraw|take the pot back|card still to come|live to beat|later card/u;
const NO_LATER_CARD = /this card is the river|whatever the river is|beats or ties you/u;

const FLOP_SEEDS = { first: 36001, count: 120 };
const TURN_SEEDS = { first: 37001, count: 240 };
const HUNT_SEEDS = { first: 38001, count: 30 };
const TURN_HUNT_FIRST = 34001;
/** What the hunts below find from these seeds; deterministic, so a change in it is a change in the library. */
const HUNTED = 74;

test(`P12: no string in a flop or turn report pairs a count of one with a plural, says "of your 1" or "0 clean", promises a card after the river, or names the wrong multiplier (property-tested, ${FLOP_SEEDS.count} flop spots seeds ${FLOP_SEEDS.first}.., ${TURN_SEEDS.count} turn spots seeds ${TURN_SEEDS.first}.., plus ${HUNTED} hunted for counts of one)`, () => {
  const spots: { spot: Spot; context: string }[] = [];
  for (let seed = FLOP_SEEDS.first; seed < FLOP_SEEDS.first + FLOP_SEEDS.count; seed += 1) {
    spots.push({ spot: dealt(seed, true, 1), context: `flop seed ${seed}` });
  }
  for (let seed = TURN_SEEDS.first; seed < TURN_SEEDS.first + TURN_SEEDS.count; seed += 1) {
    spots.push({ spot: dealt(seed, false, seed % 2 === 0 ? 1 : 3), context: `turn seed ${seed}` });
  }
  const flopHunts: Record<string, (outs: Counts) => boolean> = {
    oneDirtyOfMany: (o) => o.refusal === null && o.dirtyCount === 1 && o.cleanCount > 0,
    oneCleanOut: (o) => o.refusal === null && o.cleanCount === 1,
    oneDirtyAhead: (o) => o.refusal !== null && o.dirtyCount === 1,
  };
  for (let seed = HUNT_SEEDS.first; seed < HUNT_SEEDS.first + HUNT_SEEDS.count; seed += 1) {
    for (const [name, keep] of Object.entries(flopHunts)) {
      const spot = huntFlop(seed, keep);
      if (spot !== null) spots.push({ spot, context: `flop seed ${seed}, hunted ${name}` });
    }
    const one = lastCardOfRank(seed);
    if (one !== null) spots.push({ spot: one, context: `turn seed ${seed}, hunted one clean out` });
  }
  const turnHunts: Record<string, (outs: Counts) => boolean> = {
    oneOfOne: (o) => o.refusal === null && o.cleanCount === 0 && o.dirtyCount === 1,
    oneDirtyOfMany: (o) => o.refusal === null && o.cleanCount > 0 && o.dirtyCount === 1,
    oneDirtyAhead: (o) => o.refusal !== null && o.cleanCount > 0 && o.dirtyCount === 1,
  };
  for (const [name, keep] of Object.entries(turnHunts)) {
    for (const spot of huntTurn(TURN_HUNT_FIRST, 4, keep)) {
      spots.push({ spot, context: `turn hunted ${name}, board ${spot.board.join(' ')}` });
    }
  }
  assert.equal(spots.length, FLOP_SEEDS.count + TURN_SEEDS.count + HUNTED, 'hunted spots found');

  const failures: Record<
    keyof typeof CHECKS | 'laterCard' | 'turnClaimOnFlop' | 'dirtyRiverUnsaid' | 'multiplier',
    string[]
  > = {
    oneWithPlural: [],
    ofYourOne: [],
    zeroClean: [],
    laterCard: [],
    turnClaimOnFlop: [],
    dirtyRiverUnsaid: [],
    multiplier: [],
  };
  const reach = {
    flopOneCleanOut: 0,
    flopOneDirtyOfMany: 0,
    flopOneDirtyAhead: 0,
    flopDirty: 0,
    turnOneCleanOut: 0,
    turnOneOfOne: 0,
    turnOneDirtyOfMany: 0,
    turnOneDirtyAhead: 0,
    turnDirtyBehind: 0,
    turnDirtyAhead: 0,
    strings: 0,
  };
  spots.forEach(({ spot, context }, index) => {
    const turn = spot.board.length === 4;
    const toCall = index % 2 === 0 ? 0 : 50;
    const report = buildCoachReport({
      board: spot.board,
      heroCards: spot.hero,
      street: turn ? 'turn' : 'flop',
      opponents: [{ label: 'villain', range: opponentOf(spot) }],
      opponentStacks: [{ behind: 900, committedThisStreet: toCall }],
      pot: 100 + toCall,
      contestablePot: 100 + toCall,
      toCall,
      heroCommittedThisStreet: 0,
      heroStack: 900,
      bigBlind: 10,
    });
    const said = strings(report, '', []);
    reach.strings += said.length;
    for (const [path, text] of said) {
      for (const [check, patterns] of Object.entries(CHECKS)) {
        const hit = patterns.map((pattern) => pattern.exec(text)).find((match) => match !== null);
        if (hit) failures[check as keyof typeof CHECKS].push(`${context} ${path}: "${hit[0]}" in ${text}`);
      }
      const later = turn ? LATER_CARD.exec(text) : NO_LATER_CARD.exec(text);
      if (later) failures[turn ? 'laterCard' : 'turnClaimOnFlop'].push(`${context} ${path}: "${later[0]}"`);
      // The rule of 2 and 4 multiplies by 2 with one card to come and by 4 with two.
      const wrong = (turn ? /multiplying it by 4/u : /multiplying it by 2/u).exec(text);
      if (wrong) failures.multiplier.push(`${context} ${path}: "${wrong[0]}"`);
    }

    const truth = truthOf(spot);
    const prose = said.map(([, text]) => text).join('\n');
    if (truth.dirty > 0) {
      assert.ok(!truth.unbeatenDirtyRiver, `${context}: a dirty river no villain hand beats or ties`);
      if (turn && !prose.includes('beats or ties you')) failures.dirtyRiverUnsaid.push(context);
    }
    if (!turn) {
      if (truth.dirty > 0) reach.flopDirty += 1;
      if (!truth.ahead && truth.clean === 1) reach.flopOneCleanOut += 1;
      if (!truth.ahead && truth.dirty === 1 && truth.clean > 0) reach.flopOneDirtyOfMany += 1;
      if (truth.ahead && truth.dirty === 1) reach.flopOneDirtyAhead += 1;
      return;
    }
    if (!truth.ahead && truth.clean === 1) reach.turnOneCleanOut += 1;
    if (!truth.ahead && truth.clean === 0 && truth.dirty === 1) reach.turnOneOfOne += 1;
    if (!truth.ahead && truth.clean > 0 && truth.dirty === 1) reach.turnOneDirtyOfMany += 1;
    if (truth.ahead && truth.dirty === 1) reach.turnOneDirtyAhead += 1;
    if (truth.dirty > 0) reach[truth.ahead ? 'turnDirtyAhead' : 'turnDirtyBehind'] += 1;
  });

  const failed = Object.entries(failures).filter(([, found]) => found.length > 0);
  assert.deepEqual(
    failed.map(([check, found]) => `${check}: ${found.length}, e.g. ${found[0]}`),
    [],
    'every string agrees with its counts and its street',
  );
  const floors = {
    flopOneCleanOut: 15,
    flopOneDirtyOfMany: 30,
    flopOneDirtyAhead: 3,
    flopDirty: 120,
    turnOneCleanOut: 20,
    turnOneOfOne: 4,
    turnOneDirtyOfMany: 4,
    turnOneDirtyAhead: 4,
    turnDirtyBehind: 45,
    turnDirtyAhead: 45,
    strings: 25_000,
  };
  for (const [form, floor] of Object.entries(floors)) {
    const reached = reach[form as keyof typeof reach];
    assert.ok(reached >= floor, `${form}: ${reached} spots, floor ${floor}; ${JSON.stringify(reach)}`);
  }
});
