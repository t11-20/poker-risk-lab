/**
 * The Coach prices the pot the stack can win (P06) and grades only the size that was offered (P09,
 * invariant 23). The bundled scenarios are enumerated completely; elsewhere river spots with every hand
 * known are generated, so each row can be paid out chip by chip by `coach-grade-oracle.ts`, and flop
 * spots against a short list of hands, whose run-outs that file enumerates.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionCandidate, CoachReport } from '@prl/contracts';
import { contestablePotFor, evaluate, parseCards } from '@prl/poker-engine';
import {
  buildCoachReport,
  type CoachAction,
  type CoachInput,
  deriveContestablePot,
  deriveLegalActions,
} from '../../src/coach.ts';
import { judgeConsistency, suggestedCandidate } from '../../src/consistency.ts';
import { exactRange, type ParsedRange, parseRange } from '../../src/ranges.ts';
import {
  bundledScenarios,
  DRAW_BOARD,
  type DrawSpot,
  drawShares,
  drawSharesCalled,
  drawSpot,
  expectedVerdict,
  heroShareAgainstAll,
  intBetween,
  type Ledger,
  ledgerOf,
  ledgerOfSpot,
  levelOf,
  offerFor,
  pick,
  potOf,
  type RangedSpot,
  RIVER_BOARD,
  type RiverSpot,
  type Row,
  rangedSpot,
  riverSpot,
  type ScenarioData,
  seatsBehindSpot,
  seatZeroCollects,
  seeded,
  shareAgainstRange,
  toCallOf,
  winnablePotOf,
} from './coach-grade-oracle.ts';

/** `SCENARIO_ANALYSIS_SAMPLES` and `_SEED` in `@prl/content`, which `routes/content.ts` serves. */
const SCENARIO_SAMPLES = 40_000;
const SCENARIO_SEED = 20_260_817;
/** The bundled set when this was written; fewer means the directory read went wrong, not a smaller domain. */
const SCENARIO_FLOOR = 36;

const SPOT_SEED = 6_406;
const FACING_CASES = 1_500;
const CHECKED_CASES = 400;
const BEHIND_CASES = 600;
const LEGAL_CASES = 400;
const RANGED_CASES = 3_000;
const DRAW_CASES = 160;

const ACTIONS: readonly CoachAction[] = ['fold', 'check', 'call', 'bet', 'raise'];
const RANK: Readonly<Record<string, number>> = { raise: 4, bet: 4, call: 3, check: 2, fold: 1 };
/** Below this a gate's two sides are equal up to float noise, and either answer is right. */
const NOISE = 1e-6;

function near(actual: number, expected: number, context: string): void {
  const tolerance = 1e-6 * Math.max(1, Math.abs(expected));
  assert.ok(Math.abs(actual - expected) <= tolerance, `${context}: expected ${expected}, got ${actual}`);
}

function rangeOf(scenario: ScenarioData, blockers: ReturnType<typeof parseCards>): ParsedRange {
  const spec = scenario.opponentRange;
  if (spec.kind === 'exact') return exactRange(parseCards(spec.cards));
  if (spec.kind === 'notation') return parseRange(spec.notation, blockers);
  throw new Error(
    `${scenario.id}: a ${spec.kind} range is not handled here; add it before trusting the sweep`,
  );
}

/** The request `coachTaskFor` in `apps/api/src/routes/content.ts` sends for a scenario. */
function scenarioInput(scenario: ScenarioData): CoachInput {
  const hero = scenario.seats.find((seat) => seat.isHero === true);
  if (hero?.holeCards === undefined) throw new Error(`${scenario.id} has no hero cards`);
  const street = scenario.committedThisStreet ?? {};
  const heroCards = parseCards(hero.holeCards);
  const board = parseCards(scenario.board);
  const range = rangeOf(scenario, [...heroCards, ...board]);
  const opponentStacks = scenario.seats
    .filter((seat) => seat.isHero !== true && seat.folded !== true)
    .map((seat) => ({ behind: seat.stack, committedThisStreet: street[String(seat.seat)] ?? 0 }));
  const spot = {
    toCall: scenario.toCall,
    heroCommittedThisStreet: street[String(hero.seat)] ?? 0,
    heroStack: hero.stack,
    opponentStacks,
  };
  const pot = scenario.potBeforeStreet + Object.values(street).reduce((sum, chips) => sum + chips, 0);
  const anyAllIn = opponentStacks.some((opponent) => opponent.behind === 0);
  return {
    ...spot,
    heroCards,
    board,
    street: scenario.street,
    opponents: (anyAllIn ? opponentStacks : [0]).map(() => ({ label: 'opponent', range })),
    pot,
    contestablePot: deriveContestablePot({ ...spot, pot }),
    bigBlind: scenario.bigBlind,
    legalActions: deriveLegalActions(spot),
    ...(scenario.wholeRangeContinues === true ? { wholeRangeContinues: true } : {}),
    ...(scenario.assumedFoldEquity === undefined ? {} : { assumedFoldEquity: scenario.assumedFoldEquity }),
    samples: SCENARIO_SAMPLES,
    seed: SCENARIO_SEED,
  };
}

/** What an all-in seat can win before hero acts: earlier streets, plus each seat's chips up to its own. */
function winnableFor(spot: RiverSpot, seat: number): number {
  const own = spot.opponents[seat]?.committed ?? 0;
  const street = [spot.hero.committed, ...spot.opponents.map((opponent) => opponent.committed)];
  return spot.prior + street.reduce((sum, chips) => sum + Math.min(chips, own), 0);
}

/** The pot the engine says hero can win, which is what a seat-state caller hands the Coach. */
function enginePotOf(spot: RiverSpot): number {
  const seats = [spot.hero, ...spot.opponents].map((seat, index) => ({
    seat: index,
    committedThisStreet: seat.committed,
    status: seat.behind === 0 && index > 0 ? ('allIn' as const) : ('active' as const),
  }));
  const callAmount = Math.min(toCallOf(spot), spot.hero.behind);
  return contestablePotFor({ seats, heroSeat: 0, callAmount, potTotal: potOf(spot) }).contestable;
}

/** Paid out chip by chip: what hero holding the best hand collects after calling, less the call. */
function potFromActions(spot: RiverSpot): number {
  const call = Math.min(toCallOf(spot), spot.hero.behind);
  const stakes = [
    { street: spot.hero.committed + call, strength: Number.POSITIVE_INFINITY, folded: false },
    ...spot.opponents.map((seat) => ({ street: seat.committed, strength: 0, folded: false })),
  ];
  return seatZeroCollects(stakes, spot.prior) - call;
}

function spotInput(spot: RiverSpot, options: { legal?: readonly CoachAction[]; winnable?: boolean } = {}) {
  const input: CoachInput = {
    heroCards: parseCards(spot.hero.holding.cards),
    board: parseCards(spot.board),
    street: 'river',
    opponents: spot.opponents.map((seat, index) => ({
      label: `seat ${index + 1}`,
      range: exactRange(parseCards(seat.holding.cards)),
    })),
    pot: potOf(spot),
    contestablePot: enginePotOf(spot),
    toCall: toCallOf(spot),
    heroCommittedThisStreet: spot.hero.committed,
    heroStack: spot.hero.behind,
    opponentStacks: spot.opponents.map((seat, index) => ({
      behind: seat.behind,
      committedThisStreet: seat.committed,
      ...(options.winnable === true && seat.behind === 0 ? { winnable: winnableFor(spot, index) } : {}),
    })),
    bigBlind: spot.bigBlind,
    assumedFoldEquity: spot.foldRate,
    ...(options.legal === undefined ? {} : { legalActions: options.legal }),
  };
  return input;
}

interface Priced {
  readonly label: string;
  readonly report: CoachReport;
  readonly ledger: Ledger;
  readonly setAside: readonly string[];
  /** Always-called value of a bet or raise row, worked out without the Coach. */
  readonly calledValue: (row: Row) => number | null;
  /**
   * Where that value is the row called by only the hands that continue, the reading against those same
   * hands less the row. Null where the value is against every hand, so the plain gap is like for like.
   */
  readonly sameHandsGap?: (reading: Row, row: Row) => number | null;
  /** Equity is enumerated, so confidence is read from the margin alone. */
  readonly exact: boolean;
  /** Part of a complete enumeration, so no case may be skipped. */
  readonly enumerated: boolean;
}

const SCENARIOS = bundledScenarios();
const SCENARIO_REPORTS: readonly (Priced & { readonly scenario: ScenarioData })[] = SCENARIOS.map(
  (scenario) => {
    const report = buildCoachReport(scenarioInput(scenario));
    const ledger = ledgerOf(scenario);
    const equity = report.equity.heroEquity;
    // Called by one opponent: hero adds the call and the matched raise, the caller adds the raise.
    const calledValue = (row: Row) => {
      const raise = row.cost - ledger.toCall;
      const final = ledger.winnablePot + ledger.toCall + 2 * raise;
      const byAll = equity * final - row.cost;
      const byCallers = (row.potShareIfCalled ?? equity) * final - row.cost;
      return Math.min(byAll, byCallers);
    };
    return {
      label: scenario.id,
      scenario,
      report,
      ledger,
      setAside: scenario.actionsSetAside ?? [],
      calledValue,
      sameHandsGap: (reading: Row, row: Row) => sameHandsGapOf(ledger, equity, reading, row),
      exact: report.equity.method === 'exact-enumeration',
      enumerated: true,
    };
  },
);

/** A river row paid out chip by chip against hero folding; null where "called" is not one caller. */
function rowValue(spot: RiverSpot, row: Row, foldRate: number): number | null {
  const level = levelOf(spot);
  const stakes = (heroStreet: number, caller: { index: number; street: number; folded: boolean } | null) => [
    { street: heroStreet, strength: spot.hero.holding.strength, folded: false },
    ...spot.opponents.map((seat, index) => ({
      street: caller?.index === index ? caller.street : seat.committed,
      strength: seat.holding.strength,
      folded: caller?.index === index && caller.folded,
    })),
  ];
  const collect = (heroStreet: number, caller: Parameters<typeof stakes>[1]) =>
    seatZeroCollects(stakes(heroStreet, caller), spot.prior);
  if (row.action === 'fold') return 0;
  if (row.action === 'check') return collect(spot.hero.committed, null);
  if (row.action === 'call') return collect(spot.hero.committed + row.cost, null) - row.cost;
  const live = spot.opponents.flatMap((seat, index) => (seat.behind > 0 ? [index] : []));
  const [index] = live;
  if (live.length !== 1 || index === undefined || row.to === undefined) return null;
  const caller = spot.opponents[index];
  if (caller === undefined || caller.committed !== level) return null;
  const adds = row.to - spot.hero.committed;
  const called = collect(row.to, {
    index,
    street: Math.min(row.to, caller.committed + caller.behind),
    folded: false,
  });
  const folded = collect(row.to, { index, street: caller.committed, folded: true });
  return foldRate * (folded - adds) + (1 - foldRate) * (called - adds);
}

interface SpotCase extends Priced {
  readonly spot: RiverSpot;
}

function spotCase(spot: RiverSpot, label: string, report: CoachReport): SpotCase {
  return {
    label,
    spot,
    report,
    ledger: ledgerOfSpot(spot),
    setAside: [],
    calledValue: (row) => rowValue(spot, row, 0),
    exact: true,
    enumerated: false,
  };
}

function generate(count: number, seedOffset: number, make: (random: () => number) => RiverSpot) {
  const cases: SpotCase[] = [];
  for (let n = 0; n < count; n += 1) {
    const seed = SPOT_SEED + seedOffset + n;
    const spot = make(seeded(seed));
    const report = buildCoachReport(spotInput(spot, { winnable: seed % 2 === 0 }));
    cases.push(spotCase(spot, `seed ${seed}`, report));
  }
  return cases;
}

const FACING = generate(FACING_CASES, 0, (random) => riverSpot(random, 'facing'));
const CHECKED = generate(CHECKED_CASES, 100_000, (random) => riverSpot(random, 'checked-to'));
const SPOTS: readonly SpotCase[] = [...FACING, ...CHECKED];
const SPOT_LABEL = `seeds ${SPOT_SEED}..${SPOT_SEED + FACING_CASES - 1} and ${SPOT_SEED + 100_000}..${
  SPOT_SEED + 100_000 + CHECKED_CASES - 1
}`;

/** Heads-up, one pot: a check or call against the share the callers leave, less the row they call. */
function sameHandsGapOf(ledger: Ledger, equity: number, reading: Row, row: Row): number | null {
  const share = row.potShareIfCalled;
  if (share === undefined) return null;
  const final = ledger.winnablePot + ledger.toCall + 2 * (row.cost - ledger.toCall);
  const byCallers = share * final - row.cost;
  if (byCallers > equity * final - row.cost) return null;
  const readingThere =
    reading.action === 'fold'
      ? 0
      : reading.action === 'check'
        ? share * ledger.winnablePot
        : share * (ledger.winnablePot + reading.cost) - reading.cost;
  return readingThere - byCallers;
}

function rangedCase(spot: RangedSpot, label: string): Priced {
  const ledger: Ledger = {
    heroCommitted: 0,
    heroStack: spot.heroStack,
    toCall: spot.level,
    bigBlind: spot.bigBlind,
    winnablePot: spot.prior + spot.level,
    opponents: [{ committed: spot.level, behind: spot.villainBehind }],
  };
  const range: ParsedRange = {
    notation: 'pocket pairs',
    classes: [],
    combos: spot.range.map(
      (villain) => exactRange(parseCards(villain.cards)).combos[0] as ParsedRange['combos'][number],
    ),
    fractionOfAllHands: spot.range.length / 1326,
  };
  const report = buildCoachReport({
    heroCards: parseCards(spot.hero.cards),
    board: parseCards(RIVER_BOARD),
    street: 'river',
    opponents: [{ label: 'villain', range }],
    pot: ledger.winnablePot,
    contestablePot: ledger.winnablePot,
    toCall: spot.level,
    heroCommittedThisStreet: 0,
    heroStack: spot.heroStack,
    opponentStacks: [{ behind: spot.villainBehind, committedThisStreet: spot.level }],
    bigBlind: spot.bigBlind,
  });
  const whole = shareAgainstRange(spot);
  // Called by the whole range, or by the hands the row says continue: the row has to beat the bar on both.
  const calledValue = (row: Row) => {
    const final = ledger.winnablePot + spot.level + 2 * (row.cost - spot.level);
    return Math.min(whole * final - row.cost, (row.potShareIfCalled ?? whole) * final - row.cost);
  };
  const sameHandsGap = (reading: Row, row: Row) => sameHandsGapOf(ledger, whole, reading, row);
  return { label, report, ledger, setAside: [], calledValue, sameHandsGap, exact: true, enumerated: false };
}

const RANGED: readonly Priced[] = Array.from({ length: RANGED_CASES }, (_, n) => {
  const seed = SPOT_SEED + 400_000 + n;
  return rangedCase(rangedSpot(seeded(seed)), `ranged seed ${seed}`);
});
const RANGED_LABEL = `seeds ${SPOT_SEED + 400_000}..${SPOT_SEED + 400_000 + RANGED_CASES - 1}`;

const ALL_PRICED: readonly Priced[] = [...SCENARIO_REPORTS, ...SPOTS, ...RANGED];
const GENERATED_LABEL = `${SPOTS.length + RANGED.length} spots, ${SPOT_LABEL} and ${RANGED_LABEL}`;

function aggressive(row: Row): boolean {
  return row.action === 'bet' || row.action === 'raise';
}

function sameRow(actual: ActionCandidate | null, expected: Row | null): boolean {
  if (actual === null || expected === null) return actual === expected;
  return actual.action === expected.action && actual.to === expected.to && actual.ev === expected.ev;
}

test(`the scenario sweep reads the whole bundled set (at least ${SCENARIO_FLOOR})`, () => {
  assert.ok(SCENARIOS.length >= SCENARIO_FLOOR, `read ${SCENARIOS.length} scenarios`);
});

test(`P09: every size the bar offers is a row the Coach priced, and nothing else is — proved (exhaustive over the bundled scenarios × offered sizes); property-tested (${GENERATED_LABEL})`, (t) => {
  let sizes = 0;
  let answerableOffers = 0;
  for (const priced of ALL_PRICED) {
    const offer = offerFor(priced.ledger);
    const described = {
      toCall: priced.ledger.toCall,
      heroCommittedThisStreet: priced.ledger.heroCommitted,
      heroStack: priced.ledger.heroStack,
      opponentStacks: priced.ledger.opponents.map((seat) => ({
        behind: seat.behind,
        committedThisStreet: seat.committed,
      })),
    };
    assert.deepEqual(
      deriveLegalActions(described),
      offer.kinds,
      `${priced.label}: the actions the rules allow`,
    );
    const rows = priced.report.candidates;
    const kinds = [...new Set(rows.map((row) => row.action))].sort();
    const expected = offer.answerable ? offer.kinds : offer.kinds.filter((kind) => kind !== offer.aggression);
    assert.deepEqual(kinds, [...expected].sort(), `${priced.label}: action kinds`);
    const pricedSizes = rows.filter(aggressive).map((row) => row.to ?? -1);
    assert.deepEqual(pricedSizes, offer.answerable ? offer.sizes : [], `${priced.label}: sizes`);
    assert.equal(
      rows.find((row) => row.action === 'call')?.to ?? null,
      offer.callTo,
      `${priced.label}: call total`,
    );
    if (offer.answerable && offer.aggression !== null) {
      answerableOffers += 1;
      sizes += offer.sizes.length;
    }
  }
  t.diagnostic(`offers with a bet or raise: ${answerableOffers}; sizes compared: ${sizes}`);
  assert.ok(answerableOffers >= 1_000, `only ${answerableOffers} offers included a bet or raise`);
});

test(`P09 / inv 23: the grader reads only the submitted size, every whole chip from 1 to all in — proved (exhaustive over the bundled scenarios × actions × sizes 1..maxTo, and unsized); property-tested (${GENERATED_LABEL}, priced sizes and their neighbours)`, (t) => {
  let offGrid = 0;
  let onGrid = 0;
  for (const { scenario, report, setAside } of SCENARIO_REPORTS) {
    const hero = scenario.seats.find((seat) => seat.isHero === true);
    const maxTo = ledgerOf(scenario).heroCommitted + (hero?.stack ?? 0);
    for (const action of ACTIONS) {
      for (let to = 0; to <= maxTo; to += 1) {
        const size = to === 0 ? undefined : to;
        const verdict = judgeConsistency({
          report,
          action,
          bigBlind: scenario.bigBlind,
          setAside,
          ...(size === undefined ? {} : { to: size }),
        });
        const want = expectedVerdict(report.candidates, action, size, scenario.bigBlind, setAside);
        const where = `${scenario.id} ${action} to ${size ?? '(unsized)'}`;
        if (verdict.pricing !== want.pricing || !sameRow(verdict.chosen, want.chosen)) {
          assert.fail(`${where}: graded ${verdict.pricing} on ${JSON.stringify(verdict.chosen)}`);
        }
        if (verdict.consistent !== want.consistent || verdict.shortfallUnits !== want.shortfall) {
          assert.fail(`${where}: consistent ${verdict.consistent} short ${verdict.shortfallUnits}`);
        }
        if (size !== undefined && want.pricing === 'sizing-not-priced') offGrid += 1;
        if (size !== undefined && want.pricing === 'priced') onGrid += 1;
      }
    }
  }
  let freeCheckFolds = 0;
  for (const { report, ledger, label } of ALL_PRICED.filter((priced) => !priced.enumerated)) {
    const sizes = report.candidates.flatMap((row) =>
      row.to === undefined ? [] : [row.to - 1, row.to, row.to + 1],
    );
    for (const action of ACTIONS) {
      for (const size of [undefined, ...sizes]) {
        const verdict = judgeConsistency({
          report,
          action,
          bigBlind: ledger.bigBlind,
          ...(size === undefined ? {} : { to: size }),
        });
        const want = expectedVerdict(report.candidates, action, size, ledger.bigBlind, []);
        const where = `${label} ${action} to ${size ?? '(unsized)'}`;
        assert.equal(verdict.pricing, want.pricing, where);
        assert.ok(
          sameRow(verdict.chosen, want.chosen),
          `${where}: judged on ${JSON.stringify(verdict.chosen)}`,
        );
        assert.equal(verdict.consistent, want.consistent, `${where}: consistent`);
        assert.equal(verdict.shortfallUnits, want.shortfall, `${where}: shortfall`);
      }
    }
    const check = report.candidates.find((row) => row.action === 'check');
    if (check !== undefined && check.ev <= Math.max(1, ledger.bigBlind)) freeCheckFolds += 1;
  }
  t.diagnostic(
    `sized submissions on a priced row: ${onGrid}; off the grid: ${offGrid}; folds beside a cheap free check: ${freeCheckFolds}`,
  );
  assert.ok(onGrid >= 150 && offGrid >= 100_000, `on ${onGrid}, off ${offGrid}`);
  assert.ok(
    freeCheckFolds >= 100,
    `only ${freeCheckFolds} spots where checking is free and worth under a big blind`,
  );
});

test('P09: an action set aside is never graded, supported, available or the benchmark — proved (exhaustive over the bundled scenarios × all 32 set-aside subsets × priced sizes, their neighbours and unsized)', (t) => {
  let removedSupport = 0;
  let removedBenchmark = 0;
  for (const { scenario, report } of SCENARIO_REPORTS) {
    const sizes = report.candidates.flatMap((row) =>
      row.to === undefined ? [] : [row.to - 1, row.to, row.to + 1],
    );
    for (let mask = 0; mask < 32; mask += 1) {
      const setAside = ACTIONS.filter((_, bit) => (mask & (1 << bit)) !== 0);
      const plain = expectedVerdict(report.candidates, 'fold', undefined, scenario.bigBlind, []);
      if (setAside.some((action) => plain.supported.includes(action))) removedSupport += 1;
      if (plain.measuredBest !== null && setAside.includes(plain.measuredBest.action as CoachAction)) {
        removedBenchmark += 1;
      }
      for (const action of ACTIONS) {
        for (const size of [undefined, ...sizes]) {
          const verdict = judgeConsistency({
            report,
            action,
            bigBlind: scenario.bigBlind,
            setAside,
            ...(size === undefined ? {} : { to: size }),
          });
          const want = expectedVerdict(report.candidates, action, size, scenario.bigBlind, setAside);
          const where = `${scenario.id} aside [${setAside.join(',')}] ${action} to ${size ?? '(unsized)'}`;
          assert.equal(verdict.pricing, want.pricing, where);
          assert.ok(
            sameRow(verdict.chosen, want.chosen),
            `${where}: judged on ${JSON.stringify(verdict.chosen)}`,
          );
          assert.equal(verdict.consistent, want.consistent, where);
          assert.equal(verdict.shortfallUnits, want.shortfall, where);
          assert.deepEqual(verdict.supportedActions, want.supported, `${where}: supported`);
          assert.deepEqual(verdict.availableActions, want.available, `${where}: available`);
          assert.equal(verdict.measuredBestEv, want.measuredBestEv, `${where}: benchmark`);
          assert.ok(sameRow(verdict.measuredBest, want.measuredBest), `${where}: benchmark row`);
          if (setAside.includes(action))
            assert.equal(verdict.chosen, null, `${where}: graded a set-aside action`);
        }
      }
    }
  }
  t.diagnostic(
    `subsets removing a supported action: ${removedSupport}; removing the benchmark: ${removedBenchmark}`,
  );
  assert.ok(removedSupport >= 300 && removedBenchmark >= 100, `${removedSupport}, ${removedBenchmark}`);
});

/** The suggestion's row: highest EV inside the size range, the smaller size on a tie, whatever the order. */
function expectedSuggestedRow(report: Pick<CoachReport, 'candidates' | 'suggestion'>): Row | null {
  const { action, sizeRange } = report.suggestion;
  const inRange = report.candidates.filter(
    (row) =>
      row.action === action &&
      sizeRange !== undefined &&
      row.to !== undefined &&
      row.to >= sizeRange.min &&
      row.to <= sizeRange.max,
  );
  if (inRange.length === 0) {
    const ofAction = report.candidates.filter((row) => row.action === action);
    return ofAction.length === 1 ? (ofAction[0] ?? null) : null;
  }
  const top = Math.max(...inRange.map((row) => row.ev));
  return inRange.filter((row) => row.ev === top).sort((a, b) => (a.to ?? 0) - (b.to ?? 0))[0] ?? null;
}

function orderings<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let shift = 0; shift < items.length; shift += 1) {
    const rotated = [...items.slice(shift), ...items.slice(0, shift)];
    out.push(rotated, [...rotated].reverse());
  }
  return out;
}

test(`P09: an EV tie names the smaller size in any row order — proved (exhaustive over the bundled scenarios × every rotation and reversal); property-tested (${GENERATED_LABEL}; 4000 synthetic tables, seed ${SPOT_SEED})`, (t) => {
  let ties = 0;
  const check = (report: Pick<CoachReport, 'candidates' | 'suggestion'>, label: string) => {
    const want = expectedSuggestedRow(report);
    for (const candidates of orderings(report.candidates)) {
      const got = suggestedCandidate({ candidates, suggestion: report.suggestion });
      if (want === null) {
        assert.ok(sameRow(got, suggestedCandidate(report)), `${label}: the row depends on the order`);
      } else {
        assert.ok(
          sameRow(got, want),
          `${label}: picked ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`,
        );
      }
    }
    const range = report.suggestion.sizeRange;
    const tied = report.candidates.filter(
      (row) => row.action === want?.action && row.ev === want.ev && row.to !== want.to && range !== undefined,
    );
    if (tied.some((row) => (row.to ?? 0) >= (range?.min ?? 0) && (row.to ?? 0) <= (range?.max ?? 0)))
      ties += 1;
  };
  for (const priced of ALL_PRICED) check(priced.report, priced.label);
  const random = seeded(SPOT_SEED);
  for (let n = 0; n < 4_000; n += 1) {
    const action = pick(random, ['bet', 'raise'] as const);
    const candidates: ActionCandidate[] = [{ action: 'fold', cost: 0, ev: 0, derivation: '' }];
    for (let size = 1; size <= intBetween(random, 2, 6); size += 1) {
      const to = size * 10 + intBetween(random, 0, 5);
      candidates.push({ action, to, cost: to, ev: pick(random, [-1, 0, 2, 2, 3]), derivation: '' });
    }
    const sizes = candidates.flatMap((row) => (row.to === undefined ? [] : [row.to]));
    const min = pick(random, sizes);
    const max = Math.max(min, pick(random, sizes));
    const suggestion = {
      action,
      sizeRange: { min, max },
      confidence: 'low' as const,
      reason: '',
      whatWouldChangeIt: [],
    };
    check({ candidates, suggestion }, `synthetic ${n}`);
  }
  t.diagnostic(`tables with an EV tie inside the size range: ${ties}`);
  assert.ok(ties >= 500, `only ${ties} ties reached`);
});

interface Gates {
  readonly eligible: readonly Row[];
  readonly reading: Row;
  readonly measuredBest: number;
  /** True when a gate sat within float noise of its threshold, so either answer is right. */
  readonly ambiguous: boolean;
  /** True when several seats could call, which the one-caller oracle does not price. */
  readonly outside: boolean;
  readonly foldRateHid: boolean;
  readonly abovePotHid: boolean;
  /** The top row is past the pot, whichever gate hid it. */
  readonly topAbovePot: boolean;
}

/**
 * Which rows may be the reading. A bet or raise priced with a fold rate must still beat the best line
 * that needs none when it is always called; one whose called part is past the pot (twice the pot for
 * an all-in) is set aside. The reading is the highest-EV row left, a tie going to the line that keeps
 * the hand in with the most chips.
 */
function gatesOf(priced: Priced): Gates {
  const rows = priced.report.candidates;
  const { toCall, winnablePot } = priced.ledger;
  const measured = rows.filter(
    (row) => !((row.foldEquityAssumed ?? 0) > 0) && row.continuingShare === undefined,
  );
  const measuredBest = Math.max(0, ...measured.map((row) => row.ev));
  let ambiguous = false;
  const outside = rows.some((row) => aggressive(row) && priced.calledValue(row) === null);
  const foldRateGated = (row: Row) => {
    if (!aggressive(row) || !((row.foldEquityAssumed ?? 0) > 0)) return false;
    const called = priced.calledValue(row) ?? Number.NaN;
    // Exactly equal is not ahead; only a gap smaller than float noise could go either way.
    const gap = Math.abs(called - measuredBest);
    if (gap > 0 && gap < NOISE) ambiguous = true;
    return called < measuredBest;
  };
  const abovePot = (row: Row) =>
    aggressive(row) && row.cost - toCall > (row.allIn === true ? 2 : 1) * (winnablePot + toCall);
  const eligible = rows.filter((row) => !foldRateGated(row) && !abovePot(row));
  const order = (a: Row, b: Row) => b.ev - a.ev || (RANK[b.action] ?? 0) - (RANK[a.action] ?? 0);
  const top = [...rows].sort(order)[0];
  const reading = [...eligible].sort(order)[0] ?? top;
  if (reading === undefined || top === undefined) throw new Error(`${priced.label}: no rows`);
  if (priced.enumerated && (ambiguous || outside))
    throw new Error(`${priced.label}: a proof cannot skip a case`);
  return {
    eligible,
    reading,
    measuredBest,
    ambiguous,
    outside,
    foldRateHid: foldRateGated(top),
    abovePotHid: abovePot(top) && !foldRateGated(top),
    topAbovePot: abovePot(top),
  };
}

test(`P09: the reading is never a line ahead only on the assumed fold rate or past the pot — proved (exhaustive over the bundled scenarios, given the Coach's own heroEquity and potShareIfCalled); property-tested (${GENERATED_LABEL})`, (t) => {
  let foldRate = 0;
  let pastPot = 0;
  let ambiguous = 0;
  let outside = 0;
  let checked = 0;
  for (const priced of ALL_PRICED) {
    const gates = gatesOf(priced);
    if (gates.outside) {
      outside += 1;
      continue;
    }
    if (gates.ambiguous) {
      ambiguous += 1;
      continue;
    }
    checked += 1;
    if (gates.foldRateHid) foldRate += 1;
    if (gates.abovePotHid) pastPot += 1;
    const { suggestion } = priced.report;
    assert.equal(suggestion.action, gates.reading.action, `${priced.label}: the reading`);
    const row = suggestedCandidate(priced.report);
    if (
      row !== null &&
      aggressive(row) &&
      (row.foldEquityAssumed ?? 0) > 0 &&
      gates.eligible.includes(gates.reading)
    ) {
      const called = priced.calledValue(row);
      assert.ok(called !== null && called >= gates.measuredBest - NOISE, `${priced.label}: rests on folds`);
    }
  }
  t.diagnostic(
    `checked ${checked}; top row hidden by the fold rate: ${foldRate}; by the pot: ${pastPot}; ` +
      `skipped at a threshold: ${ambiguous}; skipped with several callers: ${outside}`,
  );
  assert.ok(foldRate >= 100 && pastPot >= 30, `fold rate ${foldRate}, past pot ${pastPot}`);
  assert.ok(ambiguous <= 60, `${ambiguous} cases sat on a threshold`);
});

function drawCase(spot: DrawSpot, shares: readonly number[], label: string): Priced {
  const ledger: Ledger = {
    heroCommitted: 0,
    heroStack: spot.heroStack,
    toCall: spot.level,
    bigBlind: spot.bigBlind,
    winnablePot: spot.prior + spot.level,
    opponents: [{ committed: spot.level, behind: spot.villainBehind }],
  };
  const range: ParsedRange = {
    notation: 'pairs and flush draws',
    classes: [],
    combos: spot.range.map((hand) => exactRange(parseCards(hand)).combos[0] as ParsedRange['combos'][number]),
    fractionOfAllHands: spot.range.length / 1326,
  };
  const report = buildCoachReport({
    heroCards: parseCards(spot.hero),
    board: parseCards(DRAW_BOARD),
    street: 'flop',
    opponents: [{ label: 'villain', range }],
    pot: ledger.winnablePot,
    contestablePot: ledger.winnablePot,
    toCall: spot.level,
    heroCommittedThisStreet: 0,
    heroStack: spot.heroStack,
    opponentStacks: [{ behind: spot.villainBehind, committedThisStreet: spot.level }],
    bigBlind: spot.bigBlind,
  });
  const calledValue = (row: Row) => {
    const final = ledger.winnablePot + spot.level + 2 * (row.cost - spot.level);
    const { whole, callers } = drawSharesCalled(spot, shares, ledger.winnablePot, row.cost);
    return Math.min(whole, callers) * final - row.cost;
  };
  return { label, report, ledger, setAside: [], calledValue, exact: true, enumerated: false };
}

test(`P09: a size ahead of the hands that call it but behind the whole range is still set aside — property-tested (${DRAW_CASES} flop spots, seeds ${SPOT_SEED + 500_000}..${SPOT_SEED + 500_000 + DRAW_CASES - 1})`, (t) => {
  let checked = 0;
  let onlyByCallers = 0;
  for (let n = 0; n < DRAW_CASES; n += 1) {
    const seed = SPOT_SEED + 500_000 + n;
    const spot = drawSpot(seeded(seed));
    const shares = drawShares(spot);
    const priced = drawCase(spot, shares, `draw seed ${seed}`);
    const pot = priced.ledger.winnablePot;
    // The oracle's calling set is only worth trusting if it is the set the Coach priced against.
    for (const row of priced.report.candidates.filter(aggressive)) {
      const { callers } = drawSharesCalled(spot, shares, pot, row.cost);
      near(row.potShareIfCalled ?? Number.NaN, callers, `${priced.label}: ${row.to} called by`);
    }
    const gates = gatesOf(priced);
    if (gates.ambiguous) continue;
    checked += 1;
    assert.equal(priced.report.suggestion.action, gates.reading.action, `${priced.label}: the reading`);
    const top = [...priced.report.candidates].sort((a, b) => b.ev - a.ev)[0];
    // Past the pot the other gate sets the row aside too, so only a spot under it can tell the mutant apart.
    if (top === undefined || !gates.foldRateHid || gates.topAbovePot) continue;
    const final = pot + spot.level + 2 * (top.cost - spot.level);
    if (drawSharesCalled(spot, shares, pot, top.cost).callers * final - top.cost >= gates.measuredBest) {
      onlyByCallers += 1;
    }
  }
  t.diagnostic(
    `checked ${checked}; top row ahead called by the callers, behind called by all: ${onlyByCallers}`,
  );
  assert.ok(checked >= DRAW_CASES - 5 && onlyByCallers >= 8, `checked ${checked}, ${onlyByCallers}`);
});

test(`P09: the size range is the unbroken run of eligible sizes within a big blind, one per cost — proved (exhaustive over the bundled scenarios); property-tested (${GENERATED_LABEL})`, (t) => {
  let multiSize = 0;
  let sharedCost = 0;
  let brokenRun = 0;
  let checked = 0;
  for (const priced of ALL_PRICED) {
    const gates = gatesOf(priced);
    if (gates.ambiguous || gates.outside) continue;
    const { reading, eligible } = gates;
    const range = priced.report.suggestion.sizeRange;
    const where = `${priced.label}: range ${JSON.stringify(range)}`;
    checked += 1;
    if (reading.to === undefined) {
      assert.equal(range, undefined, where);
      continue;
    }
    // A size whose cost a smaller size already has puts no more chips at risk; only the smallest counts.
    const ofAction = priced.report.candidates
      .filter((row) => row.action === reading.action && row.to !== undefined)
      .sort((a, b) => (a.to ?? 0) - (b.to ?? 0));
    const distinct = ofAction.filter(
      (row, index) => ofAction.findIndex((other) => other.cost === row.cost) === index,
    );
    const fits = (row: Row | undefined) =>
      row !== undefined && eligible.includes(row) && row.ev >= reading.ev - priced.ledger.bigBlind;
    assert.ok(range !== undefined, where);
    const inside = distinct.filter((row) => (row.to ?? 0) >= range.min && (row.to ?? 0) <= range.max);
    const anchor = distinct.find((row) => row.cost === reading.cost);
    assert.ok(anchor !== undefined && inside.includes(anchor), `${where}: does not hold the reading`);
    assert.equal(inside[0]?.to, range.min, `${where}: the minimum is not a priced size`);
    assert.equal(inside.at(-1)?.to, range.max, `${where}: the maximum is not the smallest size of its cost`);
    for (const row of inside) assert.ok(fits(row), `${where}: holds ${row.to}, which is not eligible`);
    const below = distinct[distinct.findIndex((row) => row === inside[0]) - 1];
    const above = distinct[distinct.findIndex((row) => row === inside.at(-1)) + 1];
    assert.ok(!fits(below) && !fits(above), `${where}: stops short of an eligible neighbour`);
    if (inside.length > 1) multiSize += 1;
    if (
      ofAction.some((row) => row.to !== undefined && row.to > range.max && row.cost === inside.at(-1)?.cost)
    ) {
      sharedCost += 1;
    }
    const gap = distinct.some(
      (row, index) =>
        !fits(row) && fits(distinct[index - 1]) && distinct.slice(index + 1).some((next) => fits(next)),
    );
    if (gap) brokenRun += 1;
  }
  t.diagnostic(
    `checked ${checked}; ranges of several sizes: ${multiSize}; ending on a shared cost: ${sharedCost}; ` +
      `runs with a gap: ${brokenRun}`,
  );
  assert.ok(
    multiSize >= 375 && sharedCost >= 50 && brokenRun >= 10,
    `${multiSize}, ${sharedCost}, ${brokenRun}`,
  );
});

test(`P09: confidence is the gap to the next action, not the next row — proved (exhaustive over the bundled scenarios whose equity is enumerated); property-tested (${GENERATED_LABEL})`, (t) => {
  let nextRowMisleads = 0;
  let checked = 0;
  let likeForLike = 0;
  for (const priced of ALL_PRICED) {
    if (!priced.exact) continue;
    const gates = gatesOf(priced);
    if (gates.ambiguous || gates.outside) continue;
    const { reading, eligible } = gates;
    const rivalValue = (row: Row) =>
      eligible.includes(row) || !aggressive(row) ? row.ev : (priced.calledValue(row) ?? Number.NaN);
    const rows = priced.report.candidates.filter((row) => row.action !== reading.action);
    if (rows.length === 0) continue;
    const bucket = (gap: number) => {
      const inBigBlinds = gap / priced.ledger.bigBlind;
      return inBigBlinds < 0.25 ? 'low' : inBigBlinds < 1 ? 'moderate' : 'reasonable';
    };
    // The closest other line, each gap taken like for like: against the same hands where a row is priced so.
    const gapTo = (row: Row) => {
      const same =
        eligible.includes(row) || !aggressive(row) ? null : (priced.sameHandsGap?.(reading, row) ?? null);
      return { gap: same ?? reading.ev - rivalValue(row), same: same !== null };
    };
    const closest = rows.map(gapTo).reduce((top, next) => (next.gap < top.gap ? next : top));
    if (closest.same) likeForLike += 1;
    const want = bucket(closest.gap);
    assert.equal(priced.report.suggestion.confidence, want, `${priced.label}: confidence`);
    checked += 1;
    const nextRow = [...priced.report.candidates]
      .filter((row) => row !== reading)
      .sort((a, b) => b.ev - a.ev)[0];
    if (nextRow?.action === reading.action && bucket(reading.ev - nextRow.ev) !== want) nextRowMisleads += 1;
  }
  t.diagnostic(
    `confidences checked: ${checked}; where the next row would have said otherwise: ${nextRowMisleads}; ` +
      `measured against the same calling hands: ${likeForLike}`,
  );
  assert.ok(checked >= 1_000 && nextRowMisleads >= 420 && likeForLike >= 1, `${checked}, ${nextRowMisleads}`);
});

test(`P06: every row is worth what the chips it can win pay out, against hero folding — property-tested (${SPOTS.length} spots, ${SPOT_LABEL})`, (t) => {
  const reach = { outOfReach: 0, sidePot: 0, allInAggression: 0, capped: 0, layered: 0, rows: 0 };
  for (const { spot, report, label } of SPOTS) {
    const toCall = toCallOf(spot);
    const winnable = potFromActions(spot);
    assert.equal(winnablePotOf(spot), winnable, `${label}: the oracle's own pot`);
    assert.equal(report.potTotal, potOf(spot), `${label}: pot`);
    // Chips past hero's cap are a side pot only when two opponents can still put chips above it.
    const cap = spot.hero.committed + Math.min(toCall, spot.hero.behind);
    const contesting = spot.opponents.filter((seat) => seat.committed + seat.behind > cap).length;
    const named = potOf(spot) > winnable ? (contesting >= 2 ? 'side-pot' : 'uncalled') : undefined;
    assert.equal(report.outOfReach, named, `${label}: the chips hero cannot reach`);
    if (named === 'side-pot') reach.sidePot += 1;
    if (toCall > 0) assert.equal(report.potOdds.pot, winnable, `${label}: the priced pot`);
    if (spot.opponents.length === 1) {
      const described = {
        pot: potOf(spot),
        toCall,
        heroCommittedThisStreet: spot.hero.committed,
        heroStack: spot.hero.behind,
        opponentStacks: [],
      };
      assert.equal(deriveContestablePot(described), winnable, `${label}: heads-up, the derivation is exact`);
    }
    if (potOf(spot) > winnable) reach.outOfReach += 1;
    if (new Set(spot.opponents.map((seat) => seat.committed)).size > 1) reach.layered += 1;
    const level = levelOf(spot);
    const deepest = Math.max(level, ...spot.opponents.map((seat) => seat.committed + seat.behind));
    for (const row of report.candidates) {
      if (row.action === 'call') {
        assert.equal(
          row.cost,
          Math.min(toCall, spot.hero.behind),
          `${label}: the call costs what hero can put in`,
        );
      }
      if (aggressive(row) && row.to !== undefined) {
        assert.equal(
          row.cost,
          Math.min(row.to, deepest) - spot.hero.committed,
          `${label}: ${row.to} puts at risk`,
        );
        if (row.cost < row.to - spot.hero.committed) reach.capped += 1;
      }
      const value = rowValue(spot, row, spot.foldRate);
      if (value === null) continue;
      near(row.ev, value, `${label}: ${row.action} ${row.to ?? ''}`);
      reach.rows += 1;
      const allIn = spot.opponents.some((seat) => seat.behind === 0);
      if (aggressive(row) && allIn && spot.foldRate > 0 && spot.foldRate < 1) reach.allInAggression += 1;
    }
  }
  t.diagnostic(`reach ${JSON.stringify(reach)}`);
  assert.ok(reach.rows >= 5_000, `rows ${reach.rows}`);
  assert.ok(reach.outOfReach >= 200, `hero short with chips out of reach: ${reach.outOfReach}`);
  assert.ok(reach.sidePot >= 50, `chips out of reach that two opponents contest: ${reach.sidePot}`);
  assert.ok(
    reach.allInAggression >= 669,
    `bets against an all-in seat that cannot fold: ${reach.allInAggression}`,
  );
  assert.ok(reach.capped >= 300 && reach.layered >= 300, `capped ${reach.capped}, layered ${reach.layered}`);
});

test(`P06: a call is priced as the chips it puts in, into the pot it can win, all in for less or not — property-tested (${SPOTS.length} spots, ${SPOT_LABEL})`, (t) => {
  let priced = 0;
  let short = 0;
  const failures: string[] = [];
  for (const { spot, report, label } of SPOTS) {
    const owed = toCallOf(spot);
    if (owed === 0) continue;
    // A stack of 0 would make the truth 0 / 0, which no comparison below can fail.
    assert.ok(spot.hero.behind > 0, `${label}: a hero with nothing behind has no call to price`);
    priced += 1;
    if (owed > spot.hero.behind) short += 1;
    const call = owed > spot.hero.behind ? spot.hero.behind : owed;
    const need = call / (potFromActions(spot) + call);
    const { toCall, breakEvenEquity } = report.potOdds;
    if (toCall !== call || Math.abs(breakEvenEquity - need) > 1e-12) {
      failures.push(`${label}: toCall ${toCall} needs ${breakEvenEquity}, truth ${call} needs ${need}`);
    }
  }
  t.diagnostic(`priced calls: ${priced}; short: ${short}; mispriced: ${failures.length}`);
  assert.ok(short >= 200 && priced - short >= 200, `${short} short calls, ${priced - short} covered`);
  assert.deepEqual(failures.slice(0, 3), []);
});

test('P06 example: heads-up river, 1 behind facing a 2-chip bet into nothing else', () => {
  const report = buildCoachReport({
    heroCards: parseCards('Ac Ad'),
    board: parseCards(RIVER_BOARD),
    street: 'river',
    opponents: [{ label: 'villain', range: exactRange(parseCards('3c 3d')) }],
    pot: 2,
    contestablePot: 1,
    toCall: 2,
    heroCommittedThisStreet: 0,
    heroStack: 1,
    opponentStacks: [{ behind: 0, committedThisStreet: 2 }],
    bigBlind: 2,
  });
  // Calling 1 into the 1 hero can win: 1 / (1 + 1).
  assert.equal(report.potOdds.toCall, 1);
  assert.equal(report.potOdds.breakEvenEquity, 0.5);
});

const AT_MOST = /at most ([\d.]+) can change hands/g;

test(`P06: the stack panel never says fewer chips can change hands than the call it prices — property-tested (${SPOTS.length} spots, ${SPOT_LABEL})`, (t) => {
  let figures = 0;
  let everyoneAllIn = 0;
  for (const { spot, report, label } of SPOTS) {
    const call = report.candidates.find((row) => row.action === 'call');
    const text = report.stackContext.explanation;
    assert.ok(text.length > 0, `${label}: no stack explanation`);
    if (call !== undefined && spot.opponents.every((seat) => seat.behind === 0)) everyoneAllIn += 1;
    for (const match of text.matchAll(AT_MOST)) {
      const said = Number(match[1]);
      assert.ok(Number.isFinite(said), `${label}: unreadable figure in "${match[0]}"`);
      figures += 1;
      if (call !== undefined)
        assert.ok(said >= call.cost, `${label}: "${match[0]}" while pricing a call of ${call.cost}`);
    }
  }
  t.diagnostic(`figures read: ${figures}; calls with every opponent all in: ${everyoneAllIn}`);
  assert.ok(figures >= 500 && everyoneAllIn >= 100, `${figures}, ${everyoneAllIn}`);
});

const THEY_CALL =
  /There (?:is 1 player|are (\d+) players) after you yet to match the bet:.*? If they call too, the pot you play for is ([\d.]+) and a call needs ([\d.]+)%/;

test(`P06: a call with seats still to match names their chips, only when each can pay — property-tested (${BEHIND_CASES} spots, seeds ${SPOT_SEED + 200_000}..${SPOT_SEED + 200_000 + BEHIND_CASES - 1})`, (t) => {
  const reach = { named: 0, cannotPay: 0, openFold: 0, unanswerable: 0 };
  for (let n = 0; n < BEHIND_CASES; n += 1) {
    const seed = SPOT_SEED + 200_000 + n;
    const spot = seatsBehindSpot(seeded(seed));
    const report = buildCoachReport(spotInput(spot));
    const level = levelOf(spot);
    const call = Math.min(toCallOf(spot), spot.hero.behind);
    const owing = spot.opponents.filter((seat) => seat.committed < level && seat.behind > 0);
    const cannotPay = owing.some((seat) => seat.behind < level - seat.committed);
    const allIn = spot.opponents.some((seat) => seat.behind === 0);
    const named = !allIn && !cannotPay && owing.length > 0;
    const match = THEY_CALL.exec(report.potOdds.explanation);
    assert.equal(match !== null, named, `seed ${seed}: "${report.potOdds.explanation}"`);
    if (cannotPay && !allIn) reach.cannotPay += 1;
    if (match !== null) {
      reach.named += 1;
      const pot = potFromActions(spot) + call + owing.reduce((sum, seat) => sum + level - seat.committed, 0);
      assert.equal(Number(match[1] ?? 1), owing.length, `seed ${seed}: seats named`);
      near(Number(match[2]), pot, `seed ${seed}: pot if they call`);
      const need = (100 * call) / pot;
      assert.ok(
        Math.abs(Number(match[3]) - need) <= 0.05 + 1e-9,
        `seed ${seed}: needs ${match[3]}%, not ${need}`,
      );
      const open = heroShareAgainstAll(spot) * pot - call > 0;
      if (report.suggestion.action === 'fold' && open) {
        reach.openFold += 1;
        assert.equal(
          report.suggestion.confidence,
          'low',
          `seed ${seed}: a fold that calling behind would beat`,
        );
      }
    }
    const offer = offerFor(ledgerOfSpot(spot));
    if (offer.aggression !== null && !offer.answerable) {
      reach.unanswerable += 1;
      assert.ok(!report.candidates.some(aggressive), `seed ${seed}: priced a raise nobody can call`);
      const callRow = report.candidates.find((row) => row.action === 'call');
      assert.match(
        callRow?.derivation ?? '',
        /plays exactly as a call/,
        `seed ${seed}: the offered raise is unexplained`,
      );
    }
  }
  t.diagnostic(`reach ${JSON.stringify(reach)}`);
  assert.ok(
    reach.named >= 150 && reach.cannotPay >= 100,
    `named ${reach.named}, cannot pay ${reach.cannotPay}`,
  );
  assert.ok(
    reach.openFold >= 5 && reach.unanswerable >= 5,
    `open folds ${reach.openFold}, ${reach.unanswerable}`,
  );
});

test(`P09: no row is an action the engine did not offer — property-tested (${LEGAL_CASES} spots, seeds ${SPOT_SEED + 300_000}..${SPOT_SEED + 300_000 + LEGAL_CASES - 1})`, (t) => {
  let dropped = 0;
  for (let n = 0; n < LEGAL_CASES; n += 1) {
    const seed = SPOT_SEED + 300_000 + n;
    const random = seeded(seed);
    const spot = riverSpot(random, random() < 0.8 ? 'facing' : 'checked-to');
    const offer = offerFor(ledgerOfSpot(spot));
    const legal = offer.kinds.filter((_kind, index) => index < 2 || random() < 0.5) as CoachAction[];
    const kept = legal.filter((kind) => kind !== 'fold' || random() < 0.8);
    const report = buildCoachReport(spotInput(spot, { legal: kept.length > 0 ? kept : legal }));
    const allowed = kept.length > 0 ? kept : legal;
    for (const row of report.candidates) {
      assert.ok(
        allowed.includes(row.action),
        `seed ${seed}: priced ${row.action} outside [${allowed.join(',')}]`,
      );
    }
    if (offer.aggression !== null && offer.answerable && !allowed.includes(offer.aggression)) dropped += 1;
  }
  t.diagnostic(`spots where the engine withheld a bet or raise the stacks allow: ${dropped}`);
  assert.ok(dropped >= 50, `only ${dropped}`);
});

const close1 = (said: string, value: number) => Math.abs(Number(said) - value) < 0.051;

test(`P09: every margin and figure a reason states is like for like, and every "only because" is true — proved (exhaustive over the bundled scenarios); property-tested (${RANGED_LABEL})`, () => {
  const reach = { sameHands: 0, behindSameHands: 0, shows: 0, onlyBecause: 0 };
  for (const priced of [...SCENARIO_REPORTS, ...RANGED]) {
    if (priced.ledger.opponents.length !== 1) continue;
    const { report, ledger, label } = priced;
    const { reason } = report.suggestion;
    const reading = report.candidates.find((row) => row.action === report.suggestion.action);
    if (reading === undefined || aggressive(reading)) continue;
    const rowTo = (to: string) => report.candidates.find((row) => aggressive(row) && row.to === Number(to));
    const equity = report.equity.heroEquity;
    assert.doesNotMatch(
      reason,
      /Called only by the strongest [\d.]+%, it is/u,
      `${label}: a mixed-footing figure`,
    );
    for (const m of reason.matchAll(
      /is ahead (?:by ([\d.]+) units over|of) (?:raising to|betting) (\d+) \(both against the hands that call it\)(?: by only ([\d.]+) units)?/gu,
    )) {
      const row = rowTo(m[2] ?? '');
      assert.ok(row !== undefined, `${label}: ${m[0]}`);
      const gap = sameHandsGapOf(ledger, equity, reading, row);
      assert.ok(gap !== null && close1(m[1] ?? m[3] ?? '', gap), `${label}: "${m[0]}" against ${gap}`);
      reach.sameHands += 1;
    }
    for (const m of reason.matchAll(
      /Against the strongest [\d.]+%, the hands that call it, (?:raising to|betting) (\d+) is ahead by (under 0\.05|[\d.]+) units over/gu,
    )) {
      const row = rowTo(m[1] ?? '');
      const gap = row === undefined ? null : sameHandsGapOf(ledger, equity, reading, row);
      assert.ok(gap !== null && gap < 0, `${label}: "${m[0]}" but the gap is ${gap}`);
      if (m[2] === 'under 0.05') assert.ok(-gap < 0.05, label);
      else assert.ok(close1(m[2] ?? '', -gap), `${label}: "${m[0]}" against ${-gap}`);
      reach.behindSameHands += 1;
    }
    for (const m of reason.matchAll(
      /(?:Raising to|Betting) (\d+) shows more in the table, (-?[\d.]+) against (-?[\d.]+),/gu,
    )) {
      const row = rowTo(m[1] ?? '');
      assert.ok(row !== undefined && row.ev > reading.ev, `${label}: ${m[0]}`);
      assert.equal(m[2], row.ev.toFixed(1), `${label}: the table's own figure`);
      assert.equal(m[3], reading.ev.toFixed(1), `${label}: the reading's own figure`);
      reach.shows += 1;
    }
    for (const m of reason.matchAll(
      /(?:Raising to|Betting) (\d+) looks (?:better|closer in the table) only because it assumes/gu,
    )) {
      const row = rowTo(m[1] ?? '');
      assert.ok(row !== undefined, `${label}: ${m[0]}`);
      // Called by every hand, it has to fall behind too, or the folds are not the only reason.
      const final = ledger.winnablePot + ledger.toCall + 2 * (row.cost - ledger.toCall);
      assert.ok(equity * final - row.cost <= reading.ev + 1e-9, `${label}: "${m[0]}" is false`);
      reach.onlyBecause += 1;
    }
  }
  for (const [key, count] of Object.entries(reach)) assert.ok(count >= 1, `${key} reached ${count}`);
});

/** Hero's made hand against each combination on the board as it stands, worked apart from `outs.ts`. */
function standingOnBoard(input: CoachInput): { beaten: number; tied: number; combos: number } {
  const mine = evaluate([...input.heroCards, ...input.board]);
  const combos = input.opponents[0]?.range.combos ?? [];
  let beaten = 0;
  let tied = 0;
  for (const [a, b] of combos) {
    const theirs = evaluate([a, b, ...input.board]);
    if (mine > theirs) beaten += 1;
    else if (mine === theirs) tied += 1;
  }
  return { beaten, tied, combos: combos.length };
}

test('C1: "already ahead", "level", "tied" and "behind but the favourite" follow the hands on the board, not 50% — proved (exhaustive over the bundled scenarios with an outs count)', () => {
  const reach = { behindFavourite: 0, behindUnderdog: 0, ahead: 0, level: 0 };
  for (const scenario of SCENARIOS) {
    const input = scenarioInput(scenario);
    const report = buildCoachReport(input);
    if (report.outs === null) continue;
    const said = [
      report.outs.explanation,
      ...report.teachingNotes,
      ...report.uncertainty.limitations,
      ...report.suggestion.whatWouldChangeIt,
    ].join(' ');
    const { beaten, tied, combos } = standingOnBoard(input);
    const lost = combos - beaten - tied;
    const standing = beaten > lost ? 'ahead' : lost > beaten ? 'behind' : 'level';
    const where = `${scenario.id} (${beaten} beaten, ${tied} tied, ${lost} lost of ${combos})`;
    assert.equal(report.outs.standing, standing, where);
    assert.equal(
      /outs in total/u.test(report.outs.explanation),
      standing !== 'ahead',
      `${where}: an outs count`,
    );
    if (standing === 'ahead') {
      assert.match(said, /already ahead/u, where);
      assert.doesNotMatch(said, /behind now|level with their range|tied now/u, where);
      reach.ahead += 1;
      continue;
    }
    assert.doesNotMatch(said, /already ahead|not behind|already in front|keep you in front/u, where);
    const phrase =
      standing === 'behind' ? 'behind now' : tied === combos ? 'tied now' : 'level with their range now';
    if (standing === 'level') assert.ok(said.includes(`you are ${phrase}`), `${where}: says ${phrase}`);
    const favourite = report.equity.heroEquity > 0.5;
    assert.equal(said.includes(`ou are ${phrase}, but the favourite`), favourite, `${where}: the favourite`);
    if (standing === 'level') reach.level += 1;
    else reach[favourite ? 'behindFavourite' : 'behindUnderdog'] += 1;
  }
  assert.ok(
    reach.behindFavourite >= 2 && reach.behindUnderdog >= 10 && reach.ahead >= 5,
    JSON.stringify(reach),
  );
});

test('the fixed claims hold in every scenario report: combinations, sizes, limitations and articles — proved (exhaustive over the bundled scenarios)', () => {
  let checked = 0;
  for (const scenario of SCENARIOS) {
    const input = scenarioInput(scenario);
    const report = buildCoachReport(input);
    const where = scenario.id;
    const all = JSON.stringify(report);
    assert.doesNotMatch(all, /starting hands/u, `${where}: combinations, not hands`);
    assert.doesNotMatch(all, /whole range calls any size/u, `${where}: a flat fold rate is in the figure`);
    assert.doesNotMatch(all, /well under a big blind/u, where);
    assert.doesNotMatch(all, /\ba (?:8|11|18|8\d)(?:\.\d)?%/u, `${where}: "an" before a vowel sound`);
    const callAllIn = report.candidates.some((row) => row.action === 'call' && row.allIn === true);
    const later = report.uncertainty.limitations.some((line) => line.startsWith('Betting on later rounds'));
    const canFollow = scenario.street !== 'river' && !callAllIn && report.stackContext.effectiveStack > 0;
    assert.equal(later, canFollow, `${where}: later betting is not counted only where it can happen`);
    const exact = input.opponents.every((opponent) => opponent.range.combos.length === 1);
    const howTheyPlay = report.uncertainty.limitations.some((line) =>
      line.startsWith('How opponents really play'),
    );
    assert.equal(howTheyPlay, !exact, `${where}: no "every hand counts the same" against one known hand`);
    assert.ok(report.uncertainty.limitations.length > 0, `${where}: "Not counted:" is never empty`);
    if (scenario.street === 'river') assert.doesNotMatch(all, /keep improving/u, where);
    for (const m of all.matchAll(/The ½-pot (?:raise to|bet of) (\d+)/gu)) {
      const row = report.candidates.find((c) => c.to === Number(m[1]));
      assert.notEqual(row?.allIn, true, `${where}: a capped all-in named as half the pot`);
    }
    checked += 1;
  }
  assert.ok(checked >= 30, `a sweep of nothing is not a pass: ${checked}`);
});
