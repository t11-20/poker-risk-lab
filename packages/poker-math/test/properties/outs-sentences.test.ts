/**
 * Property P12: what the outs sentence and the rule-of-2-and-4 note say equals what the cards do. Each spot
 * is heads-up against one known hand, so the oracle can play out every card that can come with the
 * test's own evaluator (`showdown-oracle.ts`) and count clean and dirty cards without the library.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Card } from '@prl/poker-engine';
import { buildCoachReport } from '../../src/coach.ts';
import { computeOuts } from '../../src/outs.ts';
import { exactRange } from '../../src/ranges.ts';
import { shares, showdownScores, shuffledDeck, stub } from './showdown-oracle.ts';

interface Truth {
  readonly considered: number;
  readonly clean: number;
  readonly dirty: number;
  readonly ahead: boolean;
}

function heroShare(board: readonly Card[], hero: readonly Card[], villain: readonly Card[]): number {
  return shares(showdownScores(board, [hero, villain]), [0, 1])[0] as number;
}

/** Hero's share after each next card, averaged over the river when two are to come; 0.9 and 0.5 bars. */
function truthOf(board: readonly Card[], hero: readonly Card[], villain: readonly Card[]): Truth {
  const unseen = stub([...board, ...hero, ...villain]);
  // A turn and river in either order make the same board, so each pair is played once.
  const played = new Map<number, number>();
  const runout = (a: Card, b: Card): number => {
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
  let total = 0;
  for (const next of unseen) {
    let equity: number;
    if (board.length === 4) equity = heroShare([...board, next], hero, villain);
    else {
      const rivers = unseen.filter((card) => card !== next);
      equity = rivers.reduce((sum, river) => sum + runout(next, river), 0) / rivers.length;
    }
    total += equity;
    if (equity >= 0.9) clean += 1;
    else if (equity > 0.5) dirty += 1;
  }
  return { considered: unseen.length, clean, dirty, ahead: total / unseen.length >= 0.5 };
}

const COUNT_SENTENCE =
  /Of the (\d+) cards that can come next, (\d+) (is|are) clean and (\d+) (is|are) dirty(?:, which is (\d+) (out|outs) in total| — but none of them is an out)/u;

function agrees(count: number, singular: string, plural: string): string {
  return count === 1 ? singular : plural;
}

interface Spot {
  readonly board: readonly Card[];
  readonly hero: readonly Card[];
  readonly villain: readonly Card[];
}

function dealt(seed: number, flop: boolean): Spot {
  const deck = shuffledDeck(seed);
  return { board: deck.slice(0, flop ? 3 : 4), hero: deck.slice(4, 6), villain: deck.slice(6, 8) };
}

/**
 * Counts of one are rare in random deals, so for each seed this keeps board and hero and walks every
 * villain hand in deck order until `wanted` holds for the library's counts. The oracle still decides.
 */
function hunted(seed: number, flop: boolean, wanted: (clean: number, dirty: number) => boolean): Spot | null {
  const deck = shuffledDeck(seed);
  const board = deck.slice(0, flop ? 3 : 4);
  const hero = deck.slice(4, 6);
  const rest = deck.slice(6);
  for (let first = 0; first < rest.length; first += 1) {
    for (let second = first + 1; second < rest.length; second += 1) {
      const villain = [rest[first], rest[second]] as Card[];
      const outs = computeOuts({ board, heroCards: hero, opponent: exactRange(villain) });
      if (outs.refusal === null && wanted(outs.cleanCount, outs.dirtyCount)) return { board, hero, villain };
    }
  }
  return null;
}

/**
 * One clean out on the turn: hero's pocket pair needs the last card of its rank, and the villain holds the
 * third. Tries the villain's other card in deck order until the library counts exactly one clean card.
 */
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
    if (outs.refusal === null && outs.cleanCount === 1) return { board, hero, villain };
  }
  return null;
}

const RANDOM_SEEDS = { first: 31001, count: 240 };
const HUNT_SEEDS = { first: 32001, count: 40 };

test(`P12: the outs count sentence states the counts the cards make, each with a verb and noun that agree (property-tested, ${RANDOM_SEEDS.count} dealt spots seeds ${RANDOM_SEEDS.first}.. plus up to ${2 * HUNT_SEEDS.count + HUNT_SEEDS.count / 4} hunted for a count of one, seeds ${HUNT_SEEDS.first}..)`, () => {
  const spots: { spot: Spot; context: string }[] = [];
  for (let seed = RANDOM_SEEDS.first; seed < RANDOM_SEEDS.first + RANDOM_SEEDS.count; seed += 1) {
    spots.push({ spot: dealt(seed, seed % 8 === 0), context: `dealt seed ${seed}` });
  }
  for (let seed = HUNT_SEEDS.first; seed < HUNT_SEEDS.first + HUNT_SEEDS.count; seed += 1) {
    const one = lastCardOfRank(seed);
    if (one !== null) spots.push({ spot: one, context: `hunted seed ${seed}, one clean out` });
    const oneDirty = hunted(seed, true, (clean, dirty) => dirty === 1 && clean !== 1);
    if (oneDirty !== null) spots.push({ spot: oneDirty, context: `hunted seed ${seed}, one dirty out` });
    if (seed % 4 === 0) {
      // One clean card among several outs separates the noun's count from the clean count.
      const mixed = hunted(seed, true, (clean, dirty) => clean === 1 && dirty > 0);
      if (mixed !== null) spots.push({ spot: mixed, context: `hunted seed ${seed}, one clean among outs` });
    }
  }
  const reach = {
    cleanIs: 0,
    cleanAre: 0,
    dirtyIs: 0,
    dirtyAre: 0,
    oneOut: 0,
    outs: 0,
    refused: 0,
    oneCleanOf: 0,
  };
  for (const { spot, context } of spots) {
    const outs = computeOuts({ board: spot.board, heroCards: spot.hero, opponent: exactRange(spot.villain) });
    const truth = truthOf(spot.board, spot.hero, spot.villain);
    const said = COUNT_SENTENCE.exec(outs.explanation);
    assert.ok(said, `${context}: no count sentence in ${JSON.stringify(outs.explanation)}`);
    const [, considered, clean, cleanVerb, dirty, dirtyVerb, total, noun] = said;
    assert.equal(Number(considered), truth.considered, `${context}: cards considered`);
    assert.equal(Number(clean), truth.clean, `${context}: clean`);
    assert.equal(Number(dirty), truth.dirty, `${context}: dirty`);
    assert.equal(cleanVerb, agrees(truth.clean, 'is', 'are'), `${context}: "${said[0]}"`);
    assert.equal(dirtyVerb, agrees(truth.dirty, 'is', 'are'), `${context}: "${said[0]}"`);
    assert.equal(total === undefined, truth.ahead, `${context}: refused exactly when already ahead`);
    if (total !== undefined) {
      assert.equal(Number(total), truth.clean + truth.dirty, `${context}: total`);
      assert.equal(noun, agrees(truth.clean + truth.dirty, 'out', 'outs'), `${context}: "${said[0]}"`);
      reach[truth.clean + truth.dirty === 1 ? 'oneOut' : 'outs'] += 1;
      if (truth.clean === 1 && truth.dirty > 0) reach.oneCleanOf += 1;
    } else reach.refused += 1;
    reach[truth.clean === 1 ? 'cleanIs' : 'cleanAre'] += 1;
    reach[truth.dirty === 1 ? 'dirtyIs' : 'dirtyAre'] += 1;
  }
  const floors = {
    cleanIs: 25,
    cleanAre: 150,
    dirtyIs: 20,
    dirtyAre: 150,
    oneOut: 20,
    outs: 80,
    refused: 60,
    oneCleanOf: 2,
  };
  for (const [form, floor] of Object.entries(floors)) {
    const reached = reach[form as keyof typeof reach];
    assert.ok(reached >= floor, `${form}: ${reached} spots, floor ${floor}; ${JSON.stringify(reach)}`);
  }
});

const NOTE_SEEDS = { first: 33001, count: 200 };
const NOTE_HUNTS = { first: 34001, count: 15 };

/**
 * Behind with no clean out, the note must say why with the dirty count the cards make, and with none at
 * all it must say there is nothing to count rather than quote a count of zero.
 */
test(`P12: a hand behind with no clean out is told the dirty count, or that there are no outs to count, never "none of your 0" (property-tested, ${NOTE_SEEDS.count} turn spots seeds ${NOTE_SEEDS.first}.. plus up to ${3 * NOTE_HUNTS.count} hunted for no or one clean out, seeds ${NOTE_HUNTS.first}..)`, () => {
  const spots: { spot: Spot; context: string }[] = [];
  for (let seed = NOTE_SEEDS.first; seed < NOTE_SEEDS.first + NOTE_SEEDS.count; seed += 1) {
    spots.push({ spot: dealt(seed, false), context: `turn seed ${seed}` });
  }
  // Clean 0 with exactly one dirty card did not occur in 3,000 random flops, so only the plural is hunted.
  for (let seed = NOTE_HUNTS.first; seed < NOTE_HUNTS.first + NOTE_HUNTS.count; seed += 1) {
    const dirtyOnly = hunted(seed, true, (clean, dirty) => clean === 0 && dirty > 0);
    if (dirtyOnly !== null) spots.push({ spot: dirtyOnly, context: `flop seed ${seed}, hunted dirty only` });
    const nothing = hunted(seed, false, (clean, dirty) => clean === 0 && dirty === 0);
    if (nothing !== null) spots.push({ spot: nothing, context: `turn seed ${seed}, hunted no outs` });
    const one = lastCardOfRank(seed);
    if (one !== null) spots.push({ spot: one, context: `turn seed ${seed}, hunted one clean out` });
  }
  const reach = { noOuts: 0, dirtyOnly: 0, shortcut: 0, oneClean: 0, ahead: 0 };
  for (const { spot, context } of spots) {
    const truth = truthOf(spot.board, spot.hero, spot.villain);
    const report = buildCoachReport({
      board: spot.board,
      heroCards: spot.hero,
      street: spot.board.length === 3 ? 'flop' : 'turn',
      opponents: [{ label: 'villain', range: exactRange(spot.villain) }],
      opponentStacks: [{ behind: 900, committedThisStreet: 0 }],
      pot: 100,
      contestablePot: 100,
      toCall: 0,
      heroCommittedThisStreet: 0,
      heroStack: 900,
      bigBlind: 10,
    });
    const notes = report.teachingNotes.join('\n');
    assert.doesNotMatch(notes, /none of your 0 /u, context);
    const none = /none of your (\d+) (card|cards) of outs (is|are) clean/u.exec(notes);
    const nothing = notes.includes('no card that can come puts you in front, so there are no outs to count');
    if (truth.ahead) {
      assert.ok(!none && !nothing, `${context}: ahead, yet told it has no clean outs`);
      reach.ahead += 1;
    } else if (truth.clean > 0) {
      assert.ok(!none && !nothing, `${context}: ${truth.clean} clean outs, yet told there are none`);
      reach[truth.clean === 1 ? 'oneClean' : 'shortcut'] += 1;
    } else if (truth.dirty === 0) {
      assert.ok(nothing && !none, `${context}: no outs at all, told ${JSON.stringify(notes)}`);
      reach.noOuts += 1;
    } else {
      assert.ok(none && !nothing, `${context}: ${truth.dirty} dirty outs, told ${JSON.stringify(notes)}`);
      assert.equal(Number(none[1]), truth.dirty, `${context}: dirty count`);
      assert.equal(none[2], agrees(truth.dirty, 'card', 'cards'), context);
      assert.equal(none[3], agrees(truth.dirty, 'is', 'are'), context);
      reach.dirtyOnly += 1;
    }
  }
  const floors = { noOuts: 25, dirtyOnly: 10, shortcut: 40, oneClean: 8, ahead: 80 };
  for (const [form, floor] of Object.entries(floors)) {
    const reached = reach[form as keyof typeof reach];
    assert.ok(reached >= floor, `${form}: ${reached} spots, floor ${floor}; ${JSON.stringify(reach)}`);
  }
});
