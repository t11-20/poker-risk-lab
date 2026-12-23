/**
 * Figures and causal claims in a Coach reason, recomputed from what the report prints and from the
 * table's rows. Each test is the control for a mutant that no other test killed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CoachReport } from '@prl/contracts';
import { parseCards } from '@prl/poker-engine';
import {
  buildCoachReport,
  type CoachInput,
  deriveContestablePot,
  deriveLegalActions,
} from '../../src/coach.ts';
import { CONSISTENCY_MARGIN_BIG_BLINDS } from '../../src/consistency.ts';
import { exactRange, parseRange } from '../../src/ranges.ts';
import { bundledScenarios, ungrouped } from './coach-grade-oracle.ts';
import { scenarioInput } from './scenario-input.ts';

interface Pinned {
  readonly hero: string;
  readonly board: string;
  readonly range: string;
  /** Single hands added to `range`, which the notation cannot name. */
  readonly and?: readonly string[];
  readonly pot: number;
  readonly toCall: number;
  readonly heroCommitted: number;
  readonly heroStack: number;
  readonly behind: number;
  readonly committed: number;
  readonly bigBlind: number;
}

function inputOf(spot: Pinned): CoachInput {
  const heroCards = parseCards(spot.hero);
  const board = parseCards(spot.board);
  const priced = {
    toCall: spot.toCall,
    heroCommittedThisStreet: spot.heroCommitted,
    heroStack: spot.heroStack,
    opponentStacks: [{ behind: spot.behind, committedThisStreet: spot.committed }],
  };
  const range = parseRange(spot.range, [...heroCards, ...board]);
  const added = (spot.and ?? []).flatMap((cards) => exactRange(parseCards(cards)).combos);
  return {
    ...priced,
    heroCards,
    board,
    street: board.length === 3 ? 'flop' : board.length === 4 ? 'turn' : 'river',
    opponents: [{ label: 'opponent', range: { ...range, combos: [...range.combos, ...added] } }],
    pot: spot.pot,
    contestablePot: deriveContestablePot({ pot: spot.pot, ...priced }),
    bigBlind: spot.bigBlind,
    legalActions: deriveLegalActions(priced),
  };
}

/** Seeded random spots (dump seeds 1112, 5130 and 13) where a mutant changed what the reason says. */
const SHOWS_NOT_ONLY: readonly Pinned[] = [
  {
    hero: '4d 9s',
    board: 'Ah 9d 8h 7h 2h',
    range: '55-99,A5s-A2s,KQo',
    pot: 24,
    toCall: 5,
    heroCommitted: 0,
    heroStack: 95,
    behind: 57,
    committed: 5,
    bigBlind: 2,
  },
  {
    hero: 'Ts Qh',
    board: 'Jd 4c Td 4d Kd',
    range: '22+,A2s+,K9s+,Q9s+,J9s+,T8s+,98s,87s,76s,ATo+,KTo+,QTo+,JTo',
    pot: 550,
    toCall: 110,
    heroCommitted: 20,
    heroStack: 6600,
    behind: 440,
    committed: 130,
    bigBlind: 20,
  },
];
const BEHIND_ON_CALLERS: Pinned = {
  hero: 'Kc Jc',
  board: '4d 6s 5h Kd',
  range: 'TT+,AQs+,AKo',
  pot: 65,
  toCall: 28,
  heroCommitted: 0,
  heroStack: 37,
  behind: 37,
  committed: 28,
  bigBlind: 2,
};

/** Sentences about a bet that no bundled scenario prints with four digits, each with a spot that does. */
const BETS: readonly { readonly says: string; readonly spot: Pinned }[] = [
  {
    says: 'Betting 6,000 looks better only if the weaker hands fold as assumed.',
    spot: {
      hero: '5h 4h',
      board: 'Kh 9h 2c',
      range: '33',
      and: ['Ah Qh', 'Ah Jh', 'Ah Th'],
      pot: 100,
      toCall: 0,
      heroCommitted: 0,
      heroStack: 300,
      behind: 300,
      committed: 0,
      bigBlind: 10,
    },
  },
  {
    says: 'The ½-pot bet of 1,000 risks 1,000 to win 2,000.',
    spot: {
      hero: 'Kc Qh',
      board: 'Ks 9d 5c 2h 2s',
      range: 'AA,99,55',
      pot: 100,
      toCall: 0,
      heroCommitted: 0,
      heroStack: 990,
      behind: 990,
      committed: 0,
      bigBlind: 10,
    },
  },
];

function bundledReports(): { readonly where: string; readonly report: CoachReport }[] {
  const reports = bundledScenarios().map((scenario) => ({
    where: scenario.id,
    report: buildCoachReport(scenarioInput(scenario)),
  }));
  assert.ok(reports.length >= 36, `a sweep of nothing is not a pass: ${reports.length} scenarios`);
  return reports;
}

test('the price summary states the gap between the two shares it prints, as printed (exhaustive over the bundled scenarios)', () => {
  let checked = 0;
  for (const { where, report } of bundledReports()) {
    const m =
      /average share of ([\d.]+)% of the pot after your call\. Yours is ([\d.]+)%, (right at break-even|[\d.]+ points (?:more|short))/u.exec(
        report.potOdds.summary ?? '',
      );
    if (m === null) continue;
    const gap = Math.abs(Number(m[2]) - Number(m[1])).toFixed(1);
    const said = m[3] ?? '';
    if (gap === '0.0') assert.equal(said, 'right at break-even', where);
    else assert.match(said, new RegExp(`^${gap.replace('.', '\\.')} points (?:more|short)$`, 'u'), where);
    checked += 1;
  }
  assert.ok(checked >= 20, `checked ${checked} summaries`);
});

/** The same spot with every chip amount multiplied, so its shares and its reading do not move. */
function atTimes(input: CoachInput, times: number): CoachInput {
  const spot = {
    toCall: input.toCall * times,
    heroCommittedThisStreet: (input.heroCommittedThisStreet ?? 0) * times,
    heroStack: input.heroStack * times,
    opponentStacks: (input.opponentStacks ?? []).map((seat) => ({
      behind: seat.behind * times,
      committedThisStreet: seat.committedThisStreet * times,
    })),
  };
  const pot = input.pot * times;
  return {
    ...input,
    ...spot,
    pot,
    contestablePot: deriveContestablePot({ ...spot, pot }),
    bigBlind: (input.bigBlind ?? 1) * times,
    legalActions: deriveLegalActions(spot),
  };
}

/** Every sentence in a report, by where it is. */
function sentencesOf(value: unknown, path: string): (readonly [string, string])[] {
  if (typeof value === 'string') return [[path, value]];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => sentencesOf(inner, `${path}.${key}`));
}

test('no chip figure of four digits is printed without its comma (exhaustive over the bundled scenarios and two bets at 1, 2 and 20 times their chips)', () => {
  const BARE = /(?<![\d.,])\d{4,}/u;
  const grouped = new Set<string>();
  const spots = [
    ...bundledScenarios().map((scenario) => ({ id: scenario.id, input: scenarioInput(scenario) })),
    ...BETS.map(({ says, spot }) => ({ id: says, input: inputOf(spot) })),
  ];
  for (const { id, input } of spots) {
    for (const times of [1, 2, 20]) {
      const report = buildCoachReport(atTimes(input, times));
      for (const [path, text] of sentencesOf(report, 'report')) {
        assert.doesNotMatch(text, BARE, `${id} x${times} ${path}: ${text}`);
        if (/\d,\d{3}/u.test(text)) grouped.add(path.replace(/\d+/gu, 'n'));
      }
    }
  }
  for (const { says, spot } of BETS) {
    const said = JSON.stringify(buildCoachReport(atTimes(inputOf(spot), 20)));
    assert.ok(said.includes(says), `no report says "${says}"`);
  }
  for (const path of [
    'suggestion.reason',
    'suggestion.plain',
    'teachingNotes.n',
    'candidates.n.derivation',
  ]) {
    assert.ok(grouped.has(`report.${path}`), `no grouped figure was seen in ${path}`);
  }
});

test('a gap is called close to a tie only under a quarter of a big blind, the Lab’s own margin', () => {
  const seen = { tie: 0, small: 0 };
  for (const scenario of bundledScenarios()) {
    const { id: where, bigBlind } = scenario;
    const report = buildCoachReport(scenarioInput(scenario));
    for (const line of report.suggestion.whatWouldChangeIt) {
      const m = /^The gap to .+? is (?:only )?([\d.]+) units\. (.+)$/u.exec(ungrouped(line));
      if (m === null) continue;
      const tie = Number(m[1]) < CONSISTENCY_MARGIN_BIG_BLINDS * bigBlind;
      seen[tie ? 'tie' : 'small'] += 1;
      assert.match(m[2] ?? '', tie ? /That is close to a tie/u : /so the lead is small/u, where);
    }
  }
  assert.ok(seen.tie > 0 && seen.small > 0, JSON.stringify(seen));
});

test('no gap to another line is printed below zero, where the reason already says it is ahead', () => {
  const reports = [
    ...bundledReports(),
    { where: 'Kc Jc on 4d 6s 5h Kd', report: buildCoachReport(inputOf(BEHIND_ON_CALLERS)) },
  ];
  let behindNow = 0;
  for (const { where, report } of reports) {
    for (const line of report.suggestion.whatWouldChangeIt) {
      const m = /^The gap to .+? is (?:only )?(-?[\d.]+) units/u.exec(ungrouped(line));
      if (m !== null) assert.ok(Number(m[1]) >= 0, `${where}: ${line}`);
    }
    if (
      /^Against the strongest \d+%, the hands that call it, .+ is ahead by/u.test(report.suggestion.reason)
    ) {
      behindNow += 1;
    }
  }
  assert.ok(
    behindNow >= 2,
    `${behindNow} reasons where another line is ahead against the hands that call it`,
  );
});

/** Which form of the fold-rate clause a reason uses, checked against the row called by every hand. */
function closerForm(input: CoachInput, report: CoachReport): 'only' | 'shows' | null {
  const reason = report.suggestion.reason;
  const named =
    /(Raising to|Betting) ([\d,]+) (looks closer in the table only because|shows [\d.]+ in the table, but)/u.exec(
      reason,
    );
  const opponent = input.opponentStacks[0];
  if (named === null || input.opponents.length !== 1 || opponent === undefined) return null;
  const gap = Number(/^\w+ is ahead by ([\d.]+) units over \w+\./u.exec(reason)?.[1]);
  const to = Number(named[2]?.replace(/,/gu, ''));
  const row = report.candidates.find((c) => (c.action === 'raise' || c.action === 'bet') && c.to === to);
  const best = report.candidates.find((c) => c.action === report.suggestion.action);
  assert.ok(row !== undefined && best !== undefined && Number.isFinite(gap), reason);
  // Heads-up and covered: every hand calls the whole raise, at hero's share against the whole range.
  const adds = to - opponent.committedThisStreet;
  if (adds > opponent.behind || report.potOdds.pot !== report.potTotal) return null;
  const byAll = report.equity.heroEquity * (report.potOdds.pot + row.cost + adds) - row.cost;
  // The stated gap is rounded to a tenth, so a figure that close either way says nothing.
  if (Math.abs(best.ev - byAll - gap) < 0.05) return null;
  const onlyBecause = best.ev - byAll >= gap;
  assert.equal(named[3]?.startsWith('looks closer'), onlyBecause, `${reason} (every hand calls: ${byAll})`);
  return onlyBecause ? 'only' : 'shows';
}

test('"looks closer only because" it assumes folds is said only where, called by every hand, it would not be', () => {
  const reach = { only: 0, shows: 0 };
  const inputs = [
    ...SHOWS_NOT_ONLY.map(inputOf),
    ...bundledScenarios().map((scenario) => scenarioInput(scenario)),
  ];
  for (const input of inputs) {
    const form = closerForm(input, buildCoachReport(input));
    if (form !== null) reach[form] += 1;
  }
  assert.ok(reach.only >= 2 && reach.shows >= 2, JSON.stringify(reach));
});

test('a row priced against the hands that call it only arises where equity is exact, so no interval moves it', () => {
  // Why the overtaker's like-for-like comparison has no reachable effect: it reads only a sampled interval.
  let narrowed = 0;
  for (const { where, report } of bundledReports()) {
    if (!report.candidates.some((row) => row.continuingShare !== undefined && row.continuingShare < 1))
      continue;
    assert.equal(report.equity.method, 'exact-enumeration', where);
    assert.equal(report.equity.confidenceHalfWidthPoints, null, where);
    narrowed += 1;
  }
  const widest = buildCoachReport(
    inputOf({ ...BEHIND_ON_CALLERS, board: '4d 6s 5h', range: 'random', heroStack: 2_000, behind: 2_000 }),
  );
  assert.equal(widest.equity.method, 'exact-enumeration', 'any two cards on a flop is still enumerated');
  assert.ok(narrowed >= 5, `${narrowed} bundled reports price a row against the hands that call it`);
});
