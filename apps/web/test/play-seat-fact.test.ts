/** The card's facts read "Your seat  seat 1". The label names the seat, so the value is its number. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { importPage } from './page-render.ts';

const play = await importPage<{
  seatFactText?: (input: { seat: number | null }) => string;
}>('../src/app/play/LiveTable.tsx');

it('gives the seat as its number under "Your seat"', () => {
  assert.ok(play.seatFactText, 'LiveTable exports no seatFactText');
  assert.equal(play.seatFactText({ seat: 0 }), '1');
  assert.equal(play.seatFactText({ seat: 4 }), '5');
  assert.equal(play.seatFactText({ seat: null }), 'watching');
});
