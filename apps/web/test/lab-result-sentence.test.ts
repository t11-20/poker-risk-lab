/**
 * The first thing a reader sees after choosing: what the choice was worth next to folding, and for a
 * call the share of the pot against the share a call needs. Every figure is one the page already
 * shows. Swept over every row of every shipped scenario, because a sentence is easy to make false.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import type { CoachReport } from '@prl/contracts';
import { buildCoachReport } from '@prl/poker-math';
import { formatPercent, formatUnits } from '@prl/ui/format';
import { foldAssumingActions, judgeConsistency, type ScenarioAction } from '../src/lib/consistency.ts';
import { fallsShort, resultSentence, verdictRuleSentence } from '../src/lib/verdict-rule.ts';
import { coachInputFor } from './lab-coach-input.ts';

const SWEPT = scenarios().flatMap((scenario) => {
  const report = buildCoachReport(coachInputFor(scenario));
  return report.candidates.map((row) => ({
    id: `${scenario.id}/${row.action}${row.to === undefined ? '' : ` to ${row.to}`}`,
    scenario,
    report,
    action: row.action as ScenarioAction,
    judgement: judgeConsistency(report, row.action, row.to, scenario.bigBlind, scenario.actionsSetAside),
  }));
});

const units = (value: number): string => formatUnits(Math.abs(value), { decimals: 1 });

function equityClause(report: CoachReport): string {
  return `${formatPercent(report.equity.heroEquity)} of the pot`;
}

describe('the result sentence', () => {
  it('reads a sweep with every kind of result in it', () => {
    const seen = { gain: 0, loss: 0, fold: 0, freeCheck: 0, equity: 0, setAside: 0, multiway: 0 };
    for (const { scenario, report, action, judgement } of SWEPT) {
      if (resultSentence(judgement, action, report, scenario.actionsSetAside) === null) {
        seen.setAside += 1;
        continue;
      }
      if (action === 'fold') seen.fold += 1;
      else if ((judgement.chosenEv ?? 0) > 0) seen.gain += 1;
      else seen.loss += 1;
      if (action === 'check' && report.toCall === 0) seen.freeCheck += 1;
      if (resultSentence(judgement, action, report)?.includes('of the pot') === true) seen.equity += 1;
      if (scenario.seats.length > 2) seen.multiway += 1;
    }
    for (const [kind, count] of Object.entries(seen)) assert.ok(count > 0, `no ${kind} result was swept`);
  });

  it('names the figure, its direction and the benchmark, in short sentences', () => {
    let seenUnqualified = 0;
    for (const { id, scenario, report, action, judgement } of SWEPT) {
      const sentence = resultSentence(judgement, action, report, scenario.actionsSetAside);
      if (judgement.chosenEv === null || judgement.behindBenchmarkUnits === null) {
        assert.equal(sentence, null, `${id}: a sentence for an action with no figure`);
        continue;
      }
      assert.ok(sentence !== null, id);
      assert.doesNotMatch(sentence, /—|–/u, `${id}: a dash in "${sentence}"`);
      for (const part of sentence.split(/(?<=\.) /u)) {
        assert.ok(part.split(/\s+/u).length <= 25, `${id}: "${part}"`);
      }
      const behind = judgement.behindBenchmarkUnits;
      if (action === 'fold') {
        assert.match(sentence, /^(Folding|No other|Nothing)/u, `${id}: ${sentence}`);
        if (Math.abs(behind) >= 0.05) {
          assert.ok(sentence.includes(`${units(behind)} less`), `${id}: ${sentence}`);
        } else {
          assert.doesNotMatch(sentence, /\d units? (more|less)/u, `${id}: ${sentence}`);
        }
        // Rows that count on folds, or that the scenario sets aside, are not what a fold is judged on.
        const qualified =
          foldAssumingActions(report).length > 0 || (scenario.actionsSetAside ?? []).length > 0;
        assert.equal(/compared with/u.test(sentence), qualified, `${id}: ${sentence}`);
        // Read off the table itself: an unqualified "other choice" must not hide a higher row.
        if (!qualified) {
          const higher = report.candidates.filter(
            (row) => row.action !== 'fold' && row.ev - judgement.benchmarkEv >= 0.05,
          );
          assert.deepEqual(higher, [], `${id}: "${sentence}" beside a higher row`);
          seenUnqualified += 1;
        }
        continue;
      }
      const ev = judgement.chosenEv;
      if (Math.abs(ev) < 0.05) {
        assert.match(sentence, /about the same/u, `${id}: ${sentence}`);
      } else {
        const word = ev > 0 ? 'more' : 'less';
        assert.ok(sentence.includes(`${units(ev)} ${word} than folding`), `${id}: ${sentence}`);
      }
      if (action !== 'call') {
        assert.doesNotMatch(sentence, /of the pot/u, `${id}: equity is not the whole story here`);
      }
    }
    assert.ok(seenUnqualified > 0, 'no unqualified fold sentence was checked against its table');
  });

  it('gives the share of the pot only where a single price decides the call', () => {
    for (const { id, scenario, report, action, judgement } of SWEPT) {
      const sentence = resultSentence(judgement, action, report, scenario.actionsSetAside) ?? '';
      if (!sentence.includes('of the pot')) continue;
      assert.ok(action === 'call' || action === 'fold', id);
      assert.ok(report.toCall > 0 && report.potOdds.splitAcrossPots !== true, id);
      assert.ok(sentence.includes(equityClause(report)), `${id}: ${sentence}`);
      assert.ok(sentence.includes(`needs ${formatPercent(report.potOdds.breakEvenEquity)}`), id);
    }
  });

  it('says less rather than set a share beside a call figure it disagrees with', () => {
    const call = SWEPT.find(({ action, report }) => action === 'call' && report.potOdds.equitySurplus > 0);
    assert.ok(call !== undefined, 'premise: a call that clears its price');
    const disagree = { ...call.judgement, chosenEv: -3, behindBenchmarkUnits: 3 };
    const report = {
      ...call.report,
      candidates: call.report.candidates.map((row) => (row.action === 'call' ? { ...row, ev: -3 } : row)),
    };
    const sentence = resultSentence(disagree, 'call', report) ?? '';
    assert.match(sentence, /less than folding/u);
    assert.doesNotMatch(sentence, /of the pot/u, sentence);
    const split = { ...call.report, potOdds: { ...call.report.potOdds, splitAcrossPots: true as const } };
    assert.doesNotMatch(resultSentence(call.judgement, 'call', split) ?? '', /of the pot/u);
  });

  it('calls a near tie a tie, for an action and for a fold', () => {
    const [first] = SWEPT.filter(({ action, judgement }) => action === 'call' && judgement.chosenEv !== null);
    assert.ok(first !== undefined);
    const tie = { ...first.judgement, chosenEv: 0.04, behindBenchmarkUnits: -0.04 };
    assert.match(
      resultSentence(tie, 'raise', first.report) ?? '',
      /^Raising and folding were worth about the same\./u,
    );
    const fold = { ...first.judgement, chosenEv: 0, benchmarkEv: 0.03, behindBenchmarkUnits: 0.03 };
    assert.doesNotMatch(resultSentence(fold, 'fold', first.report) ?? '', /\d units? less/u);
  });
});

describe('the allowance, only where the choice falls short', () => {
  it('drops the allowance from the rule when the choice is level with or ahead of its benchmark', () => {
    const seen = { short: 0, notShort: 0 };
    for (const { id, action, judgement } of SWEPT) {
      const rule = verdictRuleSentence(judgement, action);
      if (rule === null) continue;
      const allowance = formatUnits(judgement.toleranceUnits);
      if (fallsShort(judgement)) {
        seen.short += 1;
        assert.ok(rule.includes(allowance), `${id}: ${rule}`);
      } else {
        seen.notShort += 1;
        assert.doesNotMatch(rule, /allowance|falls up to|by more than/u, `${id}: ${rule}`);
      }
    }
    for (const [kind, count] of Object.entries(seen)) assert.ok(count > 0, `no ${kind} rule was swept`);
  });
});
