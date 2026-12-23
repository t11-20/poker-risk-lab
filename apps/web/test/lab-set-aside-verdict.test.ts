/**
 * An action a scenario sets aside is left out of everything the Lab says: the Coach does not price it or
 * suggest it, and the verdict does not grade it. Swept over every shipped scenario that sets one aside.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SCENARIO_ANALYSIS_SAMPLES, SCENARIO_ANALYSIS_SEED, scenarioById, scenarios } from '@prl/content';
import type { CoachReport, Scenario } from '@prl/contracts';
import { buildCoachReport } from '@prl/poker-math';
import { createElement, type ReactElement } from 'react';
import { judgeConsistency } from '../src/lib/consistency.ts';
import { coachInputFor } from './lab-coach-input.ts';
import { importPage, markup } from './page-render.ts';

const { CoachPanel } = await importPage<{
  CoachPanel(props: { report: CoachReport }): ReactElement;
}>('../../../packages/ui/src/index.ts');

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const SAMPLING = { samples: SCENARIO_ANALYSIS_SAMPLES, seed: SCENARIO_ANALYSIS_SEED };
const reportOf = (scenario: Scenario) => buildCoachReport(coachInputFor(scenario, SAMPLING));
const panelOf = (scenario: Scenario) =>
  markup(createElement(CoachPanel, { report: reportOf(scenario) })).replace(/<[^>]+>/gu, ' ');

const setAside = scenarios().filter((one) => one.actionsSetAside !== undefined);
const straight = scenarioById('fl-small-straight-beats-trips');
assert.ok(straight !== null, 'premise: the shipped scenario exists');
/** The same spot with raising in play, for the controls. */
const { actionsSetAside: _setAside, ...raisable } = straight;

describe('a set-aside action on the Lab screen', () => {
  it('is raising, in five shipped scenarios', () => {
    assert.deepEqual(setAside.map((one) => one.id).sort(), [
      'eq-equity-against-one-known-hand',
      'eq-equity-against-the-whole-range',
      'fl-board-plays-itself-river',
      'fl-heads-up-blind-reversal',
      'fl-small-straight-beats-trips',
    ]);
    for (const one of setAside) assert.deepEqual(one.actionsSetAside, ['raise'], one.id);
  });

  it('is nowhere in the full analysis, which reads a call (REGRESSION)', () => {
    for (const one of setAside) {
      const report = reportOf(one);
      assert.equal(report.suggestion.action, 'call', one.id);
      assert.deepEqual(report.candidates.map((row) => row.action).sort(), ['call', 'fold'], one.id);
      const { whatWouldChangeIt, plain, reason } = report.suggestion;
      const prose = [plain, reason, ...whatWouldChangeIt, ...report.assumptions, ...report.teachingNotes];
      // "raise your equity" is the everyday verb, not the action.
      for (const line of prose) {
        assert.doesNotMatch(line ?? '', /\brais(?:e|es|ing)\b(?! your equity)/iu, `${one.id}: ${line}`);
      }
      assert.doesNotMatch(panelOf(one), /Raise to|Raising/u, one.id);
    }
    assert.match(
      panelOf(raisable),
      /Raise\s+to 285 units/u,
      'control: with raising in play the panel says raise',
    );
  });

  it('is not graded when chosen', () => {
    for (const one of setAside) {
      const verdict = judgeConsistency(reportOf(one), 'raise', 400, one.bigBlind, one.actionsSetAside);
      assert.equal(verdict.setAside, true, one.id);
      assert.equal(verdict.pricing, 'action-not-priced', one.id);
      assert.equal(verdict.chosenEv, null, one.id);
    }
    const control = judgeConsistency(reportOf(raisable), 'raise', 285, raisable.bigBlind);
    assert.equal(control.setAside, false);
    assert.equal(control.pricing, 'priced', 'control: with raising in play the raise is graded');
  });

  it('leaves one answer: a call stands, a fold does not, and the reading beside both is the call', () => {
    for (const one of setAside) {
      const report = reportOf(one);
      const call = judgeConsistency(report, 'call', undefined, one.bigBlind, one.actionsSetAside);
      const fold = judgeConsistency(report, 'fold', undefined, one.bigBlind, one.actionsSetAside);
      assert.deepEqual([call.consistent, call.close, fold.consistent], [true, false, false], one.id);
      assert.equal(fold.benchmarkAction, 'call', one.id);
      for (const { reading } of [call, fold]) {
        assert.equal(reading?.name, `Call ${one.toCall} units`, one.id);
        assert.equal(reading?.ev, call.chosenEv, one.id);
      }
    }
  });

  it('is passed by the screen', () => {
    const stage = readFileSync(join(SRC, 'components', 'ScenarioStage.tsx'), 'utf8');
    assert.match(stage, /bigBlind,\s*scenario\.actionsSetAside,\s*scenario\.beyondTheCount\?\.actions,\s*\)/);
    assert.match(stage, /this scenario does not evaluate that action/);
    assert.match(stage, /judgement\.setAside \? 'not evaluated in this scenario'/);
  });

  it('gets no fold slider, because no row left reads a fold frequency', () => {
    for (const one of setAside) {
      const folding = reportOf(one).candidates.filter((row) => row.foldEquityAssumed !== undefined);
      assert.deepEqual(folding, [], `${one.id}: hiding the slider would hide a row the scenario judges`);
    }
    const stage = readFileSync(join(SRC, 'components', 'ScenarioStage.tsx'), 'utf8');
    assert.match(stage, /actionsSetAside\?\.includes\('raise'\) \? null : <FoldEquityControl/u);
  });
});

describe('a question that offers only a call or a fold', () => {
  it('gets a Coach reading of one of the two, in every shipped scenario (REGRESSION)', () => {
    const others: string[] = [];
    let asked = 0;
    for (const one of scenarios()) {
      if (!/\b(?:call|fold)\b/iu.test(one.question) || /\brais/iu.test(one.question)) continue;
      asked += 1;
      const { action } = reportOf(one).suggestion;
      if (action !== 'call' && action !== 'fold') others.push(`${one.id}: "${one.question}" reads ${action}`);
    }
    assert.ok(asked >= 20, `only ${asked} such question(s); a sweep of nothing is not a pass`);
    assert.deepEqual(others, []);
  });
});
