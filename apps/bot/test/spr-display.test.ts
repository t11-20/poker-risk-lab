/**
 * The bot's SPR figure names its band in the label and prints one place, or more where one place would
 * read in the next band. The reveal and the verdict quote the computed figure as the card printed it, and
 * a quiz grades the raw ratio. The oracle is poker-math's `test/support/spr-figures.ts`, in exact arithmetic.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  accepted,
  bandIndex,
  bandIndexByName,
  isAccepted,
  placesOf,
  type Ratio,
  sprRatios,
} from '../../../packages/poker-math/test/support/spr-figures.ts';
import { calculate, expectedAnswer, figureLine, type NumericQuestion } from '../src/learn.ts';
import { numericLines, revealLines } from '../src/quiz.ts';

function question(ratio: Ratio): NumericQuestion {
  return {
    kind: 'numeric',
    id: 'spr-display-probe',
    prompt: 'What is the SPR?',
    calculation: { kind: 'spr', effectiveStack: ratio.num, pot: ratio.den },
    field: 'spr',
    unit: 'ratio',
    tolerance: 0.05,
    explanation: 'Effective stack over pot.',
  };
}

function card(ratio: Ratio): { band: string; figure: string } {
  const figure = calculate(question(ratio).calculation).figures.spr;
  assert.ok(figure !== undefined);
  assert.equal(figure.value, ratio.num / ratio.den, 'the quiz target is the unrounded ratio');
  const line = figureLine(figure);
  const match = /^Stack-to-pot ratio \(([a-z ]+)\): ([\d,]+\.\d+)$/u.exec(line);
  assert.ok(match !== null, `unexpected line "${line}"`);
  return { band: match[1] ?? '', figure: match[2] ?? '' };
}

function computedIn(lines: readonly string[]): string {
  const found = /the computed ([\d,.]+) to 1|The computed figure is ([\d,.]+) to 1/u.exec(lines.join('\n'));
  assert.ok(found !== null, lines.join('\n'));
  return found[1] ?? found[2] ?? '';
}

test('examples: the figures the review named, on the card, in the reveal and in the verdict', () => {
  const cases: readonly [Ratio, string][] = [
    [{ num: 999, den: 1000 }, '0.999'],
    [{ num: 24, den: 25 }, '0.96'],
    [{ num: 297, den: 100 }, '2.97'],
    [{ num: 1304, den: 100 }, '13.04'],
    [{ num: 1296, den: 100 }, '13.0'],
    [{ num: 247, den: 100 }, '2.5'],
  ];
  for (const [ratio, shown] of cases) {
    assert.equal(card(ratio).figure, shown);
    assert.equal(computedIn(revealLines(question(ratio))), shown);
    assert.equal(computedIn(numericLines(question(ratio), 1)), shown);
  }
  // An answer typed to more places than the card is quoted, with the figure, to its own.
  assert.match(
    numericLines(question({ num: 24, den: 25 }), 0.955).join('\n'),
    /^0\.955 to 1 is close .* 0\.960 to 1/mu,
  );
});

test('proved (exhaustive over stacks 0..600 into pots 1..300, 1e-4 steps within 0.1 of 1, 3, 6, 10, 13, k/100 to 20): the card figure is in its band; proved (exhaustive over the distinct ratios of those at an edge, and the distinct k/100): the reveal and a one-place verdict quote the same string', () => {
  let cases = 0;
  let nearEdge = 0;
  let quoted = 0;
  const seen = new Set<number>();
  for (const ratio of sprRatios()) {
    const raw = ratio.num / ratio.den;
    cases += 1;
    // 6/8 prints as 3/4 does. The reveal and verdict take most of the time, so each ratio is quoted once.
    if (seen.has(raw)) continue;
    seen.add(raw);
    const { band, figure } = card(ratio);
    assert.equal(bandIndexByName(band), bandIndex(BigInt(ratio.num), BigInt(ratio.den)), `${raw}: ${band}`);
    const ok = accepted(ratio, 1);
    assert.ok(isAccepted(figure, ok), `${ratio.num}/${ratio.den} reads ${figure} beside "${band}"`);
    if (ok.nearEdge) {
      nearEdge += 1;
      assert.ok(placesOf(figure, 1) > 1, `${ratio.num}/${ratio.den} reads ${figure} at an edge`);
    } else {
      const plain = raw.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      assert.equal(figure, plain, `${ratio.num}/${ratio.den} changed off an edge`);
    }
    if (!ok.nearEdge && ratio.den !== 100) continue;
    quoted += 1;
    assert.equal(expectedAnswer(question(ratio)).value, raw, 'graded on the raw ratio');
    assert.equal(computedIn(revealLines(question(ratio))), figure, `${ratio.num}/${ratio.den}: the reveal`);
    // A one-place answer: the verdict starts from the card's places, so it quotes the card's figure.
    const verdict = computedIn(numericLines(question(ratio), Number(raw.toFixed(1))));
    assert.equal(verdict, figure, `${raw}: the verdict`);
  }
  assert.equal(cases, 180_300 + 10_005 + 2001);
  // 4,113 distinct ratios sit where one place can read across an edge, and 930 more of k/100 are quoted.
  assert.ok(nearEdge >= 4000, `only ${nearEdge} distinct ratios reached a band edge`);
  assert.ok(quoted >= nearEdge + 900, `only ${quoted} ratios were quoted in a reveal and a verdict`);
});
