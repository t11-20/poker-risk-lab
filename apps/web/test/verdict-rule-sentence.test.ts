/**
 * The Scenario Lab's verdict says, in one place and in words, what it judged, which is whether the action
 * beats folding. Every figure was right before and the rule was only a row label, so a consistent
 * call sat beside a much better best row. Driven over every action the shipped fixture prices.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatUnits } from '@prl/ui/format';
import { LAB_SCENARIO_ANALYSIS, LAB_SCENARIOS } from '../src/fixtures/scenarios.ts';
import { judgeConsistency, type ScenarioAction } from '../src/lib/consistency.ts';
import { fallsShort, verdictRuleSentence } from '../src/lib/verdict-rule.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const ACTIONS: readonly ScenarioAction[] = ['fold', 'check', 'call', 'bet', 'raise'];

const JUDGED = LAB_SCENARIOS.flatMap((scenario) => {
  const report = LAB_SCENARIO_ANALYSIS[scenario.id];
  if (report === undefined) return [];
  return ACTIONS.map((action) => ({
    id: `${scenario.id}/${action}`,
    action,
    judgement: judgeConsistency(report, action, undefined, scenario.bigBlind),
  })).filter((one) => one.judgement.pricing === 'priced');
});

describe('the verdict says what it judged', () => {
  it('reads a non-empty set of judged actions', () => {
    assert.ok(JUDGED.length >= 15, `only ${JUDGED.length} judged; a sweep of nothing is not a pass`);
  });

  it('names folding as the benchmark, and the allowance where it applies, in short sentences', () => {
    for (const { id, action, judgement } of JUDGED) {
      const sentence = verdictRuleSentence(judgement, action);
      assert.ok(sentence !== null, `${id}: a priced action has no sentence`);
      assert.match(sentence, /fold/u, `${id}: the sentence does not say it is measured against folding`);
      // Phrased, because a reading such as "Raise to 20 units" can print the allowance's figure too.
      const allowance = formatUnits(judgement.toleranceUnits);
      assert.equal(
        sentence.includes(`up to ${allowance} short`) || sentence.includes(`by more than ${allowance}`),
        fallsShort(judgement),
        `${id}: the allowance is named exactly when the action falls short, in "${sentence}"`,
      );
      for (const part of sentence.split(/(?<=[.?]) /u)) {
        const words = part.split(/\s+/u).length;
        assert.ok(words <= 20, `${id}: a sentence of ${words} words: "${part}"`);
      }
      if (action === 'fold') assert.match(sentence, /other way round/u, `${id}: ${sentence}`);
    }
  });

  it('explains the audit’s case: a consistent call beside a better reading', () => {
    const found = JUDGED.find(
      ({ action, judgement }) =>
        action !== 'fold' &&
        judgement.consistent &&
        judgement.chosenEv !== null &&
        (judgement.reading?.ev ?? 0) - judgement.chosenEv > judgement.toleranceUnits &&
        (judgement.behindBenchmarkUnits ?? 0) < 0,
    );
    assert.ok(found !== undefined, 'no shipped spot reproduces the audit’s case; check before deleting this');
    const sentence = verdictRuleSentence(found.judgement, found.action) ?? '';
    // The allowance is for falling short, so an action ahead of folding is told the rule without it.
    assert.match(sentence, /is \w+ worth at least as much as folding\? Folding is worth 0\./u, sentence);
    assert.doesNotMatch(sentence, /falls up to/u, sentence);
    // The reading is not the bar.
    assert.match(
      sentence,
      /The Coach's reading, .+, is there for comparison and does not have to be matched\.$/u,
      sentence,
    );
  });

  it('says nothing about a decision the analysis did not price', () => {
    const [first] = JUDGED;
    assert.ok(first !== undefined);
    const unpriced = { ...first.judgement, behindBenchmarkUnits: null, chosenEv: null };
    assert.equal(verdictRuleSentence(unpriced, first.action), null);
  });

  it('is the sentence the panel prints', () => {
    const stage = readFileSync(join(SRC, 'components', 'ScenarioStage.tsx'), 'utf8');
    assert.match(stage, /<VerdictRule judgement=\{judgement\} action=\{action\} \/>/u);
    assert.match(
      stage,
      /rule === null \? null : <p className="prl-prose prl-stage__verdict-rule">\{rule\}<\/p>/u,
    );
  });
});
