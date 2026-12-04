/**
 * Every string in a Coach report agrees in number with the counts in it and is true of the street it is
 * shown on. Flop spots are against one known hand and turn spots against one or three equally likely
 * ones, so `showdown-oracle.ts` can play every card still to come and decide each spot's counts.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Card } from '@prl/poker-engine';
import { buildCoachReport } from '../../src/coach.ts';
import { probabilityOfHitting } from '../../src/odds.ts';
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
  for (const next of unseen) {
    let equity: number;
    if (board.length === 4) {
      const possible = villains.filter((villain) => !villain.includes(next));
      const each = possible.map((villain) => heroShare([...board, next], hero, villain));
      equity = each.reduce((sum, share) => sum + share, 0) / each.length;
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
  return { clean, dirty, ahead: now / villains.length >= 0.5 };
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

/** "All" and "none" want three or more; two outs are "both" and "neither". Null when the wording fits. */
function outsOfTwoWording(truth: Truth, prose: string): string | null {
  if (truth.ahead) return null;
  if (truth.clean + truth.dirty === 2 && truth.dirty > 0 && /counting all of them/u.test(prose)) {
    return '"counting all of them" with two outs';
  }
  if (truth.clean > 0) return null;
  const expected =
    truth.dirty === 2
      ? [
          /Both your outs are dirty[^.]*counting them would/u,
          /Neither of these outs is clean/u,
          /neither of your 2 cards of outs is clean/u,
        ]
      : truth.dirty > 2
        ? [
            /of your outs are dirty[^.]*counting all of them/u,
            /None of these outs is clean/u,
            /none of your \d+ cards of outs are clean/u,
          ]
        : [];
  const missing = expected.find((pattern) => !pattern.test(prose));
  return missing === undefined ? null : `${truth.dirty} dirty and no clean, missing ${missing}`;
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
  // "This card" has nothing to point back to in a note about every card that can come.
  danglingCard: [/\bthis card is the river\b/u],
};
// On the turn the card counted is the river; on the flop the river is still to come.
const LATER_CARD =
  /river a way|draw out on the last card|redraw|take the pot back|card still to come|live to beat|later card/u;
const NO_LATER_CARD = /the next card is the river|whatever the river is|beats or ties you/u;

const FLOP_SEEDS = { first: 36001, count: 120 };
const TURN_SEEDS = { first: 37001, count: 240 };
const HUNT_SEEDS = { first: 38001, count: 30 };
const TURN_HUNT_FIRST = 34001;
/** What the hunts below find from these seeds; deterministic, so a change in it is a change in the library. */
const HUNTED = 95;

test(`P12: no string in a flop or turn report pairs a count of one with a plural, says "of your 1" or "0 clean", says "all" or "none" of two outs, promises a card after the river, names the wrong multiplier, or rests on counts the oracle disagrees with (property-tested, ${FLOP_SEEDS.count} flop spots seeds ${FLOP_SEEDS.first}.., ${TURN_SEEDS.count} turn spots seeds ${TURN_SEEDS.first}.., plus ${HUNTED} hunted for counts of one and two)`, () => {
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
    twoDirtyOfTwo: (o) => o.refusal === null && o.cleanCount === 0 && o.dirtyCount === 2,
    oneDirtyOfTwo: (o) => o.refusal === null && o.cleanCount === 1 && o.dirtyCount === 1,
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
    twoDirtyOfTwo: (o) => o.refusal === null && o.cleanCount === 0 && o.dirtyCount === 2,
    oneDirtyOfTwo: (o) => o.refusal === null && o.cleanCount === 1 && o.dirtyCount === 1,
  };
  for (const [name, keep] of Object.entries(turnHunts)) {
    for (const spot of huntTurn(TURN_HUNT_FIRST, 4, keep)) {
      spots.push({ spot, context: `turn hunted ${name}, board ${spot.board.join(' ')}` });
    }
  }
  assert.equal(spots.length, FLOP_SEEDS.count + TURN_SEEDS.count + HUNTED, 'hunted spots found');

  const failures: Record<
    | keyof typeof CHECKS
    | 'laterCard'
    | 'turnClaimOnFlop'
    | 'dirtyRiverUnsaid'
    | 'multiplier'
    | 'outsOfTwo'
    | 'counts',
    string[]
  > = {
    oneWithPlural: [],
    ofYourOne: [],
    zeroClean: [],
    danglingCard: [],
    outsOfTwo: [],
    counts: [],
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
    twoDirtyOfTwo: 0,
    oneDirtyOfTwo: 0,
    manyDirtyNoClean: 0,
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
    if (report.outs?.clean !== truth.clean || report.outs.dirty !== truth.dirty) {
      failures.counts.push(
        `${context}: report ${report.outs?.clean} clean ${report.outs?.dirty} dirty, oracle ${truth.clean} and ${truth.dirty}`,
      );
    }
    const wording = outsOfTwoWording(truth, prose);
    if (wording !== null) failures.outsOfTwo.push(`${context}: ${wording}`);
    if (!truth.ahead && truth.clean === 0 && truth.dirty === 2) reach.twoDirtyOfTwo += 1;
    if (!truth.ahead && truth.clean === 1 && truth.dirty === 1) reach.oneDirtyOfTwo += 1;
    if (!truth.ahead && truth.clean === 0 && truth.dirty > 2) reach.manyDirtyNoClean += 1;
    if (turn && truth.dirty > 0 && !prose.includes('beats or ties you'))
      failures.dirtyRiverUnsaid.push(context);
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
    twoDirtyOfTwo: 10,
    oneDirtyOfTwo: 12,
    manyDirtyNoClean: 25,
    strings: 25_000,
  };
  for (const [form, floor] of Object.entries(floors)) {
    const reached = reach[form as keyof typeof reach];
    assert.ok(reached >= floor, `${form}: ${reached} spots, floor ${floor}; ${JSON.stringify(reach)}`);
  }
});

function reportOf(spot: Spot, toCall: number): ReturnType<typeof buildCoachReport> {
  return buildCoachReport({
    board: spot.board,
    heroCards: spot.hero,
    street: spot.board.length === 4 ? 'turn' : 'flop',
    opponents: [{ label: 'villain', range: opponentOf(spot) }],
    opponentStacks: [{ behind: 900, committedThisStreet: toCall }],
    pot: 100 + toCall,
    contestablePot: 100 + toCall,
    toCall,
    heroCommittedThisStreet: 0,
    heroStack: 900,
    bigBlind: 10,
  });
}

// The prose above is only as true as the counts it is built from, so the oracle decides those too.
test(`P12: the clean and dirty counts a flop or turn Coach report publishes are the ones playing out every card gives (property-tested, ${FLOP_SEEDS.count} flop spots seeds ${FLOP_SEEDS.first}.., ${TURN_SEEDS.count} turn spots seeds ${TURN_SEEDS.first}..)`, () => {
  const wrong: string[] = [];
  const seen = { clean: 0, dirty: 0, turnDirty: 0 };
  const check = (spot: Spot, context: string): void => {
    const outs = reportOf(spot, 0).outs;
    assert.ok(outs !== null, `${context}: a flop or turn report against one opponent counts outs`);
    const truth = truthOf(spot);
    if (outs.clean !== truth.clean || outs.dirty !== truth.dirty) {
      wrong.push(
        `${context}: report ${outs.clean} clean ${outs.dirty} dirty, oracle ${truth.clean} and ${truth.dirty}`,
      );
    }
    seen.clean += truth.clean;
    seen.dirty += truth.dirty;
    if (spot.board.length === 4) seen.turnDirty += truth.dirty;
  };
  for (let seed = FLOP_SEEDS.first; seed < FLOP_SEEDS.first + FLOP_SEEDS.count; seed += 1) {
    check(dealt(seed, true, 1), `flop seed ${seed}`);
  }
  for (let seed = TURN_SEEDS.first; seed < TURN_SEEDS.first + TURN_SEEDS.count; seed += 1) {
    check(dealt(seed, false, seed % 2 === 0 ? 1 : 3), `turn seed ${seed}`);
  }
  assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} spots disagree`);
  for (const [count, floor] of Object.entries({ clean: 4_500, dirty: 2_500, turnDirty: 900 })) {
    const reached = seen[count as keyof typeof seen];
    assert.ok(reached >= floor, `${count}: ${reached} cards, floor ${floor}; ${JSON.stringify(seen)}`);
  }
});

// No Coach report reaches this: with no clean out the rule-of-2-and-4 note, which quotes it, is withheld.
test('P12: with no outs the exact two-card derivation has nothing to add up, so it does not say adding would overstate the chance (every unseen count from 2 to 52)', () => {
  let checked = 0;
  for (let unseen = 2; unseen <= 52; unseen += 1) {
    const none = probabilityOfHitting(0, unseen, 2);
    assert.equal(none.probability, 0);
    assert.doesNotMatch(none.derivation, /overstate|twice/u, `0 outs, ${unseen} unseen`);
    assert.match(none.derivation, /nothing to add up/u, `0 outs, ${unseen} unseen`);
    if (unseen >= 4) {
      assert.match(probabilityOfHitting(2, unseen, 2).derivation, /hits twice twice over, and overstate/u);
    }
    checked += 1;
  }
  assert.equal(checked, 51);
});
