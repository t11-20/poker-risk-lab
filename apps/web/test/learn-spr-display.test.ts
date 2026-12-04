/**
 * The Learn SPR figure names its band in the label and prints one decimal, so the printed number must
 * read back inside that band. The quiz grades the raw ratio, so only the printed number moves.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QuizQuestion } from '@prl/contracts';
import { formatChips } from '@prl/ui/format';
import {
  computeCalculation,
  expectedFromResult,
  figureFormat,
  figureValue,
} from '../src/lib/learn-calculations.ts';

/** The bands as the lesson states them: below 1, 1 to under 3, 3 to under 6, 6 to 13, above 13. */
const BAND_HOLDS: Readonly<Record<string, (x: number) => boolean>> = {
  'very low': (x) => x >= 0 && x < 1,
  low: (x) => x >= 1 && x < 3,
  medium: (x) => x >= 3 && x < 6,
  high: (x) => x >= 6 && x <= 13,
  'very high': (x) => x > 13,
};

function question(effectiveStack: number): Extract<QuizQuestion, { kind: 'numeric' }> {
  return {
    kind: 'numeric',
    id: 'spr-display-probe',
    prompt: 'What is the SPR?',
    calculation: { kind: 'spr', effectiveStack, pot: 100 },
    field: 'spr',
    unit: 'ratio',
    tolerance: 0.05,
    explanation: 'Effective stack over pot.',
  };
}

test('proved (exhaustive over k/100, k=0..2000): the printed SPR is in the band its label names, and the quiz grades the raw ratio', () => {
  let reached = 0;
  for (let k = 0; k <= 2000; k += 1) {
    const outcome = computeCalculation(question(k).calculation);
    assert.ok(outcome.ok, `k = ${k}`);
    const figure = outcome.result.figures.find((entry) => entry.key === 'spr');
    assert.ok(figure !== undefined);
    const band = /^Stack-to-pot ratio — ([a-z ]+)$/u.exec(figure.label)?.[1] ?? '';
    const inside = BAND_HOLDS[band];
    assert.ok(inside !== undefined, `unknown band in "${figure.label}"`);
    const raw = k / 100;
    assert.ok(inside(raw), `${raw} is not ${band}`);
    // `Metric` prints a `number` figure with `formatChips` at the figure's decimals.
    assert.equal(figureFormat(figure), 'number');
    const text = formatChips(figureValue(figure), { decimals: figure.decimals ?? 1 });
    const printed = Number(text.replaceAll(',', ''));
    assert.ok(inside(printed), `${raw} prints as ${text} beside "${band}"`);
    assert.ok(Math.abs(printed - raw) <= 0.1 + 1e-9, `${raw} prints as ${text}`);
    const plain = Number(formatChips(raw, { decimals: 1 }).replaceAll(',', ''));
    if (inside(plain)) assert.equal(printed, plain, `${raw} moved off its plain rounding: ${text}`);
    if (printed !== Number(raw.toFixed(1))) reached += 1;

    const expected = expectedFromResult(outcome.result, question(k));
    assert.ok(expected.ok);
    assert.equal(expected.expected.value, raw, 'the quiz target is the unrounded ratio');
  }
  // Ratios `toFixed(1)` rounds across 1, 3, 6 or 13: 18 on this grid.
  assert.ok(reached >= 18, `only ${reached} ratios reached a band edge`);
});
