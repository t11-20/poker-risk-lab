/**
 * The bot's SPR figure names its band in the label and prints one decimal, so the printed number must
 * read back inside that band. A quiz grades the raw ratio, so only the printed number moves.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculate, figureLine } from '../src/learn.ts';

/** The bands as the lesson states them: below 1, 1 to under 3, 3 to under 6, 6 to 13, above 13. */
const BAND_HOLDS: Readonly<Record<string, (x: number) => boolean>> = {
  'very low': (x) => x >= 0 && x < 1,
  low: (x) => x >= 1 && x < 3,
  medium: (x) => x >= 3 && x < 6,
  high: (x) => x >= 6 && x <= 13,
  'very high': (x) => x > 13,
};

test('proved (exhaustive over k/100, k=0..2000): the printed SPR is in the band its label names, and the graded value is raw', () => {
  let reached = 0;
  for (let k = 0; k <= 2000; k += 1) {
    const figure = calculate({ kind: 'spr', effectiveStack: k, pot: 100 }).figures.spr;
    assert.ok(figure !== undefined);
    const raw = k / 100;
    assert.equal(figure.value, raw, 'the quiz target is the unrounded ratio');
    const line = figureLine(figure);
    const match = /^Stack-to-pot ratio \(([a-z ]+)\): ([\d,]+\.\d)$/u.exec(line);
    assert.ok(match !== null, `unexpected line "${line}"`);
    const inside = BAND_HOLDS[match[1] ?? ''];
    assert.ok(inside !== undefined, `unknown band in "${line}"`);
    assert.ok(inside(raw), `${raw} is not ${match[1]}`);
    const printed = Number((match[2] ?? '').replaceAll(',', ''));
    assert.ok(inside(printed), `${raw} reads "${line}"`);
    assert.ok(Math.abs(printed - raw) <= 0.1 + 1e-9, `${raw} reads "${line}"`);
    // The line as it printed before any band check: `toLocaleString`, which rounds ties unlike `toFixed`.
    const plain = Number(raw.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
    if (inside(plain)) assert.equal(printed, plain, `${raw} moved off its plain rounding: "${line}"`);
    else reached += 1;
  }
  // Ratios the plain line rounded across 1, 3, 6 or 13: 19 on this grid.
  assert.ok(reached >= 19, `only ${reached} ratios reached a band edge`);
});
