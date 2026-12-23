/**
 * The sentence under the Lab's figures says what the verdict rests on, in one of six fixed forms.
 * Swept over every row of every shipped scenario, with the reports the API builds.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { SCENARIO_ANALYSIS_SAMPLES, SCENARIO_ANALYSIS_SEED, scenarios } from '@prl/content';
import { buildCoachReport } from '@prl/poker-math';
import {
  type Consistency,
  foldAssumingActions,
  judgeConsistency,
  type ScenarioAction,
} from '../src/lib/consistency.ts';
import { allowanceUnits, beyondTheCountNote, verdictRuleSentence } from '../src/lib/verdict-rule.ts';
import { coachInputFor } from './lab-coach-input.ts';

const SAMPLING = { samples: SCENARIO_ANALYSIS_SAMPLES, seed: SCENARIO_ANALYSIS_SEED };
const SWEPT = scenarios().flatMap((scenario) => {
  const report = buildCoachReport(coachInputFor(scenario, SAMPLING));
  return report.candidates.map((row) => {
    const { action, to } = row;
    const judgement = judgeConsistency(
      report,
      action,
      to,
      scenario.bigBlind,
      scenario.actionsSetAside,
      scenario.beyondTheCount?.actions,
    );
    return {
      id: `${scenario.id}/${action}${action === 'raise' ? ` ${to}` : ''}`,
      scenario,
      report,
      action,
      judgement,
      sentence: verdictRuleSentence(judgement, action, report),
    };
  });
});

function said(id: string) {
  const found = SWEPT.find((one) => one.id === id);
  assert.ok(found !== undefined, `no row ${id}`);
  return found;
}

const VERB = '(?:Checking|Calling|Raising)';
const UNITS = '[\\d,]+\\.\\d units?';
// The panel shows the reading's figure, so a higher one under it says where to look.
const POINTER = ' The analysis in full, below, says why its reading is not the highest figure.';
const LOWER_READING = `(?:${POINTER.replaceAll('.', '\\.')})?`;
const FORMS = {
  ahead: new RegExp(`^${VERB} is worth ${UNITS} more than folding\\.${LOWER_READING}$`, 'u'),
  close: new RegExp(
    `^${VERB} and folding are within [\\d,.]+ units of each other\\. That is too close to separate\\.${LOWER_READING}$`,
    'u',
  ),
  behind: new RegExp(`^${VERB} is worth ${UNITS} less than folding\\.$`, 'u'),
  fold: /^No other choice here is worth more than folding\.(?: Rows that count on the opponent folding are left out\.)?$/u,
};

describe('the verdict says what it judged', () => {
  it('in each form, with its figure', () => {
    for (const [id, sentence] of [
      ['eq-flush-draw-turn-small-bet/call', 'Calling is worth 20.6 units more than folding.'],
      ['fl-gutshot-facing-turn-bet/call', 'Calling is worth 40.5 units less than folding.'],
      ['fl-same-cards-on-the-button/fold', 'Calling is worth 5.1 units more than folding.'],
      [
        'fl-same-cards-under-the-gun/raise 23',
        'Raising and folding are within 2.5 units of each other. That is too close to separate.',
      ],
      [
        'fl-same-cards-under-the-gun/fold',
        'No other choice here is worth more than folding. Rows that count on the opponent folding are left out.',
      ],
      // No row there counts on a fold, so none is said to be left out.
      ['fl-gutshot-facing-turn-bet/fold', 'No other choice here is worth more than folding.'],
    ] as const) {
      assert.equal(said(id).sentence, sentence, id);
    }
  });

  it('and for a fold a little behind, which no shipped scenario has', () => {
    const { judgement, report } = said('fl-same-cards-on-the-button/fold');
    const close: Consistency = { ...judgement, close: true, benchmarkEv: 1.2, behindBenchmarkUnits: 1.2 };
    assert.equal(
      verdictRuleSentence(close, 'fold', report),
      'The best other choice is only 1.2 units ahead of folding. That is too close to separate.',
    );
  });

  it('in the form its verdict calls for, on every row, and never as a zero gap', () => {
    const seen = { ahead: 0, close: 0, behind: 0, fold: 0, foldBehind: 0, notJudged: 0 };
    for (const { id, action, judgement, sentence } of SWEPT) {
      if (sentence === null) {
        assert.notEqual(judgement.pricing, 'priced', `${id}: a judged action has no sentence`);
        seen.notJudged += 1;
        continue;
      }
      assert.doesNotMatch(sentence, /\b0\.0 units/u, id);
      const { consistent, close } = judgement;
      const form =
        action === 'fold'
          ? consistent
            ? 'fold'
            : 'ahead'
          : close
            ? 'close'
            : consistent
              ? 'ahead'
              : 'behind';
      assert.match(sentence, FORMS[form], id);
      seen[action === 'fold' && !consistent ? 'foldBehind' : form] += 1;
    }
    for (const [kind, count] of Object.entries(seen)) assert.ok(count > 0, `no ${kind} row was swept`);
  });

  it('points to the reason wherever a figure it names is above the reading beside it', () => {
    const seen = { above: 0, not: 0 };
    for (const { id, action, judgement, sentence } of SWEPT) {
      if (sentence === null || judgement.reading === null) continue;
      const named = action === 'fold' ? judgement.benchmarkEv : (judgement.chosenEv ?? 0);
      const above = named - judgement.reading.ev >= 0.05;
      assert.equal(sentence.endsWith(POINTER), above, `${id}: ${sentence}`);
      seen[above ? 'above' : 'not'] += 1;
    }
    assert.deepEqual(seen.above, 12, JSON.stringify(seen));
  });

  it('says rows are left out only where a row counts on a fold', () => {
    const seen = { leftOut: 0, none: 0 };
    for (const { id, action, report, sentence } of SWEPT) {
      if (action !== 'fold' || sentence?.startsWith('No other choice') !== true) continue;
      const leftOut = foldAssumingActions(report).length > 0;
      assert.equal(sentence.includes('are left out'), leftOut, `${id}: ${sentence}`);
      seen[leftOut ? 'leftOut' : 'none'] += 1;
    }
    assert.ok(seen.leftOut > 0 && seen.none > 0, JSON.stringify(seen));
  });

  it('prints an allowance that is not whole as it is', () => {
    const { judgement } = said('fl-same-cards-under-the-gun/raise 23');
    const words = (toleranceUnits: number) => allowanceUnits({ ...judgement, toleranceUnits });
    assert.deepEqual([0.25, 0.5, 2.5, 5, 500].map(words), [
      '0.25 units',
      '0.5 units',
      '2.5 units',
      '5 units',
      '500 units',
    ]);
  });

  it('is the sentence the panel prints', () => {
    const stage = readFileSync(new URL('../src/components/ScenarioStage.tsx', import.meta.url), 'utf8');
    assert.match(stage, /<VerdictRule judgement=\{judgement\} action=\{action\} report=\{report\} \/>/u);
    assert.match(
      stage,
      /rule === null \? null : <p className="prl-prose prl-stage__verdict-rule">\{rule\}<\/p>/u,
    );
  });
});

describe('a choice the chip count cannot judge', () => {
  it('has a note in place of the sentence', () => {
    const { judgement, scenario, sentence } = said('rk-when-survival-outweighs-chip-ev/fold');
    assert.equal(sentence, null);
    assert.equal(
      beyondTheCountNote(judgement, scenario.beyondTheCount?.reason ?? ''),
      'In chips, calling is ahead by 4,092.8 units. This scenario folds for something the app does not count: ' +
        'what a finishing place is worth.',
    );
    const actions: ScenarioAction[] = SWEPT.filter((one) => one.judgement.pricing === 'beyond-the-count').map(
      (one) => one.action,
    );
    assert.deepEqual(actions, ['fold', 'call'], 'one scenario in the whole bundle');
  });
});
