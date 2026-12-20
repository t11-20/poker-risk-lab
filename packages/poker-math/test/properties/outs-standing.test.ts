/**
 * Property P13: the standing an outs report states, and the cards it counts, are true. The standing is
 * counted hand by hand with `showdown-oracle.ts`, and the equity at the boundary card with `exactEquity`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Card, parseCards } from '@prl/poker-engine';
import { buildCoachReport, type CoachInput } from '../../src/coach.ts';
import { exactEquity } from '../../src/equity.ts';
import { computeOuts, type OutsResult } from '../../src/outs.ts';
import { type Combo, exactRange, type ParsedRange, parseRange } from '../../src/ranges.ts';
import { bundledScenarios } from './coach-grade-oracle.ts';
import { scenarioInput } from './scenario-input.ts';
import { showdownScore, shuffledDeck } from './showdown-oracle.ts';

const SEED = 41_001;
const CASES = 500;
const RANGES = [
  'QQ+,AKs',
  'TT+,AQs+,AKo',
  '77+,ATs+,KQs,AJo+',
  'KK+,AK',
  '55-99,A5s-A2s,KQo',
  'JTs,T9s,98s,87s,76s,AKs',
  'AKo,AQo',
  '22-66,T9s,98s',
];
const AHEAD = /already ahead|ahead on this board|you are ahead|it is ahead/u;

interface Spot {
  readonly where: string;
  readonly hero: readonly Card[];
  readonly board: readonly Card[];
  readonly opponent: ParsedRange;
}

interface Count {
  readonly beaten: number;
  readonly tied: number;
  readonly lost: number;
  readonly standing: 'ahead' | 'level' | 'behind';
}

function legalOf(spot: Spot, extra: readonly Card[] = []): Combo[] {
  const seen = new Set<Card>([...spot.hero, ...spot.board, ...extra]);
  return spot.opponent.combos.filter(([a, b]) => !seen.has(a) && !seen.has(b));
}

function countOf(spot: Spot): Count {
  const mine = showdownScore([...spot.hero, ...spot.board]);
  let beaten = 0;
  let tied = 0;
  let lost = 0;
  for (const [a, b] of legalOf(spot)) {
    const theirs = showdownScore([a, b, ...spot.board]);
    if (theirs < mine) beaten += 1;
    else if (theirs === mine) tied += 1;
    else lost += 1;
  }
  const standing = beaten > lost ? 'ahead' : lost > beaten ? 'behind' : 'level';
  return { beaten, tied, lost, standing };
}

function equityOn(spot: Spot, extra: readonly Card[]): number {
  const combos = legalOf(spot, extra);
  const range: ParsedRange = {
    notation: 'left',
    classes: [],
    combos,
    fractionOfAllHands: combos.length / 1326,
  };
  const result = exactEquity({
    board: [...spot.board, ...extra],
    players: [
      { label: 'hero', range: exactRange(spot.hero) },
      { label: 'opponent', range },
    ],
  });
  return result.players[0]?.equity ?? Number.NaN;
}

function near(actual: number, expected: number, what: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} against ${expected}`);
}

function inputFor(spot: Spot): CoachInput {
  return {
    heroCards: [...spot.hero],
    board: [...spot.board],
    street: spot.board.length === 3 ? 'flop' : 'turn',
    opponents: [{ label: 'opponent', range: spot.opponent }],
    pot: 140,
    contestablePot: 140,
    toCall: 40,
    heroCommittedThisStreet: 0,
    heroStack: 1_000,
    opponentStacks: [{ behind: 960, committedThisStreet: 40 }],
    bigBlind: 10,
    samples: 4_000,
    seed: 1,
  };
}

function phraseOf(count: Count, combos: number): string {
  if (count.standing === 'behind') return 'behind now';
  return count.tied === combos ? 'tied now' : 'level with their range now';
}

interface Reach {
  ahead: number;
  aheadUnderdog: number;
  level: number;
  tied: number;
  behindUnderdog: number;
  behindFavourite: number;
  lowering: number;
  rule: number;
}

/** Every claim one spot makes about its standing and its outs, checked against the counts above. */
function check(spot: Spot, outs: OutsResult, said: string, reach: Reach, ruleNote: string | null): void {
  const { where } = spot;
  const count = countOf(spot);
  const combos = legalOf(spot).length;
  assert.equal(outs.standing, count.standing, `${where}: ${JSON.stringify(count)}`);
  assert.deepEqual(
    outs.versusNow,
    { beaten: count.beaten, tied: count.tied, lost: count.lost, combos },
    where,
  );
  assert.equal(outs.refusal !== null, count.standing === 'ahead', `${where}: refused exactly when ahead`);
  assert.equal(/outs in total/u.test(outs.explanation), count.standing !== 'ahead', `${where}: a count`);
  near(outs.equityNow, equityOn(spot, []), `${where}: equity now`);

  const counted = [...outs.clean, ...outs.dirty];
  if (count.standing === 'ahead') {
    assert.match(outs.explanation, /None of them is an out, because your hand is already ahead/u, where);
    // Ahead by the board and the underdog by the cards to come are both said, and each only when true.
    const odds =
      outs.equityNow > 0.5
        ? 'so it is ahead. '
        : outs.equityNow === 0.5
          ? 'so it is ahead, at an even chance. '
          : 'so it is ahead, but the underdog with cards to come. ';
    assert.ok(outs.explanation.includes(odds), `${where}: ${outs.equityNow} but ${outs.explanation}`);
    assert.doesNotMatch(said, /behind now|level with their range|tied now/u, where);
    if (outs.equityNow <= 0.5) {
      assert.doesNotMatch(said, /leaves? you the favourite|change nothing/u, `${where}: not the favourite`);
      reach.aheadUnderdog += 1;
    }
    reach.ahead += 1;
    return;
  }
  // Exact sums decide the rule, so a card that holds equity exactly is not counted.
  for (const outcome of counted) {
    assert.ok(outcome.equityAfter > 0.5, `${where}: ${outcome.label} counted at ${outcome.equityAfter}`);
    assert.ok(outcome.equityAfter > outs.equityNow, `${where}: ${outcome.label} counted but lowers equity`);
  }
  const lowering = outs.neutral.filter((outcome) => outcome.equityAfter > 0.5);
  for (const outcome of lowering) {
    assert.ok(
      outcome.equityAfter <= outs.equityNow + 1e-12,
      `${where}: ${outcome.label} raises and is left out`,
    );
  }
  reach.lowering += lowering.length;
  // The cards either side of the line, recomputed by a second enumeration.
  const lowest = counted.at(-1);
  const highest = lowering[0];
  for (const outcome of [lowest, highest]) {
    if (outcome !== undefined)
      near(outcome.equityAfter, equityOn(spot, [outcome.card]), `${where}: ${outcome.label}`);
  }

  assert.doesNotMatch(said, AHEAD, `${where}: says ahead while ${count.standing}`);
  assert.doesNotMatch(said, /not drawing|not behind|, not outs\b/u, where);
  const phrase = phraseOf(count, combos);
  const favourite = outs.equityNow > 0.5;
  if (count.standing === 'level')
    assert.ok(outs.explanation.includes(`ou are ${phrase}`), `${where}: ${phrase}`);
  else assert.doesNotMatch(said, /level with their range|tied now/u, where);
  assert.equal(
    outs.explanation.includes(`ou are ${phrase}, but the favourite`),
    favourite,
    `${where}: favourite`,
  );
  if (ruleNote !== null) {
    assert.equal(
      ruleNote.endsWith(` You are ${phrase}, but the favourite.`),
      favourite,
      `${where}: rule note`,
    );
    assert.ok(!favourite || ruleNote.includes(phrase), where);
    reach.rule += 1;
  }
  if (count.standing === 'level') {
    reach.level += 1;
    if (count.tied === combos) reach.tied += 1;
  } else reach[favourite ? 'behindFavourite' : 'behindUnderdog'] += 1;
}

function textOf(report: ReturnType<typeof buildCoachReport>): string {
  return [
    report.outs?.explanation ?? '',
    ...report.teachingNotes,
    ...report.uncertainty.limitations,
    ...report.suggestion.whatWouldChangeIt,
  ].join(' ');
}

function sweep(spots: readonly Spot[], reach: Reach): void {
  for (const spot of spots) {
    const outs = computeOuts({ heroCards: spot.hero, board: spot.board, opponent: spot.opponent });
    const report = buildCoachReport(inputFor(spot));
    assert.ok(report.outs !== null, spot.where);
    assert.equal(report.outs.standing, outs.standing, `${spot.where}: the wire carries the standing`);
    assert.equal(report.outs.explanation, outs.explanation, spot.where);
    const ruleNote =
      report.teachingNotes.find((note) => note.startsWith('The rule of 2 and 4 gives')) ?? null;
    check(spot, outs, `${textOf(report)} ${outs.assumptions.join(' ')}`, reach, ruleNote);
  }
}

function randomSpots(): Spot[] {
  const spots: Spot[] = [];
  for (let seed = SEED; spots.length < CASES; seed += 1) {
    const deck = shuffledDeck(seed);
    const hero = deck.slice(0, 2);
    const board = deck.slice(2, seed % 2 === 0 ? 5 : 6);
    const dead = [...hero, ...board];
    const notation = RANGES[seed % RANGES.length] as string;
    const opponent = seed % 3 === 0 ? exactRange(deck.slice(7, 9)) : parseRange(notation, dead);
    if (opponent.combos.length === 0) continue;
    spots.push({ where: `seed ${seed}`, hero, board, opponent });
  }
  return spots;
}

function pinned(hero: string, board: string, opponent: string): Spot {
  const heroCards = parseCards(hero);
  const boardCards = parseCards(board);
  const range = /^\S\S \S\S$/u.test(opponent)
    ? exactRange(parseCards(opponent))
    : parseRange(opponent, [...heroCards, ...boardCards]);
  return {
    where: `${hero} on ${board} against ${opponent}`,
    hero: heroCards,
    board: boardCards,
    opponent: range,
  };
}

/** The review's spots, each a shape random deals rarely make. */
const PINNED: readonly [Spot, { standing: string; total: number; favourite: boolean }][] = [
  [pinned('Ac 8c', '4c 7c 5s', '55-99,A5s-A2s,KQo'), { standing: 'behind', total: 15, favourite: true }],
  [pinned('7c 2s', '9c Ac Qc', '7h 4c'), { standing: 'behind', total: 10, favourite: true }],
  [pinned('Ad Ks', '5h Ts Kd 5d', 'KK+,AK'), { standing: 'behind', total: 2, favourite: false }],
  [pinned('Ks Kd', '7c 4d 2h', 'AA,QQ'), { standing: 'level', total: 6, favourite: false }],
  [pinned('Ah Kh', 'Qh Jh 2c', 'As Ks'), { standing: 'level', total: 9, favourite: true }],
];

test('P13: the review spots read their true standing and count no card that lowers equity', () => {
  const reach = emptyReach();
  sweep(
    PINNED.map(([spot]) => spot),
    reach,
  );
  for (const [spot, expected] of PINNED) {
    const outs = computeOuts({ heroCards: spot.hero, board: spot.board, opponent: spot.opponent });
    assert.equal(outs.standing, expected.standing, spot.where);
    assert.equal(outs.totalOuts, expected.total, spot.where);
    assert.equal(outs.equityNow > 0.5, expected.favourite, spot.where);
    assert.match(outs.explanation, new RegExp(`: ${expected.total} outs? in total`, 'u'), spot.where);
  }
  const [kingsSpot] = PINNED[3] ?? [];
  assert.ok(kingsSpot !== undefined);
  const kings = computeOuts({
    heroCards: kingsSpot.hero,
    board: kingsSpot.board,
    opponent: kingsSpot.opponent,
  });
  near(kings.equityNow, 0.5, 'KsKd against AA,QQ is exactly even');
  assert.doesNotMatch(kings.explanation, /favourite/u, 'an even chance is not the favourite');
  assert.ok(reach.lowering >= 40 && reach.tied >= 1 && reach.level >= 2, JSON.stringify(reach));
});

function emptyReach(): Reach {
  return {
    ahead: 0,
    aheadUnderdog: 0,
    level: 0,
    tied: 0,
    behindUnderdog: 0,
    behindFavourite: 0,
    lowering: 0,
    rule: 0,
  };
}

test(`P13: standing, outs and wording agree with a hand-by-hand count (property-tested, ${CASES} flop and turn spots seeds ${SEED}.., plus every bundled scenario with an outs count)`, () => {
  const started = performance.now();
  const reach = emptyReach();
  sweep(randomSpots(), reach);
  const bundled = bundledScenarios().flatMap((scenario): Spot[] => {
    const input = scenarioInput(scenario);
    if (input.board.length < 3 || input.board.length > 4 || input.opponents.length !== 1) return [];
    const opponent = input.opponents[0]?.range;
    if (opponent === undefined) return [];
    return [{ where: scenario.id, hero: input.heroCards, board: input.board, opponent }];
  });
  assert.ok(bundled.length >= 20, `a sweep of nothing is not a pass: ${bundled.length} bundled spots`);
  sweep(bundled, reach);
  const floors: Reach = {
    ahead: 40,
    aheadUnderdog: 2,
    level: 2,
    tied: 1,
    behindUnderdog: 40,
    behindFavourite: 3,
    lowering: 10,
    rule: 40,
  };
  for (const [key, floor] of Object.entries(floors)) {
    assert.ok(reach[key as keyof Reach] >= floor, `${key} reached ${JSON.stringify(reach)}`);
  }
  console.log(
    `      ${JSON.stringify(reach)}, ${bundled.length} bundled, ${Math.round(performance.now() - started)} ms`,
  );
});
