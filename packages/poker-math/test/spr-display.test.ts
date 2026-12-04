/**
 * An SPR is classified on its raw value and printed rounded, so every printed SPR must read back as a
 * number inside the band printed beside it. The oracle is the bands as a reader states them, by name,
 * and "the closest figure at this precision that is still inside the band", checked by its neighbours.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCards } from '@prl/poker-engine';
import { buildCoachReport } from '../src/coach.ts';
import { exactRange } from '../src/ranges.ts';
import { commitmentThreshold, roundInside, sprShown, stackToPotRatio } from '../src/stacks.ts';

/** The five depths as the lesson states them: below 1, 1 to under 3, 3 to under 6, 6 to 13, above 13. */
const BAND_HOLDS: Readonly<Record<string, (x: number) => boolean>> = {
  'very-low': (x) => x >= 0 && x < 1,
  low: (x) => x >= 1 && x < 3,
  medium: (x) => x >= 3 && x < 6,
  high: (x) => x >= 6 && x <= 13,
  'very-high': (x) => x > 13,
};

function bandByName(x: number): string {
  const names = Object.keys(BAND_HOLDS).filter((name) => BAND_HOLDS[name]?.(x) === true);
  assert.equal(names.length, 1, `${x} sits in exactly one band`);
  return names[0] ?? '';
}

/**
 * The printed figure is in the band, no figure one step either side is both in it and closer, and it is
 * the site's plain `toFixed` rounding whenever that rounding is itself inside.
 */
function assertClosestInside(raw: number, printed: number, decimals: number, inside: (x: number) => boolean) {
  const step = 10 ** -decimals;
  const plain = Number(raw.toFixed(decimals));
  if (inside(plain)) assert.equal(printed, plain, `${raw} moved off its plain rounding away from an edge`);
  assert.ok(inside(printed), `${raw} printed as ${printed}, outside its band`);
  assert.ok(Math.abs(printed - raw) <= step + 1e-9, `${raw} printed as ${printed}, more than one step off`);
  for (const neighbour of [printed - step, printed + step]) {
    const closer = Math.abs(neighbour - raw) < Math.abs(printed - raw) - 1e-9;
    assert.ok(!(closer && inside(neighbour)), `${raw}: ${neighbour} is inside and closer than ${printed}`);
  }
}

function plainRoundingLeaves(raw: number, decimals: number, inside: (x: number) => boolean): boolean {
  return !inside(Number(raw.toFixed(decimals)));
}

function nextUp(x: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) + 1n);
  return view.getFloat64(0);
}

function nextDown(x: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) - 1n);
  return view.getFloat64(0);
}

const EDGE_DOUBLES = [1, 3, 6, 13].flatMap((edge) => [nextDown(edge), edge, nextUp(edge)]);

describe('the printed SPR reads back inside its own band', () => {
  it('examples: the helper at the edges, and one step inward only when rounding would cross', () => {
    assert.equal(sprShown(0.96, 1), 0.9);
    assert.equal(sprShown(2.97, 1), 2.9);
    assert.equal(sprShown(5.99, 1), 5.9);
    assert.equal(sprShown(13.02, 1), 13.1);
    assert.equal(sprShown(12.96, 1), 13, '13 itself is high, so 12.96 keeps its plain rounding');
    assert.equal(sprShown(0.94, 1), 0.9);
    assert.equal(sprShown(0.999, 2), 0.99);
    assert.equal(sprShown(13.004, 2), 13.01);
    for (const edge of EDGE_DOUBLES) {
      for (const decimals of [1, 2]) {
        assertClosestInside(
          edge,
          sprShown(edge, decimals),
          decimals,
          BAND_HOLDS[bandByName(edge)] ?? (() => false),
        );
      }
    }
    assert.equal(
      roundInside(1.004, 2, (x) => x > 1),
      1.01,
    );
    assert.throws(() => roundInside(0.5, 0, (x) => x > 0.2 && x < 0.8), RangeError);
  });

  it('proved (exhaustive over k/1000, k=0..20000): the working sentence names a band its own figure is in', () => {
    let reached = 0;
    for (let k = 0; k <= 20000; k += 1) {
      const result = stackToPotRatio(k, 1000);
      const match = /= ([\d.]+)\. There are ([\d.]+) pots behind, which is the "([a-z-]+)" band\./u.exec(
        result.explanation,
      );
      assert.ok(match !== null, result.explanation);
      const [, equals, behind, band] = match;
      assert.equal(equals, behind, 'one figure, printed twice');
      const inside = BAND_HOLDS[band ?? ''];
      assert.ok(inside !== undefined, `unknown band "${band}"`);
      assert.ok(inside(result.spr), `${result.spr} is not in the band it is called`);
      assertClosestInside(result.spr, Number(equals), 2, inside);
      if (plainRoundingLeaves(result.spr, 2, inside)) reached += 1;
    }
    // Ratios within half a step of 1, 3, 6 or 13 that `toFixed` rounds across an edge: 18 of them.
    assert.ok(reached >= 18, `only ${reached} ratios reached the band edge`);
  });

  it('proved (exhaustive over effective stacks 0..5000 into pots of 100 and 1000): the landmark after a pot-sized bet agrees with its figure', () => {
    let below = 0;
    let above = 0;
    let reached = 0;
    for (const pot of [100, 1000]) {
      for (let stack = 0; stack <= 5000; stack += 1) {
        const { sprAfterPotSizedBet, note } = commitmentThreshold({ effectiveStack: stack, pot });
        if (stack <= pot) {
          assert.match(note, /the SPR behind is 0\./u);
          continue;
        }
        const match = /an SPR of ([\d.]+)\. That is (1 or below|above 1),/u.exec(note);
        assert.ok(match !== null, note);
        const printed = Number(match[1]);
        const inside = match[2] === 'above 1' ? (x: number) => x > 1 : (x: number) => x <= 1;
        assert.ok(inside(sprAfterPotSizedBet), `${sprAfterPotSizedBet} is not "${match[2]}"`);
        assertClosestInside(sprAfterPotSizedBet, printed, 2, inside);
        if (match[2] === 'above 1') above += 1;
        else below += 1;
        if (plainRoundingLeaves(sprAfterPotSizedBet, 2, inside)) reached += 1;
      }
    }
    assert.ok(below >= 1000 && above >= 1000, `${below} at or below 1, ${above} above`);
    // 401 into 100 leaves 1.0033 behind, which plain rounding prints as 1 beside "above 1": 16 such stacks.
    assert.ok(reached >= 16, `only ${reached} stacks reached the landmark edge`);
  });

  it('proved (exhaustive over k/100, k=1..2000): the Coach notes print an SPR inside the band they describe', () => {
    const counts = { shallow: 0, deep: 0, reached: 0 };
    for (let k = 1; k <= 2000; k += 1) {
      const report = buildCoachReport({
        heroCards: parseCards('Qh Jc'),
        board: parseCards('6s 8s 7d 8d 5h'),
        street: 'river',
        opponents: [{ label: 'the caller', range: exactRange(parseCards('9c 9d')) }],
        pot: 100,
        contestablePot: 100,
        toCall: 0,
        heroCommittedThisStreet: 0,
        heroStack: 100_000,
        opponentStacks: [{ behind: k, committedThisStreet: 0 }],
        bigBlind: 10,
      });
      const raw = report.stackContext.spr;
      assert.equal(raw, k / 100);
      const inside = BAND_HOLDS[bandByName(raw)] ?? (() => false);
      const notes = report.teachingNotes
        .map((note) => /^At an SPR of ([\d.]+) (the stacks are shallow|there is a lot of money)/u.exec(note))
        .filter((match) => match !== null);
      assert.equal(
        notes.length,
        raw < 3 || raw > 10 ? 1 : 0,
        `SPR ${raw}: ${report.teachingNotes.join(' | ')}`,
      );
      const note = notes[0];
      if (note === undefined) continue;
      const printed = Number(note[1]);
      if (note[2] === 'the stacks are shallow') {
        assert.ok(raw < 3, `SPR ${raw} is called shallow`);
        assert.ok(printed < 3, `SPR ${raw} printed as ${note[1]} beside "shallow"`);
        counts.shallow += 1;
      } else {
        assert.ok(raw > 10, `SPR ${raw} is called deep`);
        counts.deep += 1;
      }
      assertClosestInside(raw, printed, 1, inside);
      if (plainRoundingLeaves(raw, 1, inside)) counts.reached += 1;
    }
    assert.deepEqual(
      { shallow: counts.shallow, deep: counts.deep },
      { shallow: 299, deep: 1000 },
      'k = 1..299 is under 3 and k = 1001..2000 is over 10',
    );
    // Ratios `toFixed` rounds across 1, 3 or 13. Those across 6 fall between the two notes. 13 of them.
    assert.ok(counts.reached >= 13, `only ${counts.reached} notes reached a band edge`);
  });
});
