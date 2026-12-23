import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Card, cardToString, parseCards } from '@prl/poker-engine';
import { CallingRangeError, continuingRange, rankAgainstBoard } from '../../src/calling-range.ts';
import { buildCoachReport, type CoachInput, ruleOfThumbFor } from '../../src/coach.ts';
import {
  combineMonteCarlo,
  EquityError,
  type EquityResult,
  type EquitySpec,
  exactEquity,
  monteCarloEquity,
} from '../../src/equity.ts';
import {
  breakEvenFoldRate,
  evOfBet,
  evOfCall,
  evOfCheck,
  evOfRaise,
  requiredFoldEquity,
} from '../../src/ev.ts';
import { defenceFrequency, potOdds, priceLaidByBet, probabilityOfHitting, ruleOf24 } from '../../src/odds.ts';
import { computeOuts, OutsError } from '../../src/outs.ts';
import { type Combo, exactRange, type ParsedRange, parseRange } from '../../src/ranges.ts';
import { sprBandFor } from '../../src/spr-band.ts';
import { stackToPotRatio } from '../../src/stacks.ts';
import { ungrouped } from './coach-grade-oracle.ts';
import {
  aggressionValue,
  aheadOnBoard,
  callValue,
  hitChance,
  seeded,
  shares,
  showdownScore,
  showdownScores,
  shuffledDeck,
  stub,
  winners,
} from './showdown-oracle.ts';

function near(actual: number, expected: number, context: string, tolerance = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${context}: expected ${expected}, got ${actual}`);
}

function pair(cards: readonly Card[], offset: number): Combo {
  return [cards[offset] as Card, cards[offset + 1] as Card];
}

function rangeOf(combos: readonly Combo[]): ParsedRange {
  return { notation: 'property range', classes: [], combos, fractionOfAllHands: combos.length / 1326 };
}

function fixedSpot(board: string, hands: readonly string[], contests?: EquitySpec['contests']): EquitySpec {
  return {
    board: parseCards(board),
    players: hands.map((hand, seat) => ({ label: `seat ${seat}`, range: exactRange(parseCards(hand)) })),
    ...(contests === undefined ? {} : { contests }),
  };
}

function riverScores(spec: EquitySpec): { scores: number[][]; rejected: number } {
  const [first, second, third] = spec.players;
  assert.ok(first && second);
  const scores: number[][] = [];
  let rejected = 0;
  for (const a of first.range.combos) {
    for (const b of second.range.combos) {
      for (const c of third?.range.combos ?? [[]]) {
        const known = [...spec.board, ...(spec.deadCards ?? []), ...a, ...b, ...c];
        if (new Set(known).size !== known.length) {
          rejected += 1;
        } else {
          scores.push(showdownScores(spec.board, c.length === 0 ? [a, b] : [a, b, c]));
        }
      }
    }
  }
  return { scores, rejected };
}

function turnDeals(spec: EquitySpec): { river: Card; scores: number[] }[] {
  const hands = spec.players.map(({ range }) => {
    const [hand] = range.combos;
    assert.ok(hand && range.combos.length === 1);
    return hand;
  });
  return stub([...spec.board, ...(spec.deadCards ?? []), ...hands.flat()]).map((river) => ({
    river,
    scores: showdownScores([...spec.board, river], hands),
  }));
}

function expectedEquity(spec: EquitySpec, trials: readonly (readonly number[])[]) {
  const seats = spec.players.map((_, seat) => seat);
  const ranked = trials.map((score) => winners(score));
  const mean = (values: readonly number[]) => values.reduce((sum, x) => sum + x, 0) / trials.length;
  return {
    players: spec.players.map(({ label }, seat) => ({
      label,
      win: mean(ranked.map((won) => Number(won.length === 1 && won.includes(seat)))),
      tie: mean(ranked.map((won) => Number(won.length > 1 && won.includes(seat)))),
      lose: mean(ranked.map((won) => Number(!won.includes(seat)))),
      equity: mean(ranked.map((won) => (won.includes(seat) ? 1 / won.length : 0))),
    })),
    contests: (spec.contests ?? []).map((group) =>
      mean(trials.map((score) => shares(score, [0, ...group])[0] as number)),
    ),
    seats,
  };
}

function expectEquity(
  result: EquityResult,
  expected: ReturnType<typeof expectedEquity>,
  trials: number,
  context: string,
  tolerance?: number,
): void {
  assert.equal(result.trials, trials, context);
  assert.equal(result.players.length, expected.players.length, context);
  for (const seat of expected.seats) {
    const actual = result.players[seat];
    const want = expected.players[seat];
    assert.ok(actual && want);
    assert.equal(actual.label, want.label, context);
    for (const stat of ['win', 'tie', 'lose', 'equity'] as const) {
      near(actual[stat], want[stat], `${context}, seat ${seat} ${stat}`, tolerance);
    }
  }
  near(
    result.players.reduce((sum, seat) => sum + seat.equity, 0),
    1,
    `${context}, whole pot`,
  );
  const actualContests = result.contestShares ?? [];
  assert.equal(actualContests.length, expected.contests.length, `${context}, contest count`);
  for (const [i, want] of expected.contests.entries()) {
    near(actualContests[i] as number, want, `${context}, contest ${i}`, tolerance);
  }
}

const CONTESTS = [[1], [2], [1, 2], []] as const;
const TURN_SPOTS = [
  fixedSpot('Ah Kh Qh Jh', ['2s 3d', '4s 5d', 'Ts 9c'], CONTESTS),
  fixedSpot('Ac 2s 3c 9h', ['4d Kc', 'As Ad', '5s 7s'], CONTESTS),
  fixedSpot('Ks 9d 9c 2s', ['9h 2d', 'As Ah', 'Kc Qs'], CONTESTS),
];

test('P07 / 12: exact river range equities and contest shares (property-tested (64 cases, seeds 12001..12064))', () => {
  const reach = { headsUp: 0, threeWay: 0, blocked: 0, chops: 0 };
  for (let seed = 12001; seed <= 12064; seed += 1) {
    const deck = shuffledDeck(seed);
    const players = [
      [pair(deck, 6), pair(deck, 8), pair(deck, 10)],
      [pair(deck, 11), pair(deck, 13), pair(deck, 2)],
      [pair(deck, 14), pair(deck, 16), pair(deck, 4)],
    ].slice(0, seed % 2 === 0 ? 2 : 3);
    const spec: EquitySpec = {
      board: deck.slice(0, 5),
      deadCards: deck.slice(5, 6),
      players: players.map((combos, seat) => ({ label: `seat ${seat}`, range: rangeOf(combos) })),
      ...(players.length === 3 ? { contests: CONTESTS } : {}),
    };
    const { scores, rejected } = riverScores(spec);
    const actual = exactEquity(spec);
    assert.equal(actual.matchups, scores.length, `seed ${seed}, legal assignments`);
    expectEquity(actual, expectedEquity(spec, scores), scores.length, `seed ${seed}`);
    reach[players.length === 2 ? 'headsUp' : 'threeWay'] += scores.length;
    reach.blocked += rejected;
    reach.chops += scores.filter((score) => winners(score).length > 1).length;
  }
  assert.deepEqual(reach, { headsUp: 160, threeWay: 224, blocked: 768, chops: reach.chops });
  assert.ok(reach.chops >= 10, `river range chops reached ${reach.chops}`);
});

test('P07 / 12: each seat wins or splits only the pots it contests (proved (exhaustive over the 42 rivers of each of 3 fixed three-way turns))', () => {
  let rivers = 0;
  let threeWayChops = 0;
  let differingContests = 0;
  for (const [index, spec] of TURN_SPOTS.entries()) {
    const deals = turnDeals(spec);
    assert.equal(deals.length, 42);
    const scores = deals.map((deal) => deal.scores);
    expectEquity(exactEquity(spec), expectedEquity(spec, scores), 42, `turn example ${index}`);
    for (const { river, scores } of deals) {
      const expected = expectedEquity(spec, [scores]);
      const result = exactEquity({ ...spec, board: [...spec.board, river] });
      expectEquity(result, expected, 1, `turn example ${index}, river ${cardToString(river)}`);
      if (winners(scores).length === 3) threeWayChops += 1;
      if (expected.contests[0] !== expected.contests[1]) differingContests += 1;
      rivers += 1;
    }
  }
  assert.equal(rivers, 126);
  assert.ok(threeWayChops >= 10, `three-way chops reached ${threeWayChops}`);
  assert.ok(differingContests >= 42, `different hero shares across pots reached ${differingContests}`);
});

test('P07 / 12: Monte Carlo agrees with exact frequencies (property-tested (10000 cases, seeds 1729 and 8128), tolerance 0.04 per shard, 0.025 pooled)', () => {
  const [spec] = TURN_SPOTS;
  assert.ok(spec);
  const deals = turnDeals(spec);
  const expected = expectedEquity(
    spec,
    deals.map(({ scores }) => scores),
  );
  assert.equal(deals.length, 42);
  // Standard error of a share near 0.5 is 0.011 at 2,000 samples and 0.005 at 10,000; both bars are 3.5σ+.
  const shards = [
    monteCarloEquity(spec, { samples: 2_000, seed: 1729 }),
    monteCarloEquity(spec, { samples: 8_000, seed: 8128 }),
  ];
  expectEquity(shards[0] as EquityResult, expected, 2_000, 'seed 1729', 0.04);
  expectEquity(shards[1] as EquityResult, expected, 8_000, 'seed 8128', 0.04);
  expectEquity(combineMonteCarlo(shards), expected, 10_000, 'pooled samples, seeds 1729 and 8128', 0.025);
});

test('P07 / 12: pooling unequal shards keeps trial-weighted player and contest shares (examples)', () => {
  const [spec] = TURN_SPOTS;
  assert.ok(spec);
  const deals = turnDeals(spec);
  const different = deals.find(({ scores }) => shares(scores, [0, 1])[0] === 1);
  const split = deals.find(({ scores }) => winners(scores).length === 3);
  assert.ok(different && split, 'reach a hero win in a side pot and a three-way chop');
  const samples = [
    [different.scores, different.scores],
    [split.scores, split.scores, split.scores, split.scores, split.scores],
  ];
  const shards: EquityResult[] = samples.map((trials) => {
    const expected = expectedEquity(spec, trials);
    return {
      method: 'monte-carlo',
      trials: trials.length,
      matchups: 1,
      players: expected.players,
      contestShares: expected.contests,
      confidence: null,
      elapsedMs: 0,
      assumptions: [],
    };
  });
  const trials = samples.flat();
  assert.equal(trials.length, 7);
  const expected = expectedEquity(spec, trials);
  assert.notEqual(expected.contests[0], (1 + 0.5) / 2, 'equal weighting would change the side pot');
  expectEquity(combineMonteCarlo(shards), expected, 7, 'two side-pot wins and five three-way chops');
});

// Heads-up against one known hand each river leaves hero 0, 1/2 or 1, so only a win reaches the 0.9 bar.
function expectOutsByShowdown(spec: EquitySpec, context: string) {
  const [hero, villain] = spec.players;
  assert.ok(hero?.range.combos[0] && villain);
  const outs = computeOuts({ heroCards: hero.range.combos[0], board: spec.board, opponent: villain.range });
  const cases = turnDeals(spec);
  assert.equal(cases.length, 44, context);
  assert.equal(outs.cardsConsidered, 44, context);
  const outcomes = [...outs.clean, ...outs.dirty, ...outs.neutral];
  assert.deepEqual(outcomes.map(({ card }) => card).sort(), cases.map(({ river }) => river).sort(), context);
  const tally = { wins: 0, chops: 0, losses: 0 };
  let trialShare = 0;
  for (const { river, scores } of cases) {
    const [share] = shares(scores, [0, 1]);
    const result = outcomes.find(({ card }) => card === river);
    assert.ok(result && share !== undefined);
    const where = `${context}, river ${cardToString(river)}`;
    near(result.equityAfter, share, where);
    assert.equal(result.classification, share === 1 ? 'clean' : 'neutral', where);
    tally[share === 1 ? 'wins' : share === 0.5 ? 'chops' : 'losses'] += 1;
    trialShare += share;
  }
  assert.equal(outs.totalOuts, tally.wins, context);
  near(outs.equityNow, trialShare / 44, `${context}, equity before the river`);
  assert.equal(
    outs.refusal !== null,
    aheadOnBoard(spec.board, hero.range.combos[0], [villain.range.combos[0] ?? []]),
    `${context}, already ahead`,
  );
  return { outs, tally };
}

test('P07 / 13: only winning rivers are outs (proved (exhaustive over all 44 rivers of 4 fixed heads-up turns))', () => {
  const specs = [
    fixedSpot('Qc 7c 2h 9d', ['As Ks', 'Ac Kc']),
    fixedSpot('Ah Kd Qs Jc', ['2c 3d', 'Ts 9s']),
    fixedSpot('Qh 7h 4c Qd', ['Ah 9h', 'Ac Kd']),
    fixedSpot('Ac 2s 3c 9h', ['4d Kc', 'As Ad']),
  ];
  const reach = { wins: 0, chops: 0, losses: 0 };
  for (const [index, spec] of specs.entries()) {
    const { tally } = expectOutsByShowdown(spec, `turn example ${index}`);
    for (const key of ['wins', 'chops', 'losses'] as const) reach[key] += tally[key];
  }
  assert.ok(reach.wins >= 12 && reach.chops >= 35 && reach.losses >= 41, JSON.stringify(reach));
});

test('P07 / 12, 13: heads-up turn equity sums to 1 and a chop river is not an out (property-tested (300 cases, seeds 13001..13300))', () => {
  const reach = { spots: 0, wins: 0, chops: 0, losses: 0, behind: 0, ahead: 0 };
  for (let seed = 13001; seed <= 13300; seed += 1) {
    const deck = shuffledDeck(seed);
    const spec: EquitySpec = {
      board: deck.slice(0, 4),
      players: [
        { label: 'seat 0', range: exactRange(pair(deck, 4)) },
        { label: 'seat 1', range: exactRange(pair(deck, 6)) },
      ],
    };
    const deals = turnDeals(spec);
    expectEquity(
      exactEquity(spec),
      expectedEquity(
        spec,
        deals.map(({ scores }) => scores),
      ),
      44,
      `seed ${seed}`,
    );
    const { outs, tally } = expectOutsByShowdown(spec, `seed ${seed}`);
    for (const key of ['wins', 'chops', 'losses'] as const) reach[key] += tally[key];
    reach[outs.refusal === null ? 'behind' : 'ahead'] += 1;
    reach.spots += 1;
  }
  assert.equal(reach.spots, 300);
  const floors = { wins: 2_000, chops: 300, losses: 2_000, behind: 60, ahead: 60 };
  for (const [key, floor] of Object.entries(floors)) {
    assert.ok(reach[key as keyof typeof floors] >= floor, `${key} reached ${JSON.stringify(reach)}`);
  }
});

test('P07 / 13: a board with a repeated card is refused (proved (exhaustive over ordered duplicate positions on one flop, turn and river))', () => {
  const full = parseCards('Kd Qc 7h 3s 2d');
  const hero = parseCards('Ts 9s');
  const villain = exactRange(parseCards('As Ah'));
  const players = [
    { label: 'hero', range: exactRange(hero) },
    { label: 'villain', range: villain },
  ];
  let duplicates = 0;
  for (const size of [3, 4, 5]) {
    const clean = full.slice(0, size);
    for (const [from, card] of clean.entries()) {
      for (const to of clean.keys()) {
        if (from === to) continue;
        const board = clean.with(to, card);
        const spec = { players, board };
        const context = `board size ${size}, repeat slot ${from} in slot ${to}`;
        assert.throws(() => exactEquity(spec), EquityError, context);
        assert.throws(() => monteCarloEquity(spec, { samples: 10, seed: 1 }), EquityError, context);
        assert.throws(() => rankAgainstBoard(villain, board, hero), CallingRangeError, context);
        if (size < 5) {
          assert.throws(() => computeOuts({ heroCards: hero, board, opponent: villain }), OutsError, context);
        }
        duplicates += 1;
      }
    }
  }
  assert.equal(duplicates, 38);
});

type Scored = { readonly combo: Combo; readonly score: number };

function strengthOrder(combos: readonly Combo[], board: readonly Card[]): Scored[] {
  return combos
    .map((combo) => ({ combo, score: showdownScore([...combo, ...board]) }))
    .sort((a, b) => b.score - a.score);
}

// The fewest strongest hands whose count reaches n·2pot/(2pot + risk), in integer arithmetic, plus the
// hands tied with the last of them.
function strengthPrefix(ordered: readonly Scored[], pot: number, risk: number): Combo[] {
  const boundary = ordered.find((_, index) => (index + 1) * (2 * pot + risk) >= ordered.length * 2 * pot);
  assert.ok(boundary);
  return ordered.filter(({ score }) => score >= boundary.score).map(({ combo }) => combo);
}

function comboKeys(combos: readonly Combo[]): string[] {
  return combos.map(([a, b]) => `${Math.min(a, b)}/${Math.max(a, b)}`).sort();
}

test('P07 / P08: the strongest hands and all boundary ties continue, and a whole rational cut stays whole (proved (exhaustive over pot 1..60 × risk 0..120 for 2 fixed ranges))', () => {
  const board = parseCards('Kd Qc 7h 3s 2d');
  const hero = parseCards('Ts 9s');
  const ranges = [
    parseRange('QJ, AK, 77, KK', [...board, ...hero]),
    parseRange('KK, 77, K7s, AA, QJs, JTs, 98s, 97s', [...board, ...hero]),
  ];
  const reach = { cases: 0, exact: 0, rounded: 0, ties: 0, floatOvershoot: 0 };
  for (const range of ranges) {
    const order = rankAgainstBoard(range, board, hero);
    const ordered = strengthOrder(range.combos, board);
    const n = range.combos.length;
    for (let pot = 1; pot <= 60; pot += 1) {
      for (let risk = 0; risk <= 120; risk += 1) {
        const expected = strengthPrefix(ordered, pot, risk);
        const actual = continuingRange(order, pot, risk);
        const whole = (2 * pot * n) % (2 * pot + risk) === 0;
        const context = `${range.notation}, pot ${pot}, risk ${risk}`;
        near(actual.share, (2 * pot) / (2 * pot + risk), context);
        assert.deepEqual(comboKeys(actual.range.combos), comboKeys(expected), context);
        reach.cases += 1;
        reach[whole ? 'exact' : 'rounded'] += 1;
        const quota = Math.floor((2 * pot * n + 2 * pot + risk - 1) / (2 * pot + risk));
        reach.ties += Number(expected.length > quota);
        reach.floatOvershoot += Number(
          whole && (pot / (pot + risk / 2)) * n > (2 * pot * n) / (2 * pot + risk),
        );
      }
    }
  }
  assert.equal(reach.cases, 2 * 60 * 121);
  const floors = { exact: 300, rounded: 5_000, ties: 1_000, floatOvershoot: 10 };
  for (const [key, floor] of Object.entries(floors)) {
    assert.ok(reach[key as keyof typeof floors] >= floor, `${key} reached ${JSON.stringify(reach)}`);
  }
});

test('P08 / 14: call EV, pot odds, bet price and MDF are one formula (proved (exhaustive over integer pot 0..200 × call or bet 0..200, equity in eighths))', () => {
  const reach = { calls: 0, equityCases: 0, bets: 0, positive: 0, zero: 0, negative: 0 };
  for (let pot = 0; pot <= 200; pot += 1) {
    for (let stake = 0; stake <= 200; stake += 1) {
      const context = `pot ${pot}, stake ${stake}`;
      const odds = potOdds(pot, stake);
      const callRoot = stake === 0 ? 0 : stake / (pot + stake);
      assert.equal(odds.pot, pot, context);
      assert.equal(odds.toCall, stake, context);
      assert.equal(odds.oddsRatio, stake === 0 ? null : pot / stake, context);
      near(odds.breakEvenEquity, callRoot, context);
      near(evOfCall({ pot, toCall: stake, equity: callRoot }).ev, 0, `${context}, call root`);
      reach.calls += 1;
      for (let eighths = 0; eighths <= 8; eighths += 1) {
        const equity = eighths / 8;
        const ev = evOfCall({ pot, toCall: stake, equity }).ev;
        near(ev, callValue(pot, stake, equity), `${context}, equity ${equity}`);
        // Eighths and integers are exact in binary, so the sign is decided without rounding.
        const sign = Math.sign(eighths * (pot + stake) - 8 * stake);
        assert.equal(Math.sign(ev) === 0 ? 0 : Math.sign(ev), sign, `${context}, equity ${equity}, sign`);
        reach[sign > 0 ? 'positive' : sign < 0 ? 'negative' : 'zero'] += 1;
        if (stake === 0) near(evOfCheck({ pot, equity }).ev, callValue(pot, 0, equity), `${context}, check`);
        reach.equityCases += 1;
      }
      if (stake === 0) {
        assert.throws(() => defenceFrequency(pot, stake), /check/, context);
        assert.throws(() => priceLaidByBet(pot, stake), /check/, context);
        continue;
      }
      const price = priceLaidByBet(pot, stake);
      assert.equal(price.pot, pot + stake, context);
      assert.equal(price.toCall, stake, context);
      near(price.oddsRatio as number, 1 + pot / stake, `${context}, ratio laid`);
      near(price.breakEvenEquity, stake / (pot + 2 * stake), `${context}, price laid`);
      near(
        evOfCall({ pot: pot + stake, toCall: stake, equity: price.breakEvenEquity }).ev,
        0,
        `${context}, caller`,
      );
      const defence = defenceFrequency(pot, stake);
      const alpha = 1 / (1 + pot / stake);
      near(defence.alpha, alpha, `${context}, bluff break-even`);
      near(defence.minimumDefenceFrequency, 1 - alpha, `${context}, MDF`);
      near(defence.alpha + defence.minimumDefenceFrequency, 1, `${context}, alpha + MDF`);
      near(aggressionValue(pot, stake, stake, defence.alpha, 0), 0, `${context}, bluff root`);
      reach.bets += 1;
    }
  }
  assert.equal(reach.calls, 201 * 201);
  assert.equal(reach.equityCases, 201 * 201 * 9);
  assert.equal(reach.bets, 201 * 200);
  assert.ok(
    reach.zero >= 500 && reach.positive >= 100_000 && reach.negative >= 100_000,
    JSON.stringify(reach),
  );
});

test('P08 / 14: probabilityOfHitting counts disjoint draws and the rule of 2 and 4 is 2 points per out per card (proved (exhaustive over 44..47 unseen cards: 0..unseen outs for one draw, 0..25 for two, the ruleOf24 cap))', () => {
  let reach = 0;
  for (const draws of [1, 2] as const) {
    for (let unseen = 44; unseen <= 47; unseen += 1) {
      for (let outs = 0; outs <= Math.min(unseen, 50 / draws); outs += 1) {
        const context = `outs ${outs}, unseen ${unseen}, draws ${draws}`;
        near(probabilityOfHitting(outs, unseen, draws).probability, hitChance(outs, unseen, draws), context);
        assert.equal(ruleOf24(outs, draws).estimatePercent, 2 * outs * draws, context);
        reach += 1;
      }
    }
  }
  assert.equal(reach, 290);
});

test('P08 / 14: a known hand removes cards from the shortcut comparison (examples)', () => {
  const examples = [
    { board: '7s 6d 2c', hero: '9s 8s', villain: 'Ah Ad', draws: 2, unseen: 45, clean: 8 },
    { board: 'Qh 7h 4c Qd', hero: 'Ah 9h', villain: 'Ac Kd', draws: 1, unseen: 44, clean: 12 },
  ] as const;
  let reach = 0;
  for (const { board, hero, villain, draws, unseen, clean } of examples) {
    const community = parseCards(board);
    const hands = [parseCards(hero), parseCards(villain)] as const;
    const deck = stub([...community, ...hands.flat()]);
    assert.equal(deck.length, unseen);
    let cleanByShowdown = 0;
    for (const next of deck) {
      const tails = draws === 1 ? [[]] : deck.filter((card) => card !== next).map((card) => [card]);
      const share =
        tails.reduce((sum, tail) => {
          const scores = showdownScores([...community, next, ...tail], hands);
          return sum + (shares(scores, [0, 1])[0] as number);
        }, 0) / tails.length;
      cleanByShowdown += Number(share >= 0.9);
    }
    assert.equal(cleanByShowdown, clean, board);
    const outs = computeOuts({ board: community, heroCards: hands[0], opponent: exactRange(hands[1]) });
    const shortcut = ruleOfThumbFor(outs, draws);
    assert.ok(shortcut, board);
    assert.equal(outs.cardsConsidered, unseen, board);
    assert.equal(outs.cleanCount, cleanByShowdown, board);
    near(shortcut.estimate, (clean * draws) / 50, board);
    near(shortcut.errorPoints, 2 * clean * draws - 100 * hitChance(clean, unseen, draws), board);
    reach += 1;
  }
  assert.equal(reach, 2);
});

test('P08 / 14: the shortcut is measured against the cards a known hand leaves unseen (property-tested (240 cases, seeds 14001..14240))', () => {
  const reach = { flop: 0, turn: 0, refused: 0 };
  for (let seed = 14001; seed <= 14240; seed += 1) {
    const deck = shuffledDeck(seed);
    const draws = seed % 4 === 0 ? 2 : 1;
    const board = deck.slice(0, 5 - draws);
    const heroCards = pair(deck, 5);
    const villain = pair(deck, 7);
    const unseen = 52 - board.length - 4;
    const outs = computeOuts({ board, heroCards, opponent: exactRange(villain) });
    const context = `seed ${seed}, ${draws === 2 ? 'flop' : 'turn'}`;
    assert.equal(outs.cardsConsidered, unseen, context);
    const shortcut = ruleOfThumbFor(outs, draws);
    if (shortcut === null) {
      reach.refused += 1;
      continue;
    }
    if (draws === 1) {
      const wins = stub([...board, ...heroCards, ...villain]).filter(
        (river) => shares(showdownScores([...board, river], [heroCards, villain]), [0, 1])[0] === 1,
      ).length;
      assert.equal(outs.cleanCount, wins, `${context}, clean outs`);
    }
    const clean = outs.cleanCount;
    near(shortcut.estimate, (2 * draws * clean) / 100, context);
    near(shortcut.errorPoints, 2 * draws * clean - 100 * hitChance(clean, unseen, draws), context);
    reach[draws === 2 ? 'flop' : 'turn'] += 1;
  }
  assert.ok(reach.flop >= 15 && reach.turn >= 60 && reach.refused >= 1, JSON.stringify(reach));
});

test('P08 / 15: fold and showdown branches are each counted once (proved (exhaustive over pot 0..12 × call 0..4 × raise 1..8, equity and fold rate in eighths))', () => {
  let mixed = 0;
  let total = 0;
  let thresholds = 0;
  for (let pot = 0; pot <= 12; pot += 1) {
    for (let toCall = 0; toCall <= 4; toCall += 1) {
      for (let raiseBy = 1; raiseBy <= 8; raiseBy += 1) {
        const risk = toCall + raiseBy;
        for (let e = 0; e <= 8; e += 1) {
          const equityWhenCalled = e / 8;
          for (let f = 0; f <= 8; f += 1) {
            const foldProbability = f / 8;
            const context = `pot ${pot}, call ${toCall}, raise by ${raiseBy}, equity ${e}/8, folds ${f}/8`;
            const raise = evOfRaise({ pot, toCall, raiseBy, foldProbability, equityWhenCalled });
            assert.equal(raise.risk, risk, context);
            near(raise.ev, aggressionValue(pot, risk, raiseBy, foldProbability, equityWhenCalled), context);
            if (toCall === 0) {
              const bet = evOfBet({ pot, betSize: raiseBy, foldProbability, equityWhenCalled });
              near(
                bet.ev,
                aggressionValue(pot, raiseBy, raiseBy, foldProbability, equityWhenCalled),
                context,
              );
            }
            mixed += Number(f > 0 && f < 8 && e > 0 && e < 8 && toCall > 0);
            total += 1;
          }
          if (toCall > 0) continue;
          // Solve f·pot + (1 − f)·showdown = 0 for f; a showdown that does not lose needs no fold.
          const showdown = callValue(pot + raiseBy, raiseBy, equityWhenCalled);
          const threshold = requiredFoldEquity({ pot, betSize: raiseBy, equityWhenCalled });
          const expected = showdown >= 0 ? 0 : -showdown / (pot - showdown);
          near(threshold.foldEquityNeeded, expected, `pot ${pot}, bet ${raiseBy}, equity ${e}/8`);
          thresholds += Number(pot === 0 && showdown < 0);
        }
      }
    }
  }
  assert.equal(total, 13 * 5 * 8 * 81);
  assert.ok(mixed >= 10_000, `mixed branches reached ${mixed}`);
  assert.ok(thresholds >= 20, `a fold that wins nothing reached ${thresholds}`);
});

test('P08 / 15: break-even fold rates never extrapolate outside the attainable branches (proved (exhaustive over integer called and folded payoffs -8..8))', () => {
  let endpoints = 0;
  let impossible = 0;
  let checked = 0;
  for (let called = -8; called <= 8; called += 1) {
    for (let folded = -8; folded <= 8; folded += 1) {
      const actual = breakEvenFoldRate(folded, called);
      const context = `called ${called}, folded ${folded}`;
      // A mixture stays between its endpoints, and where they straddle zero it cancels at the called
      // endpoint's share of their distance.
      if (Math.min(called, folded) >= 0) assert.equal(actual.kind, 'always', context);
      else if (Math.max(called, folded) < 0) {
        assert.equal(actual.kind, 'never', context);
        impossible += 1;
      } else {
        assert.ok(actual.kind === 'at-least' || actual.kind === 'at-most', context);
        assert.equal(actual.kind, folded > called ? 'at-least' : 'at-most', context);
        near(actual.rate, Math.abs(called) / (Math.abs(called) + Math.abs(folded)), context);
        endpoints += Number(actual.rate === 1 || actual.rate === 0);
      }
      checked += 1;
    }
  }
  assert.equal(checked, 289);
  assert.equal(impossible, 64);
  assert.equal(endpoints, 16);
});

// A figure printed to one decimal of a point, with room for the float under a half.
const ROUNDED = 0.05 + 1e-9;

const COACH_BOARD = parseCards('Ks 9d 5c 2h 2s');
const COACH_HERO = parseCards('Kc Qh');
const ACES = exactRange(parseCards('As Ah'));
const QUEENS = exactRange(parseCards('Qc Qd'));
const CHOP = exactRange(parseCards('Kh Qd'));

function riverReport(spot: Partial<CoachInput>) {
  return buildCoachReport({
    board: COACH_BOARD,
    heroCards: COACH_HERO,
    street: 'river',
    opponents: [{ label: 'villain', range: ACES }],
    opponentStacks: [{ behind: 950, committedThisStreet: 50 }],
    pot: 150,
    contestablePot: 150,
    toCall: 50,
    heroCommittedThisStreet: 0,
    heroStack: 1_000,
    bigBlind: 10,
    ...spot,
  });
}

function heroShareAgainst(range: ParsedRange): number {
  const [opponent] = range.combos;
  assert.ok(opponent && range.combos.length === 1);
  return shares(showdownScores(COACH_BOARD, [COACH_HERO, opponent]), [0, 1])[0] as number;
}

function facingBet(pot: number, toCall: number, range: ParsedRange) {
  return riverReport({
    pot,
    contestablePot: pot,
    toCall,
    opponents: [{ label: 'villain', range }],
    opponentStacks: [{ behind: 950, committedThisStreet: toCall }],
    assumedFoldEquity: 0,
  });
}

function* facingBetGrid(): Generator<{ pot: number; toCall: number }> {
  for (let toCall = 10; toCall <= 100; toCall += 10) {
    for (let pot = toCall; pot <= toCall + 300; pot += 10) yield { pot, toCall };
  }
}

test('P08 / 14: the Coach says a call clears its price exactly when equity reaches it (proved (exhaustive over call 10..100 by 10 × pot c..c+300 by 10 × win, chop and loss))', () => {
  const reach = { clear: 0, short: 0, onThePrice: 0, spots: 0 };
  for (const { pot, toCall } of facingBetGrid()) {
    for (const range of [ACES, CHOP, QUEENS]) {
      const equity = heroShareAgainst(range);
      const report = facingBet(pot, toCall, range);
      const context = `pot ${pot}, call ${toCall}, ${range.notation}`;
      const call = report.candidates.find(({ action }) => action === 'call');
      assert.ok(call, context);
      near(call.ev, callValue(pot, toCall, equity), context);
      const root = toCall / (pot + toCall);
      near(report.potOdds.breakEvenEquity, root, context);
      // The gap is the difference of the two printed figures, so it can never disagree with them.
      const shown = (fraction: number) => Number((100 * fraction).toFixed(1));
      const printedGap = Math.abs(shown(equity) - shown(root)).toFixed(1);
      const gap = report.potOdds.explanation.match(
        /Your ([\d.]+)% (?:(clears it by|is) ([\d.]+) points|is right at break-even)/,
      );
      assert.ok(gap, `${context}: ${report.potOdds.explanation}`);
      near(Number(gap[1]), 100 * equity, `${context}, equity`, ROUNDED);
      if (printedGap === '0.0') {
        assert.equal(gap[2], undefined, `${context}: a 0.0 gap is said as break-even`);
      } else {
        assert.equal(gap[2], equity > root ? 'clears it by' : 'is', context);
        assert.equal(gap[3], printedGap, `${context}, gap`);
      }
      reach[equity >= root ? 'clear' : 'short'] += 1;
      reach.onThePrice += Number(equity === root);
      reach.spots += 1;
    }
  }
  assert.equal(reach.spots, 10 * 31 * 3);
  assert.ok(reach.clear >= 600 && reach.short >= 300 && reach.onThePrice >= 10, JSON.stringify(reach));
});

const DEFENCE_SENTENCE = /keep playing at least ([\d.]+)% of their range/;

test('P08 / 14: a raise demands defence of pot / (pot + call + raise), not of the pot after hero calls (proved (exhaustive over call 10..100 by 10 × pot c..c+300 by 10 × every offered raise))', () => {
  const reach = { raises: 0, discriminating: 0 };
  for (const { pot, toCall } of facingBetGrid()) {
    const report = facingBet(pot, toCall, ACES);
    for (const raise of report.candidates.filter(({ action }) => action === 'raise')) {
      const context = `pot ${pot}, call ${toCall}, raise to ${raise.to}, risk ${raise.cost}`;
      const published = raise.derivation.match(DEFENCE_SENTENCE);
      assert.ok(published, `${context}: ${raise.derivation}`);
      // A pure bluff risks call + raise to win the pot as it stands, so it breaks even when it works
      // risk / (pot + risk) of the time, and defending the rest takes that away.
      const bluffRoot = raise.cost / (pot + raise.cost);
      near(Number(published[1]), 100 * (1 - bluffRoot), context, ROUNDED);
      const asIfBet = (pot + toCall) / (pot + raise.cost);
      reach.discriminating += Number(Math.abs(asIfBet - (1 - bluffRoot)) > 0.001);
      reach.raises += 1;
    }
  }
  assert.ok(reach.raises >= 1_000 && reach.discriminating >= 1_000, JSON.stringify(reach));

  const shove = facingBet(150, 50, ACES).candidates.find(
    ({ action, to }) => action === 'raise' && to === 1000,
  );
  assert.ok(shove, 'pot 150, call 50, raise by 950');
  assert.equal(shove.cost, 1_000);
  const shoveDefence = Number(shove.derivation.match(DEFENCE_SENTENCE)?.[1]);
  near(shoveDefence, 13.0, 'the 950 shove defends 13.0%, not 17.4%', ROUNDED);
});

test('P08 / 15: a known hand and a whole continuing range carry zero fold credit (examples (every offered bet for 3 fixed river ranges))', () => {
  const tied = parseRange('AK', [...COACH_BOARD, ...COACH_HERO]);
  const mixed = parseRange('JJ, QQ, 99, 55', [...COACH_BOARD, ...COACH_HERO]);
  const reach = { known: 0, tied: 0, partial: 0 };
  for (const [kind, range] of [
    ['known', ACES],
    ['tied', tied],
    ['partial', mixed],
  ] as const) {
    const report = riverReport({
      pot: 60,
      contestablePot: 60,
      toCall: 0,
      opponentStacks: [{ behind: 950, committedThisStreet: 0 }],
      opponents: [{ label: 'villain', range }],
    });
    const ordered = strengthOrder(range.combos, COACH_BOARD);
    for (const bet of report.candidates.filter(({ action }) => action === 'bet')) {
      const callers = strengthPrefix(ordered, 60, bet.cost);
      const fold = (range.combos.length - callers.length) / range.combos.length;
      const equity =
        callers.reduce(
          (sum, opponent) =>
            sum + (shares(showdownScores(COACH_BOARD, [COACH_HERO, opponent]), [0, 1])[0] as number),
          0,
        ) / callers.length;
      const context = `${kind}, bet ${bet.cost}, ${callers.length}/${range.combos.length} callers`;
      near(bet.foldEquityAssumed as number, fold, context);
      near(bet.continuingShare as number, callers.length / range.combos.length, context);
      near(bet.potShareIfCalled as number, equity, context);
      near(bet.ev, aggressionValue(60, bet.cost, bet.cost, fold, equity), context);
      if (kind !== 'partial' || fold > 0) reach[kind] += 1;
    }
  }
  assert.ok(reach.known >= 3 && reach.tied >= 3 && reach.partial >= 1, JSON.stringify(reach));
});

test('P08 / 15: a bet folds out exactly the hands below its continuing cut (property-tested (120 cases, seeds 15001..15120))', () => {
  const reach = { bets: 0, known: 0, folds: 0, wholeRange: 0 };
  for (let seed = 15001; seed <= 15120; seed += 1) {
    const deck = shuffledDeck(seed);
    const next = seeded(seed);
    const board = deck.slice(0, 5);
    const heroCards = pair(deck, 5);
    const count = 1 + (next() % 8);
    const combos = Array.from({ length: count }, (_, i) => pair(deck, 7 + 2 * i));
    const pot = 20 + (next() % 181);
    const report = buildCoachReport({
      board,
      heroCards,
      street: 'river',
      opponents: [{ label: 'villain', range: rangeOf(combos) }],
      opponentStacks: [{ behind: 950, committedThisStreet: 0 }],
      pot,
      contestablePot: pot,
      toCall: 0,
      heroCommittedThisStreet: 0,
      heroStack: 1_000,
      bigBlind: 10,
    });
    const ordered = strengthOrder(combos, board);
    for (const bet of report.candidates.filter(({ action }) => action === 'bet')) {
      const callers = strengthPrefix(ordered, pot, bet.cost);
      const fold = (count - callers.length) / count;
      const equity =
        callers.reduce(
          (sum, opponent) =>
            sum + (shares(showdownScores(board, [heroCards, opponent]), [0, 1])[0] as number),
          0,
        ) / callers.length;
      const context = `seed ${seed}, pot ${pot}, bet ${bet.cost}, ${callers.length}/${count} callers`;
      near(bet.foldEquityAssumed ?? 0, fold, context);
      near(bet.potShareIfCalled as number, equity, context);
      near(bet.ev, aggressionValue(pot, bet.cost, bet.cost, fold, equity), context);
      reach.bets += 1;
      reach.known += Number(count === 1);
      reach.folds += Number(fold > 0);
      reach.wholeRange += Number(count > 1 && fold === 0);
    }
  }
  const floors = { bets: 400, known: 30, folds: 200, wholeRange: 20 };
  for (const [key, floor] of Object.entries(floors)) {
    assert.ok(reach[key as keyof typeof floors] >= floor, `${key} reached ${JSON.stringify(reach)}`);
  }
});

test('P08 / 15: a call earns the contestable chips, not what folding hands back anyway (proved (exhaustive over posted 2..8 × short 1..posted-1 × dead 0..4 × win, chop and loss))', () => {
  let reached = 0;
  for (let posted = 2; posted <= 8; posted += 1) {
    for (let short = 1; short < posted; short += 1) {
      for (let dead = 0; dead <= 4; dead += 1) {
        for (const range of [ACES, CHOP, QUEENS]) {
          const equity = heroShareAgainst(range);
          // Hero has `posted` in and calls `posted` more; the all-in matched `short`. Whatever hero has in
          // beyond `short` comes back either way, so only the `short`-matched pot and the dead chips move.
          const awarded = 2 * short + dead;
          const foldReturned = posted - short;
          const callReturned = 2 * posted - short;
          const report = riverReport({
            pot: posted + short + dead,
            contestablePot: posted + short + dead,
            toCall: posted,
            heroCommittedThisStreet: posted,
            opponents: [{ label: 'short blind', range }],
            opponentStacks: [{ behind: 0, committedThisStreet: short, winnable: awarded }],
          });
          const call = report.candidates.find(({ action }) => action === 'call');
          const fold = report.candidates.find(({ action }) => action === 'fold');
          const context = `posted ${posted}, short ${short}, dead ${dead}, ${range.notation}`;
          assert.ok(call && fold, context);
          assert.equal(fold.ev, 0, context);
          near(call.ev, equity * awarded + callReturned - posted - foldReturned, context);
          assert.ok(
            report.candidates.every(({ foldEquityAssumed }) => foldEquityAssumed === undefined),
            context,
          );
          reached += 1;
        }
      }
    }
  }
  assert.equal(reached, 28 * 5 * 3);
});

test('P08 / 15: a folding live seat leaves the all-in match and its pot at showdown (proved (exhaustive over prior pot 200..1000 by 100 × fold rate in eighths))', () => {
  const live = parseRange('JJ, QQ, 99, 55', [...COACH_BOARD, ...COACH_HERO]);
  const [allIn] = ACES.combos;
  assert.ok(allIn);
  const liveShares = live.combos.map((hand) => {
    const scores = showdownScores(COACH_BOARD, [COACH_HERO, allIn, hand]);
    assert.equal(shares(scores, [0, 1])[0], 0, 'the all-in always wins the main pot from hero');
    return shares(scores, [0, 2])[0] as number;
  });
  const sideShare = liveShares.reduce((sum, share) => sum + share, 0) / liveShares.length;
  assert.equal(liveShares.length, 15);
  near(sideShare, 3 / 5, 'live opponent side share');
  const reach = { spots: 0, bothLose: 0, mixed: 0 };
  const call = 100;
  for (let prior = 200; prior <= 1_000; prior += 100) {
    for (let eighths = 0; eighths <= 8; eighths += 1) {
      const foldRate = eighths / 8;
      const pot = prior + 2 * call;
      const main = pot + call;
      const increment = main / 2;
      const risk = call + increment;
      const report = riverReport({
        pot,
        contestablePot: pot,
        toCall: call,
        heroStack: 900,
        opponents: [
          { label: 'all-in', range: ACES },
          { label: 'live', range: live },
        ],
        opponentStacks: [
          { behind: 0, committedThisStreet: call, winnable: pot },
          { behind: 800, committedThisStreet: call },
        ],
        assumedFoldEquity: foldRate,
      });
      const context = `pot ${pot}, fold rate ${foldRate}, raise to ${risk}`;
      const raise = report.candidates.find(({ action, to }) => action === 'raise' && to === risk);
      assert.ok(raise, context);
      const folded = -call;
      const called = sideShare * (2 * increment) - risk;
      near(raise.ev, foldRate * folded + (1 - foldRate) * called, context);
      assert.ok(
        ungrouped(raise.derivation).includes(
          `you still play for the ${main} main pot at 0%, less your ${call}: worth -${call}`,
        ),
        `${context}: ${raise.derivation}`,
      );
      const note = report.teachingNotes.find((line) => line.startsWith(`The ½-pot raise to ${risk}`));
      assert.ok(note, context);
      assert.equal(/cannot break even however often they fold/.test(note), called < 0, `${context}: ${note}`);
      reach.bothLose += Number(called < 0);
      reach.mixed += Number(called >= 0);
      reach.spots += 1;
    }
  }
  assert.equal(reach.spots, 9 * 9);
  assert.ok(reach.bothLose >= 18 && reach.mixed >= 18, JSON.stringify(reach));
});

test('24: the numeric ratio and the reported SPR use the same band (proved (exhaustive over stack 0..1600 chips into a 100-chip pot))', () => {
  const bands = [
    ['very-low', 0, 99],
    ['low', 100, 299],
    ['medium', 300, 599],
    ['high', 600, 1300],
    ['very-high', 1301, 1600],
  ] as const;
  let reached = 0;
  for (const [band, first, last] of bands) {
    for (let stack = first; stack <= last; stack += 1) {
      const context = `stack ${stack}, pot 100`;
      const result = stackToPotRatio(stack, 100);
      near(result.spr, stack / 100, context);
      assert.equal(sprBandFor(stack / 100), band, context);
      assert.equal(result.band, band, context);
      assert.ok(result.explanation.includes(`"${band}" band`), context);
      reached += 1;
    }
  }
  assert.equal(reached, 1601);
});
