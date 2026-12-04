/**
 * The exact and Monte Carlo loops against `reference-equity.ts`, the same algorithms written plainly.
 * Every figure must be the same double, not merely close: the fast loops reorder no run-out and no
 * random draw, so any difference is a bug in them.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Card, parseCards } from '@prl/poker-engine';
import { type EquityResult, type EquitySpec, exactEquity, monteCarloEquity } from '../src/equity.ts';
import { exactRange, parseRange } from '../src/ranges.ts';
import { type ReferenceTally, referenceExact, referenceMonteCarlo } from './reference-equity.ts';

const known = (cards: string) => exactRange(parseCards(cards));
const range = (notation: string, seen: string) => parseRange(notation, parseCards(seen));

/** Twenty dead cards leave 98,280 preflop run-outs, few enough for the plain reference. */
const PREFLOP_DEAD: readonly Card[] = parseCards(
  '2c 2d 3c 3d 4c 4d 5c 5d 6c 6d 8c 8d 9c 9d Tc Td Jc Jd 7s 7h',
);

const SPECS: Readonly<Record<string, EquitySpec>> = {
  'preflop, three known hands': {
    players: [
      { label: 'you', range: known('Ah Ks') },
      { label: 'a', range: known('Qs Qh') },
      { label: 'b', range: known('Kc Kd') },
    ],
    board: [],
    deadCards: PREFLOP_DEAD,
  },
  'flop, a hand against a range': {
    players: [
      { label: 'you', range: known('Ah Kd') },
      { label: 'a', range: range('22+, A2s+, K9s+, Q9s+, T9s, A9o+, KTo+', 'Ah Kd Kc 9s 4h') },
    ],
    board: parseCards('Kc 9s 4h'),
  },
  'flop, three ways with a dead card': {
    players: [
      { label: 'you', range: known('8h 7h') },
      { label: 'a', range: range('TT+, AQs+', '8h 7h 9h 6c 2h Ad') },
      { label: 'b', range: known('Js Jd') },
    ],
    board: parseCards('9h 6c 2h'),
    deadCards: parseCards('Ad'),
  },
  'turn, two ranges and two side contests': {
    players: [
      { label: 'you', range: known('As Qs') },
      { label: 'a', range: range('99+, AJs+', 'As Qs Ks 7s 2d 3c') },
      { label: 'b', range: range('KQs, KJs, 77', 'As Qs Ks 7s 2d 3c') },
    ],
    board: parseCards('Ks 7s 2d 3c'),
    contests: [[1], [2]],
  },
  'river, a chop-heavy board': {
    players: [
      { label: 'you', range: known('2c 3d') },
      { label: 'a', range: range('22+, A2o+', '2c 3d Ah Kh Qh Jh Th') },
    ],
    board: parseCards('Ah Kh Qh Jh Th'),
  },
};

function assertSameFigures(fast: EquityResult, reference: ReferenceTally, matchups: boolean): void {
  assert.ok(reference.trials > 0, 'a reference that tallied nothing proves nothing');
  assert.equal(fast.trials, reference.trials);
  if (matchups) assert.equal(fast.matchups, reference.matchups);
  fast.players.forEach((player, i) => {
    const win = (reference.wins[i] ?? Number.NaN) / reference.trials;
    const tie = (reference.ties[i] ?? Number.NaN) / reference.trials;
    assert.equal(player.win, win, `${player.label} win`);
    assert.equal(player.tie, tie, `${player.label} tie`);
    assert.equal(
      player.equity,
      (reference.share[i] ?? Number.NaN) / reference.trials,
      `${player.label} equity`,
    );
  });
  assert.deepEqual(
    fast.contestShares ?? [],
    reference.contestShare.map((sum) => sum / reference.trials),
  );
}

for (const [name, spec] of Object.entries(SPECS)) {
  test(`exact enumeration matches the plain reference: ${name}`, () => {
    assertSameFigures(exactEquity(spec), referenceExact(spec), true);
  });

  test(`Monte Carlo matches the plain reference draw for draw: ${name}`, () => {
    for (const seed of [1, 20_260_817]) {
      const fast = monteCarloEquity(spec, { samples: 3_000, seed });
      const reference = referenceMonteCarlo(spec, 3_000, seed);
      assertSameFigures(fast, reference, false);
      const mean = (reference.share[0] ?? 0) / reference.trials;
      const variance = Math.max(0, reference.firstShareSquaredSum / reference.trials - mean * mean);
      const stdDev = Math.sqrt((variance * reference.trials) / (reference.trials - 1));
      assert.equal(fast.confidence?.halfWidthPoints, ((1.96 * stdDev) / Math.sqrt(reference.trials)) * 100);
    }
  });
}

test('the preflop Monte Carlo path with no dead cards matches the reference', () => {
  const spec: EquitySpec = {
    players: [
      { label: 'you', range: known('As Ks') },
      { label: 'v', range: parseRange('random', parseCards('As Ks')) },
    ],
    board: [],
  };
  assertSameFigures(
    monteCarloEquity(spec, { samples: 20_000, seed: 20_260_817 }),
    referenceMonteCarlo(spec, 20_000, 20_260_817),
    false,
  );
});
