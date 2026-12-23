/** Figures in the Coach's sentences are grouped as the figures beside them are. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chips, chipsToOne, signedChips } from '../src/format.ts';
import { potOdds } from '../src/odds.ts';

test('chips are grouped in thousands, and decimals and signs are left alone', () => {
  const cases: readonly (readonly [number, string])[] = [
    [0, '0'],
    [999, '999'],
    [1000, '1,000'],
    [22000, '22,000'],
    [4092.8, '4,092.8'],
    [0.25, '0.25'],
    [1234567.89, '1,234,567.89'],
    [-1500, '-1,500'],
    [-150, '-150'],
    [-0.001, '0'],
  ];
  for (const [value, text] of cases) assert.equal(chips(value), text);
  assert.equal(signedChips(-1500), '(-1,500)');
  assert.equal(chipsToOne(4092.84), '4,092.8');
  assert.equal(chipsToOne(-1000), '-1,000.0');
  assert.equal(chipsToOne(-0.04), '0.0');
});

test('the price sentence groups its chips too', () => {
  const { explanation } = potOdds(26000, 22000);
  assert.match(explanation, /22,000/u);
  assert.doesNotMatch(explanation, /\d{4}/u);
});
