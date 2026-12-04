/**
 * The Coach's clean/dirty note states the counts the cards make, and offers a split only when there is
 * one. Turn spots against one known hand or three equally likely ones, so the oracle can play every river
 * with `showdown-oracle.ts` and count clean (hero's share at least 0.9) and dirty (above 0.5) cards.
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

function heroShare(board: readonly Card[], hero: readonly Card[], villain: readonly Card[]): number {
  return shares(showdownScores(board, [hero, villain]), [0, 1])[0] as number;
}

/** Each river averaged over the villain hands it leaves possible; only one known hand's cards are dead. */
function truthOf(spot: Spot): { clean: number; dirty: number; ahead: boolean } {
  const { board, hero, villains } = spot;
  const single = villains.length === 1 ? (villains[0] as readonly Card[]) : [];
  let clean = 0;
  let dirty = 0;
  for (const river of stub([...board, ...hero, ...single])) {
    const possible = villains.filter((villain) => !villain.includes(river));
    const equity =
      possible.reduce((sum, villain) => sum + heroShare([...board, river], hero, villain), 0) /
      possible.length;
    if (equity >= 0.9) clean += 1;
    else if (equity > 0.5) dirty += 1;
  }
  let now = 0;
  for (const villain of villains) {
    const left = stub([...board, ...hero, ...villain]);
    now += left.reduce((sum, river) => sum + heroShare([...board, river], hero, villain), 0) / left.length;
  }
  return { clean, dirty, ahead: now / villains.length >= 0.5 };
}

function opponentOf(spot: Spot): ParsedRange {
  if (spot.villains.length === 1) return exactRange(spot.villains[0] as readonly Card[]);
  const combos = spot.villains as readonly Combo[];
  return { notation: 'property range', classes: [], combos, fractionOfAllHands: combos.length / 1326 };
}

function turnSpot(seed: number, hands: 1 | 3): Spot {
  const deck = shuffledDeck(seed);
  const villains = Array.from({ length: hands }, (_, i) => deck.slice(6 + 2 * i, 8 + 2 * i));
  return { board: deck.slice(0, 4), hero: deck.slice(4, 6), villains };
}

/** No clean card and exactly one dirty one, which random single hands almost never make. */
function oneDirtyAgainstThree(first: number, wanted: number): Spot[] {
  const found: Spot[] = [];
  for (let seed = first; seed < first + 6_000 && found.length < wanted; seed += 1) {
    const spot = turnSpot(seed, 3);
    const outs = computeOuts({ board: spot.board, heroCards: spot.hero, opponent: opponentOf(spot) });
    if (outs.refusal === null && outs.cleanCount === 0 && outs.dirtyCount === 1) found.push(spot);
  }
  return found;
}

const SEEDS = { first: 35001, count: 400 };
const HUNT = { first: 34001, wanted: 6 };

test(`P12: the clean/dirty note agrees with the cards, never splits a count with no clean side, and says "out" for one (property-tested, ${SEEDS.count} turn spots seeds ${SEEDS.first}.. plus ${HUNT.wanted} hunted for one dirty out and no clean one, seeds ${HUNT.first}..)`, () => {
  const spots: { spot: Spot; context: string }[] = [];
  for (let seed = SEEDS.first; seed < SEEDS.first + SEEDS.count; seed += 1) {
    spots.push({ spot: turnSpot(seed, seed % 2 === 0 ? 1 : 3), context: `turn seed ${seed}` });
  }
  const hunted = oneDirtyAgainstThree(HUNT.first, HUNT.wanted);
  assert.equal(hunted.length, HUNT.wanted, 'hunted spots found');
  for (const spot of hunted) spots.push({ spot, context: `hunted, board ${spot.board.join(' ')}` });

  const reach = { split: 0, allDirty: 0, oneDirty: 0, ahead: 0, noDirty: 0 };
  for (const { spot, context } of spots) {
    const truth = truthOf(spot);
    const notes = buildCoachReport({
      board: spot.board,
      heroCards: spot.hero,
      street: 'turn',
      opponents: [{ label: 'villain', range: opponentOf(spot) }],
      opponentStacks: [{ behind: 900, committedThisStreet: 0 }],
      pot: 100,
      contestablePot: 100,
      toCall: 0,
      heroCommittedThisStreet: 0,
      heroStack: 900,
      bigBlind: 10,
    }).teachingNotes.join('\n');
    assert.doesNotMatch(notes, /\b1 outs\b|Notice the split: 0 clean and \d+ dirty, out of/u, context);
    const split = /Notice the split: (\d+) clean and (\d+) dirty, out of (\d+) outs in total\./u.exec(notes);
    const allDirty = /Notice that (?:all (\d+) of|both) your outs are dirty\./u.exec(notes);
    const oneDirty = notes.includes('Notice that your one out is dirty.');
    const said = [split, allDirty, oneDirty || null].filter((form) => form !== null).length;
    if (truth.ahead) {
      assert.equal(split ?? allDirty ?? (oneDirty || null), null, `${context}: ahead, yet counted outs`);
      reach.ahead += 1;
    } else if (truth.dirty === 0) {
      assert.equal(said, 0, `${context}: no dirty card, yet a clean/dirty note: ${JSON.stringify(notes)}`);
      reach.noDirty += 1;
    } else if (truth.clean > 0) {
      assert.ok(split && said === 1, `${context}: ${truth.clean} clean, ${truth.dirty} dirty: ${notes}`);
      assert.deepEqual(split.slice(1).map(Number), [truth.clean, truth.dirty, truth.clean + truth.dirty]);
      reach.split += 1;
    } else if (truth.dirty === 1) {
      assert.ok(oneDirty && said === 1, `${context}: one dirty out, told ${JSON.stringify(notes)}`);
      assert.match(notes, /That out is not clean/u, context);
      reach.oneDirty += 1;
    } else {
      assert.ok(
        allDirty && said === 1,
        `${context}: ${truth.dirty} dirty outs, told ${JSON.stringify(notes)}`,
      );
      assert.equal(Number(allDirty[1] ?? 2), truth.dirty, context);
      assert.match(notes, /None of these outs is clean/u, context);
      reach.allDirty += 1;
    }
  }
  const floors = { split: 30, allDirty: 15, oneDirty: HUNT.wanted, ahead: 150, noDirty: 90 };
  for (const [form, floor] of Object.entries(floors)) {
    const reached = reach[form as keyof typeof reach];
    assert.ok(reached >= floor, `${form}: ${reached} spots, floor ${floor}; ${JSON.stringify(reach)}`);
  }
});
