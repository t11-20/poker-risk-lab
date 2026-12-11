/**
 * The Learn SPR figure names its band in the label and prints one place, or more where one place would
 * read in the next band. The quiz verdict quotes the computed figure as that card prints it, and grades
 * the raw ratio. The oracle is poker-math's `test/support/spr-figures.ts`, in exact arithmetic.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QuizQuestion } from '@prl/contracts';
import { formatChips } from '@prl/ui/format';
import {
  accepted,
  bandIndex,
  bandIndexByName,
  isAccepted,
  placesOf,
  type Ratio,
  sprRatios,
} from '../../../packages/poker-math/test/support/spr-figures.ts';
import {
  computeCalculation,
  expectedFromResult,
  figureFormat,
  figureValue,
  quizVerdictFigures,
} from '../src/lib/learn-calculations.ts';

function question(ratio: Ratio): Extract<QuizQuestion, { kind: 'numeric' }> {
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

/** The card and the verdict as they print the SPR, and the graded value. */
function screen(ratio: Ratio) {
  const asked = question(ratio);
  const outcome = computeCalculation(asked.calculation);
  assert.ok(outcome.ok, `${ratio.num}/${ratio.den}`);
  const figure = outcome.result.figures.find((entry) => entry.key === 'spr');
  assert.ok(figure !== undefined);
  // `Metric` prints a `number` figure with `formatChips` at the figure's decimals.
  assert.equal(figureFormat(figure), 'number');
  const card = formatChips(figureValue(figure), { decimals: figure.decimals ?? 0 });
  const expected = expectedFromResult(outcome.result, asked);
  assert.ok(expected.ok);
  const verdict = quizVerdictFigures(asked, expected.expected.value, expected.expected.value);
  return { figure, card, verdict, graded: expected.expected.value };
}

test('examples: the figures the review named, on the card and in the verdict', () => {
  const cases: readonly [Ratio, string][] = [
    [{ num: 999, den: 1000 }, '0.999'],
    [{ num: 24, den: 25 }, '0.96'],
    [{ num: 297, den: 100 }, '2.97'],
    [{ num: 1304, den: 100 }, '13.04'],
    [{ num: 1296, den: 100 }, '13.0'],
    [{ num: 247, den: 100 }, '2.5'],
  ];
  for (const [ratio, shown] of cases) {
    const { card, verdict, graded } = screen(ratio);
    assert.equal(card, shown);
    assert.equal(verdict.computed, `${shown} to 1`);
    assert.equal(graded, ratio.num / ratio.den);
  }
  const typed = quizVerdictFigures(question({ num: 999, den: 1000 }), 1, 0.999);
  assert.deepEqual(typed, { yours: '1.000 to 1', computed: '0.999 to 1' }, 'both quoted to one precision');
});

test('proved (exhaustive over stacks 0..600 into pots 1..300, 1e-4 steps within 0.1 of 1, 3, 6, 10, 13, k/100 to 20): the card figure is in its band, the verdict quotes the same string, and the quiz grades the raw ratio', () => {
  let cases = 0;
  let nearEdge = 0;
  for (const ratio of sprRatios()) {
    const { figure, card, verdict, graded } = screen(ratio);
    const band = /^Stack-to-pot ratio — ([a-z ]+)$/u.exec(figure.label)?.[1] ?? '';
    assert.equal(bandIndexByName(band), bandIndex(BigInt(ratio.num), BigInt(ratio.den)), figure.label);
    const ok = accepted(ratio, 1);
    assert.ok(isAccepted(card, ok), `${ratio.num}/${ratio.den} prints as ${card} beside "${band}"`);
    assert.equal(verdict.computed, `${card} to 1`, `${ratio.num}/${ratio.den}: the card and the verdict`);
    assert.equal(graded, ratio.num / ratio.den, 'the quiz target is the unrounded ratio');
    if (ok.nearEdge) {
      nearEdge += 1;
      assert.ok(placesOf(card, 1) > 1, `${ratio.num}/${ratio.den} reads ${card} at an edge`);
    } else {
      assert.equal(card, (ratio.num / ratio.den).toFixed(1), `${ratio.num}/${ratio.den} changed off an edge`);
    }
    cases += 1;
  }
  assert.equal(cases, 180_300 + 10_005 + 2001);
  assert.ok(nearEdge >= 3000, `only ${nearEdge} ratios reached a band edge`);
});

test('proved (exhaustive over pot 1..300 and to-call 1..300): a pot-odds verdict near 1 or 3 to 1 keeps one place', () => {
  let cases = 0;
  for (let pot = 1; pot <= 300; pot += 1) {
    for (let toCall = 1; toCall <= 300; toCall += 1) {
      const asked: Extract<QuizQuestion, { kind: 'numeric' }> = {
        kind: 'numeric',
        id: 'pot-odds-probe',
        prompt: 'What price?',
        calculation: { kind: 'potOdds', pot, toCall },
        field: 'oddsRatio',
        unit: 'ratio',
        tolerance: 0.1,
        explanation: 'Pot over call.',
      };
      const value = pot / toCall;
      const { computed } = quizVerdictFigures(asked, value, value);
      assert.equal(computed, `${value.toFixed(1)} to 1`, `${pot} into ${toCall}`);
      cases += 1;
    }
  }
  assert.equal(cases, 90_000);
});
