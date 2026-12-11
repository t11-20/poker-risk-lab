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

type Counts = { readonly refusal: unknown; readonly cleanCount: number; readonly dirtyCount: number };

/** Spots against three hands with counts random seeds rarely make; a single known hand makes no dirty card. */
function huntAgainstThree(first: number, wanted: number, keep: (outs: Counts) => boolean): Spot[] {
  const found: Spot[] = [];
  for (let seed = first; seed < first + 6_000 && found.length < wanted; seed += 1) {
    const spot = turnSpot(seed, 3);
    if (keep(computeOuts({ board: spot.board, heroCards: spot.hero, opponent: opponentOf(spot) }))) {
      found.push(spot);
    }
  }
  return found;
}

const SEEDS = { first: 35001, count: 400 };
// In front with no clean card and one or two dirty ones is not hunted: 120,000 seeded spots against two
// to five hands, and every two-hand range on 600 boards, never made either (the count went 0, then 3).
const HUNTS = {
  oneDirty: {
    wanted: 6,
    keep: (o: Counts) => o.refusal === null && o.cleanCount === 0 && o.dirtyCount === 1,
  },
  aheadOneDirty: {
    wanted: 6,
    keep: (o: Counts) => o.refusal !== null && o.cleanCount > 0 && o.dirtyCount === 1,
  },
  aheadAllDirty: {
    wanted: 6,
    keep: (o: Counts) => o.refusal !== null && o.cleanCount === 0 && o.dirtyCount > 1,
  },
};
const HUNT_FIRST = 34001;

test(`P12: the clean/dirty note agrees with the cards, never splits a count with no clean side, and agrees in number with one (property-tested, ${SEEDS.count} turn spots seeds ${SEEDS.first}.. plus 6 hunted for each of one dirty out and no clean one, one dirty card while in front, and no clean card while in front, seeds ${HUNT_FIRST}..)`, () => {
  const spots: { spot: Spot; context: string }[] = [];
  for (let seed = SEEDS.first; seed < SEEDS.first + SEEDS.count; seed += 1) {
    spots.push({ spot: turnSpot(seed, seed % 2 === 0 ? 1 : 3), context: `turn seed ${seed}` });
  }
  for (const [name, { wanted, keep }] of Object.entries(HUNTS)) {
    const hunted = huntAgainstThree(HUNT_FIRST, wanted, keep);
    assert.equal(hunted.length, wanted, `${name}: hunted spots found`);
    for (const spot of hunted) spots.push({ spot, context: `hunted ${name}, board ${spot.board.join(' ')}` });
  }

  const reach = {
    split: 0,
    allDirty: 0,
    oneDirty: 0,
    aheadSplit: 0,
    aheadSplitOneDirty: 0,
    aheadAllDirty: 0,
    aheadNoDirty: 0,
    noDirty: 0,
  };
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
    assert.doesNotMatch(notes, /\b1 outs\b|\b1 dirty ones\b|Notice the split: 0 clean/u, context);
    const split = /Notice the split: (\d+) clean and (\d+) dirty, out of (\d+) outs in total\./u.exec(notes);
    const allDirty = /Notice that (?:all (\d+) of|both) your outs are dirty\./u.exec(notes);
    const oneDirty = notes.includes('Notice that your one out is dirty.');
    const aheadSplit =
      /Notice the split: (\d+) clean and (\d+) dirty — and notice that neither figure is a number of outs\./u.exec(
        notes,
      );
    const aheadAllDirty =
      /Notice that (?:all (\d+) cards|both cards) that keep you in front are dirty — and notice that the count is not a number of outs\./u.exec(
        notes,
      );
    const aheadOneDirty = notes.includes('Notice that the one card that keeps you in front is dirty');
    const said = [split, allDirty, oneDirty || null, aheadSplit, aheadAllDirty, aheadOneDirty || null].filter(
      (form) => form !== null,
    ).length;
    if (truth.ahead) {
      if (truth.dirty === 0) {
        assert.equal(said, 0, `${context}: in front with no dirty card, told ${JSON.stringify(notes)}`);
        reach.aheadNoDirty += 1;
      } else if (truth.clean > 0) {
        assert.ok(
          aheadSplit && said === 1,
          `${context}: in front, ${truth.clean} clean, ${truth.dirty} dirty: ${notes}`,
        );
        assert.deepEqual(aheadSplit.slice(1).map(Number), [truth.clean, truth.dirty], context);
        const on = truth.dirty === 1 ? 'on the dirty one' : `on each of the ${truth.dirty} dirty ones`;
        assert.ok(
          notes.includes(`${on} a hand the opponent can hold beats or ties you.`),
          `${context}: ${notes}`,
        );
        if (truth.dirty === 1) reach.aheadSplitOneDirty += 1;
        else reach.aheadSplit += 1;
      } else if (truth.dirty === 1) {
        assert.ok(
          aheadOneDirty && said === 1,
          `${context}: in front, one dirty card, told ${JSON.stringify(notes)}`,
        );
        assert.match(notes, /That card is not clean/u, context);
      } else {
        assert.ok(aheadAllDirty && said === 1, `${context}: in front, ${truth.dirty} dirty: ${notes}`);
        assert.equal(Number(aheadAllDirty[1] ?? 2), truth.dirty, context);
        assert.match(notes, /Not one of those cards is clean/u, context);
        reach.aheadAllDirty += 1;
      }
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
      assert.match(
        notes,
        truth.dirty === 2 ? /Neither of these outs is clean/u : /None of these outs is clean/u,
        context,
      );
      reach.allDirty += 1;
    }
  }
  const floors = {
    split: 30,
    allDirty: 15,
    oneDirty: HUNTS.oneDirty.wanted,
    aheadSplit: 70,
    aheadSplitOneDirty: HUNTS.aheadOneDirty.wanted,
    aheadAllDirty: HUNTS.aheadAllDirty.wanted,
    aheadNoDirty: 80,
    noDirty: 90,
  };
  for (const [form, floor] of Object.entries(floors)) {
    const reached = reach[form as keyof typeof reach];
    assert.ok(reached >= floor, `${form}: ${reached} spots, floor ${floor}; ${JSON.stringify(reach)}`);
  }
});
