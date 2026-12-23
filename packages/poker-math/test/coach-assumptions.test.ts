/**
 * The Coach's assumptions state each range once, however many seats hold it, and name a policy range
 * rather than list its hands. Pooled equity keeps one sampling note, however many times it is pooled.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCards } from '@prl/poker-engine';
import { buildCoachReport, type CoachInput } from '../src/coach.ts';
import { combineMonteCarlo, monteCarloEquity, samplingAssumption } from '../src/equity.ts';
import { exactRange, parseRange } from '../src/ranges.ts';

const HERO = parseCards('Ah Kh');
const BOARD = parseCards('Qh 7d 2c');
const WIDE = parseRange('22+, A2s+, KTs+, QJs, A9o+, KQo', [...HERO, ...BOARD]);
const TIGHT = parseRange('TT+, AQs+, AKo', [...HERO, ...BOARD]);

function flop(opponents: CoachInput['opponents']): ReturnType<typeof buildCoachReport> {
  return buildCoachReport({
    heroCards: HERO,
    board: BOARD,
    street: 'flop',
    opponents,
    pot: 60,
    contestablePot: 60,
    toCall: 0,
    heroCommittedThisStreet: 0,
    heroStack: 1_000,
    opponentStacks: opponents.map(() => ({ behind: 1_000, committedThisStreet: 0 })),
    bigBlind: 10,
    samples: 400,
    seed: 3,
  });
}

const rangeLines = (report: ReturnType<typeof buildCoachReport>) =>
  report.assumptions.filter((line) => / one of [\d,]+ two-card combinations/u.test(line));

test('seats that share a range are named together on one line', () => {
  const report = flop([
    { label: 'seat 2', range: WIDE },
    { label: 'seat 3', range: WIDE },
    { label: 'seat 5', range: WIDE },
  ]);
  assert.deepEqual(rangeLines(report), [
    `Seat 2, Seat 3 and Seat 5 each hold one of ${WIDE.combos.length} two-card combinations, each equally likely: ${WIDE.notation}.`,
  ]);
});

test('seats with different ranges keep a line each (control)', () => {
  const report = flop([
    { label: 'seat 2', range: WIDE },
    { label: 'seat 3', range: TIGHT },
    { label: 'seat 5', range: WIDE },
  ]);
  const lines = rangeLines(report);
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.ok(lines[0]?.startsWith('Seat 2 and Seat 5 each hold one of'), lines[0]);
  assert.ok(lines[1]?.startsWith('Seat 3 holds one of'), lines[1]);
});

test('a named range is named, not listed, and an exact hand is still spelled out', () => {
  const report = flop([
    { label: 'seat 2', range: WIDE, rangeName: 'the strongest 40%' },
    { label: 'seat 3', range: exactRange(parseCards('Qs Qd')) },
  ]);
  assert.deepEqual(report.assumptions.slice(1, 4), [
    'You hold exactly AhKh.',
    `Seat 2 holds one of ${WIDE.combos.length} two-card combinations from the strongest 40%, each equally likely.`,
    'Seat 3 holds exactly QsQd.',
  ]);
  assert.doesNotMatch(report.assumptions.join(' '), /22\+/u, 'the hand list is not repeated');
});

test('a range whose label describes it is not made the subject of the sentence', () => {
  // The Lab labels the opponent with the range's description and names the range the same.
  const label = 'a tight opening range';
  const report = flop([{ label, range: WIDE, rangeName: label }]);
  assert.deepEqual(rangeLines(report), [
    `The opponent holds one of ${WIDE.combos.length} two-card combinations from a tight opening range, each equally likely: ${WIDE.notation}.`,
  ]);
  assert.doesNotMatch(report.assumptions.join(' '), /starting hands|^A tight opening range holds/mu);
});

test('the method is said under "How certain is this?", not among the assumptions', () => {
  const report = flop([{ label: 'seat 2', range: WIDE }]);
  assert.doesNotMatch(report.assumptions.join(' '), /sampl|enumerat|exact count/iu);
  assert.match(report.uncertainty.summary, /^(?:An estimate from|An exact count over) /u);
});

test('pooled shards keep one sampling note, and so does a pooled result pooled again', () => {
  const spec = {
    players: [
      { label: 'you', range: exactRange(HERO) },
      { label: 'them', range: WIDE },
    ],
    board: BOARD,
  };
  const shards = [3, 7].map((seed) => monteCarloEquity(spec, { samples: 1_000, seed }));
  const pooled = combineMonteCarlo(shards);
  const [first] = shards;
  assert.ok(first !== undefined);
  assert.ok(first.assumptions.includes(samplingAssumption(first.trials)), 'a shard carries its own note');
  const byWording = [
    ...first.assumptions.filter((note) => !note.startsWith('Estimated by sampling')),
    'Estimated by sampling 2,000 random run-outs across 2 independent shards.',
  ];
  assert.deepEqual(pooled.assumptions, byWording);
  assert.equal(pooled.assumptions.filter((note) => note.startsWith('Estimated by sampling')).length, 1);
  const again = combineMonteCarlo([pooled, pooled]);
  assert.deepEqual(
    again.assumptions.filter((note) => note.startsWith('Estimated by sampling')),
    ['Estimated by sampling 4,000 random run-outs across 2 independent shards.'],
  );
});

test('seats labelled by their range name are counted, so no range line repeats the name', () => {
  const heroCards = parseCards('Ah Kd');
  const board = parseCards('7c 8d 2s');
  const jam = parseRange('TT+,AQs+', [...heroCards, ...board]);
  const call = parseRange('22+,ATs+,ATo+', [...heroCards, ...board]);
  const lines = (opponents: readonly (readonly [string, typeof jam])[]): string[] =>
    buildCoachReport({
      heroCards,
      board,
      street: 'flop',
      opponents: opponents.map(([label, range]) => ({ label, range, rangeName: label })),
      pot: 300,
      contestablePot: 300,
      toCall: 0,
      heroCommittedThisStreet: 0,
      heroStack: 1_000,
      opponentStacks: opponents.map(() => ({ behind: 0, committedThisStreet: 0 })),
      bigBlind: 10,
      samples: 500,
      seed: 1,
    }).assumptions.filter((line) => /\bholds?\b/u.test(line) && !line.startsWith('You hold'));
  const twoJams = lines([
    ['a jamming range', jam],
    ['a jamming range', jam],
  ]);
  assert.deepEqual(
    twoJams.map((line) => line.split(' one of')[0]),
    ['2 opponents each hold'],
  );
  const twoNames = lines([
    ['a jamming range', jam],
    ['a calling range', call],
  ]);
  assert.deepEqual(
    twoNames.map((line) => line.split(' one of')[0]),
    ['One opponent holds', 'One opponent holds'],
  );
  assert.ok(twoNames[1]?.includes('from a calling range'), twoNames.join(' | '));
  assert.deepEqual(
    lines([['a jamming range', jam]]).map((line) => line.split(' one of')[0]),
    ['The opponent holds'],
  );
  for (const line of [...twoJams, ...twoNames])
    assert.equal(line.split('jamming range').length <= 2, true, line);
});
