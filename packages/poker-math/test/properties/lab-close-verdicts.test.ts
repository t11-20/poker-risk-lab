/**
 * What the Lab says about every action of every bundled scenario: which buttons pass, which rows pass
 * only as close, and which choice the chip count does not judge. Graded by the shipped rule on the
 * reports the API serves.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { buildCoachReport } from '../../src/coach.ts';
import { isDefensible, judgeConsistency } from '../../src/consistency.ts';
import { bundledScenarios } from './coach-grade-oracle.ts';
import { scenarioInput } from './scenario-input.ts';

const scenarios = bundledScenarios().map((scenario) => {
  const report = buildCoachReport(scenarioInput(scenario));
  const rows = report.candidates
    .filter((row) => scenario.actionsSetAside?.includes(row.action) !== true)
    .map((row) => ({
      label: `${row.action}${row.action === 'raise' ? ` ${row.to}` : ''} ${row.ev.toFixed(1)}`,
      row,
      verdict: judgeConsistency({
        report,
        action: row.action,
        ...(row.to === undefined ? {} : { to: row.to }),
        bigBlind: scenario.bigBlind,
        setAside: scenario.actionsSetAside ?? [],
        beyondTheCount: scenario.beyondTheCount?.actions ?? [],
      }),
    }));
  const smallest = Math.min(...rows.flatMap(({ row }) => (row.action === 'raise' ? [row.to ?? 0] : [])));
  // The buttons the Lab shows first: call or check, the smallest raise, and fold when there is a bet.
  const buttons = rows.filter(({ row }) =>
    row.action === 'fold'
      ? scenario.toCall > 0
      : row.action === 'call' || row.action === 'check' || row.to === smallest,
  );
  const judged = { ...report, candidates: rows.map(({ row }) => row) };
  return { id: scenario.id, scenario, judged, rows, buttons };
});

it('reads every bundled scenario, with a choice of buttons in each', () => {
  assert.equal(scenarios.length, 36);
  for (const { id, buttons } of scenarios) assert.ok(buttons.length >= 2, `${id}: ${buttons.length} buttons`);
});

it('passes every button in one scenario only, whose lesson is that both are reasonable', () => {
  const allPass = scenarios.filter(({ buttons }) => buttons.every(({ verdict }) => verdict.consistent));
  assert.deepEqual(
    allPass.map(({ id }) => id),
    ['fl-big-blind-option-limped-pot'],
  );
});

it('would pass more under a wider allowance, up to four scenarios and 13 rows at one big blind', () => {
  const passing = (bigBlinds: number) => {
    let byAllowance = 0;
    const allPass = scenarios.filter(({ scenario, judged, rows, buttons }) => {
      const stands = ({ row }: (typeof rows)[number], margin: number) => isDefensible(judged, row, margin);
      const margin = bigBlinds * scenario.bigBlind;
      byAllowance += rows.filter((one) => stands(one, margin) && !stands(one, 0)).length;
      return buttons.every((one) => stands(one, margin));
    });
    return { allPass: allPass.map(({ id }) => id).sort(), byAllowance };
  };
  const option = 'fl-big-blind-option-limped-pot';
  const underTheGun = 'fl-same-cards-under-the-gun';
  assert.deepEqual(passing(1), {
    allPass: [option, 'fl-heads-up-blind-reversal', 'fl-same-cards-on-the-button', underTheGun],
    byAllowance: 13,
  });
  assert.deepEqual(passing(0.5), { allPass: [option, underTheGun], byAllowance: 7 });
  assert.deepEqual(passing(0.25), { allPass: [option], byAllowance: 4 });
});

it('calls four rows close, all of them raises', () => {
  const close = scenarios.flatMap(({ id, rows }) =>
    rows.filter(({ verdict }) => verdict.close).map(({ label }) => `${id}: ${label}`),
  );
  assert.deepEqual(close.sort(), [
    'eq-implied-odds-deep-stacks-turn: raise 305 -2.3',
    'fl-flush-draw-counting-outs: raise 95 -1.9',
    'fl-same-cards-under-the-gun: raise 23 -0.3',
    'fl-same-cards-under-the-gun: raise 27 -1.4',
  ]);
});

it('leaves nine rows inside one big blind of the line as not the line', () => {
  const outside = scenarios.flatMap(({ id, scenario, rows }) =>
    rows
      .filter(({ verdict }) => verdict.shortfallUnits > 0 && verdict.shortfallUnits <= scenario.bigBlind)
      .map(({ label, verdict }) => `${id}: ${label}, ${verdict.shortfallUnits.toFixed(1)} behind`),
  );
  assert.deepEqual(outside.sort(), [
    'eq-flush-draw-turn-small-bet: raise 138 -9.2, 9.2 behind',
    'eq-flush-draw-turn-small-bet: raise 195 -8.3, 8.3 behind',
    'eq-reverse-implied-odds-weak-ace: raise 95 -9.4, 9.4 behind',
    'fl-heads-up-blind-reversal: fold 0.0, 5.4 behind',
    'fl-open-ended-straight-draw-outs: raise 68 -2.6, 2.6 behind',
    'fl-open-ended-straight-draw-outs: raise 83 -7.3, 7.3 behind',
    'fl-same-cards-on-the-button: fold 0.0, 5.1 behind',
    'fl-same-cards-under-the-gun: call -2.9, 2.9 behind',
    'fl-same-cards-under-the-gun: raise 35 -3.7, 3.7 behind',
  ]);
});

it('judges neither side of the survival choice, and leaves out nothing else', () => {
  const beyond = scenarios.flatMap(({ id, rows }) =>
    rows
      .filter(({ verdict }) => verdict.pricing === 'beyond-the-count')
      .map(({ label, verdict }) => {
        assert.equal(verdict.consistent, false, id);
        // The words shown name a choice that is ahead in chips, so one must be.
        return `${id}: ${label}, ${verdict.measuredBest?.action} ahead by ${verdict.measuredBestEv.toFixed(1)}`;
      }),
  );
  assert.deepEqual(beyond, [
    'rk-when-survival-outweighs-chip-ev: fold 0.0, call ahead by 4092.8',
    'rk-when-survival-outweighs-chip-ev: call 4092.8, call ahead by 4092.8',
  ]);
});
