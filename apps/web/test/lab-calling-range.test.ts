/**
 * The Lab's readings once a bet or raise is priced against the hands that continue against its size.
 * Driven with the reports the API builds, at its sample count and seed. One stated fold rate for
 * every size is the pricing from before, so building each report both ways is the before-and-after pair.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { content, SCENARIO_ANALYSIS_SAMPLES, SCENARIO_ANALYSIS_SEED } from '@prl/content';
import { buildCoachReport, type CoachInput, judgeConsistency } from '@prl/poker-math';
import { coachInputFor } from './lab-coach-input.ts';

const SAMPLING = { samples: SCENARIO_ANALYSIS_SAMPLES, seed: SCENARIO_ANALYSIS_SEED };
const inputs = content().scenarios.map((scenario) => [scenario, coachInputFor(scenario, SAMPLING)] as const);
const inputOf = (id: string): CoachInput => {
  const found = inputs.find(([scenario]) => scenario.id === id);
  assert.ok(found !== undefined, `${id} is no longer in the bundle`);
  return found[1];
};
const isPassive = (action: string) => action === 'check' || action === 'call' || action === 'fold';

describe('the Lab reads a bet or raise against what continues', () => {
  it('two scenarios whose reasoning says call read call (REGRESSION)', () => {
    for (const id of ['rk-high-spr-same-top-pair', 'eq-second-pair-vs-wide-range']) {
      const { suggestion } = buildCoachReport(inputOf(id));
      assert.equal(suggestion.action, 'call', id);
      const margin = /by (-?[\d.]+) units over raising to /u.exec(suggestion.reason)?.[1];
      assert.ok(
        Number(margin) > 0,
        `${id}: the margin over the raise it set aside, in "${suggestion.reason}"`,
      );
    }
  });

  it('a raise that still qualifies keeps only the sizes ahead of what calls them', () => {
    assert.deepEqual(buildCoachReport(inputOf('rk-low-spr-commit-top-pair')).suggestion.sizeRange, {
      min: 350,
      max: 350,
    });
    // 50 and 78 are behind calling against the hands that continue. 105 is within a big blind of 185.
    assert.deepEqual(buildCoachReport(inputOf('rk-raise-size-sets-up-the-turn')).suggestion.sizeRange, {
      min: 105,
      max: 185,
    });
  });

  it('says what a size assumes of the hands that call it, in the report’s own figures', () => {
    const whole = (share: number | undefined) => `${((share ?? Number.NaN) * 100).toFixed(0)}%`;
    const raise = buildCoachReport(inputOf('rk-raise-size-sets-up-the-turn'));
    // The reading names the highest of the sizes it keeps, 105 to 185.
    const read = raise.candidates.find((row) => row.action === 'raise' && row.to === 185);
    assert.ok(read !== undefined && (read.continuingShare ?? 1) < 1, 'the premise: 185 is priced narrowed');
    assert.match(
      raise.suggestion.reason,
      new RegExp(
        `Called only by the strongest ${whole(read.continuingShare)} of the range, raising to 185 is still worth \\d+\\.\\d units more than calling\\.`,
      ),
    );
    assert.match(
      raise.suggestion.whatWouldChangeIt[0] ?? '',
      new RegExp(
        `^This assumes a raise to 185 is called by the strongest ${whole(read.continuingShare)} of the range on this board, and the rest fold\\. If every hand called, it would be worth -?\\d+\\.\\d units instead of ${read.ev.toFixed(1)}\\.$`,
      ),
    );
    // A reading every hand calls keeps the sentence it had.
    assert.ok(
      buildCoachReport(inputOf('rk-low-spr-commit-top-pair')).suggestion.whatWouldChangeIt.includes(
        'This assumes the line is called every time. An opponent who sometimes folds makes it better.',
      ),
    );
    for (const [id, set, reading] of [
      ['rk-counting-the-combos-that-beat-you', 560, 'call'],
      ['rk-a-right-call-that-usually-loses', 125, 'call'],
      ['eq-implied-odds-deep-stacks-turn', 240, 'fold'],
    ] as const) {
      const input = inputOf(id);
      const report = buildCoachReport(input);
      const row = report.candidates.find((c) => c.action === 'raise' && c.to === set);
      const read = report.candidates.find((c) => c.action === reading);
      assert.ok(row?.continuingShare !== undefined, `${id}: the premise: ${set} is priced narrowed`);
      assert.ok(read !== undefined, `${id}: the reading's row`);
      // Heads-up, one pot: the raise called by every hand, worked here without the Coach.
      const final = input.contestablePot + input.toCall + 2 * (row.cost - input.toCall);
      const byAll = report.equity.heroEquity * final - row.cost;
      const folds = `the weakest ${whole(1 - row.continuingShare)} of the range folds`;
      // "Only because" of the folds is true only where every hand calling would leave it behind too.
      const said =
        byAll < read.ev
          ? `Raising to ${set} looks better only because it assumes ${folds}. That is a guess.`
          : `Raising to ${set} shows more in the table, ${row.ev.toFixed(1)} against ${read.ev.toFixed(1)}. That figure assumes ${folds}.`;
      assert.match(report.suggestion.reason, new RegExp(`${said}$`), id);
      assert.doesNotMatch(report.suggestion.reason, /Called only by the strongest/u, id);
    }
  });

  it('never turns a check, call or fold reading into a bet or raise', () => {
    assert.equal(inputs.length, 36, 'the bundle is 36 scenarios');
    const changed: string[] = [];
    for (const [scenario, input] of inputs) {
      const { wholeRangeContinues: _flag, ...unstated } = input;
      const before = buildCoachReport({ assumedFoldEquity: 0.35, ...unstated }).suggestion;
      const after = buildCoachReport(input).suggestion;
      if (isPassive(before.action)) {
        assert.equal(after.action, before.action, `${scenario.id} read ${before.action} before`);
      }
      const sizes = (range: typeof after.sizeRange) => `${range?.min}-${range?.max}`;
      if (before.action !== after.action || sizes(before.sizeRange) !== sizes(after.sizeRange)) {
        changed.push(scenario.id);
      }
    }
    assert.deepEqual(changed, [
      'eq-second-pair-vs-wide-range',
      'rk-low-spr-commit-top-pair',
      'rk-high-spr-same-top-pair',
      'rk-raise-size-sets-up-the-turn',
      'rk-counting-the-combos-that-beat-you',
    ]);
  });

  it('a scenario that says the opponent does not fold gives no row credit for a fold (REGRESSION)', () => {
    const declared = inputs.filter(([scenario]) => scenario.wholeRangeContinues === true);
    assert.deepEqual(
      declared.map(([scenario]) => scenario.id),
      [
        'fl-big-blind-option-limped-pot',
        'fl-flush-draw-counting-outs',
        'fl-open-ended-straight-draw-outs',
        'fl-gutshot-facing-turn-bet',
        'fl-overcards-dirty-outs',
        'fl-combo-draw-already-ahead',
      ],
    );
    const wrong: string[] = [];
    for (const [scenario, input] of declared) {
      const report = buildCoachReport(input);
      const rates = report.candidates.flatMap((row) => row.foldEquityAssumed ?? []);
      assert.ok(rates.length > 0, `${scenario.id}: no bet or raise row; a sweep of nothing`);
      if (rates.some((rate) => rate > 0))
        wrong.push(`${scenario.id}: rates ${[...new Set(rates)].join(', ')}`);
      const said = [
        ...report.assumptions,
        report.suggestion.reason,
        ...report.suggestion.whatWouldChangeIt,
      ].filter((text) => /35%|\b0% of the time/u.test(text));
      wrong.push(...said.map((text) => `${scenario.id}: "${text}"`));
      if (
        !report.assumptions.includes('Bet and raise figures assume every bet is called, as this spot says.')
      ) {
        wrong.push(`${scenario.id}: does not say every bet is called`);
      }
    }
    assert.deepEqual(wrong, [], wrong.join('\n'));
  });

  it('a raise that only a fold paid for is not the line where the opponent never folds (REGRESSION)', () => {
    // The first figure is the row at the default 35%, a rate these scenarios rule out.
    const flips = [
      ['fl-big-blind-option-limped-pot', 1000, '-2.5', '-17.3'],
      ['fl-flush-draw-counting-outs', 130, '21.3', '-10.4'],
      ['fl-open-ended-straight-draw-outs', 68, '24.6', '-2.6'],
      ['fl-open-ended-straight-draw-outs', 83, '21.5', '-7.3'],
      ['fl-open-ended-straight-draw-outs', 115, '14.9', '-17.4'],
      ['fl-overcards-dirty-outs', 80, '0.9', '-49.8'],
      ['fl-overcards-dirty-outs', 85, '-1.5', '-53.4'],
    ];
    const found: unknown[] = [];
    for (const [scenario, input] of inputs) {
      if (scenario.wholeRangeContinues !== true) continue;
      const { wholeRangeContinues: _flag, ...silent } = input;
      const guessed = buildCoachReport({ ...silent, assumedFoldEquity: 0.35 });
      const report = buildCoachReport(input);
      const { action, sizeRange, confidence } = report.suggestion;
      assert.deepEqual(
        { action, sizeRange, confidence },
        {
          action: guessed.suggestion.action,
          sizeRange: guessed.suggestion.sizeRange,
          confidence: guessed.suggestion.confidence,
        },
        `${scenario.id}: the reading does not move`,
      );
      for (const [index, row] of report.candidates.entries()) {
        const before = guessed.candidates[index];
        assert.ok(before !== undefined && before.to === row.to, scenario.id);
        const verdict = (from: typeof report) =>
          judgeConsistency({
            report: from,
            action: row.action,
            ...(row.to === undefined ? {} : { to: row.to }),
            bigBlind: scenario.bigBlind,
            setAside: scenario.actionsSetAside ?? [],
          }).consistent;
        if (verdict(report) === verdict(guessed)) continue;
        assert.equal(verdict(report), false, `${scenario.id}: ${row.action} ${row.to} became consistent`);
        found.push([scenario.id, row.to, before.ev.toFixed(1), row.ev.toFixed(1)]);
      }
    }
    assert.deepEqual(found, flips);
  });
});
