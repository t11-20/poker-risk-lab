/**
 * An exact equity count is showdowns: on a complete board there is one and no run-out left to play.
 * The lesson "playing the board" asks for exactly that spot.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lessonsInReadingOrder } from '@prl/content';
import type { LiveCalculation } from '@prl/contracts';
import { computeCalculation } from '../src/lib/learn-calculations.ts';

function resultOf(board: string) {
  const calculation: LiveCalculation = { kind: 'equity', heroCards: 'AcKd', board, opponents: ['5c4d'] };
  const outcome = computeCalculation(calculation);
  assert.ok(outcome.ok, 'the calculation runs');
  return outcome.result;
}

test('a complete board is counted as one showdown, not a remaining run-out (REGRESSION)', () => {
  const result = resultOf('Th9d8c7s6h');
  assert.equal(result.method.note, 'Only one ending is possible.');
  const said = [result.method.note, ...result.assumptions].join(' ');
  assert.doesNotMatch(said, /run-out|remaining board/u);
});

test('control: on a flop every board to come is one showdown', () => {
  assert.equal(resultOf('Th9d2c').method.note, 'All 990 possible endings were counted.');
});

test('no equity calculator before the ranges lesson speaks of terms taught after it', () => {
  const order = lessonsInReadingOrder();
  const before = order.slice(
    0,
    order.findIndex((lesson) => lesson.id === 'ranges-and-combos'),
  );
  let read = 0;
  for (const block of before.flatMap((lesson) => lesson.blocks)) {
    if (block.kind !== 'liveCalculation' || block.calculation.kind !== 'equity') continue;
    const outcome = computeCalculation(block.calculation);
    assert.ok(outcome.ok);
    const { method, assumptions } = outcome.result;
    for (const said of [method.label, method.note, ...assumptions]) {
      assert.doesNotMatch(said, /\bequity\b|\branges?\b|enumerat|sampling error|the spot/iu);
      read += 1;
    }
  }
  assert.ok(read >= 20, `read ${read} sentences`);
});
