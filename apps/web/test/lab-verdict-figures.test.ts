/**
 * The Verdict panel sets its figures at metric size and every qualifier word at body size, so a tile
 * never sets a phrase like "within the allowance of" at figure size. The words themselves do not change.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { scenarioById } from '@prl/content';
import { buildCoachReport } from '@prl/poker-math';
import type { ReactElement } from 'react';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { LAB_SCENARIO_ANALYSIS, LAB_SCENARIOS } from '../src/fixtures/scenarios.ts';
import { type Consistency, judgeConsistency, type ScenarioAction } from '../src/lib/consistency.ts';
import { coachInputFor } from './lab-coach-input.ts';
import { importPage, markup } from './page-render.ts';

const { Verdict } = await importPage<{
  Verdict(props: {
    judgement: Consistency;
    action: ScenarioAction;
    server: { state: 'pending' };
  }): ReactElement;
}>('../src/components/ScenarioStage.tsx');

const lab = readFileSync(new URL('../src/styles/lab.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);
const ACTIONS: readonly ScenarioAction[] = ['fold', 'check', 'call', 'bet', 'raise'];
const FIGURE = /^[+−-]?[\d,]+(?:\.\d+)? units?$|^0$/u;

interface Value {
  readonly whole: boolean;
  readonly figure: string;
  readonly words: string;
}

function values(html: string): Value[] {
  return [...html.matchAll(/<dd class="([^"]*prl-stage__ev-value[^"]*)">(.*?)<\/dd>/gu)].map(
    ([, classes = '', body = '']) => {
      const plain = body.replaceAll('<!-- -->', '');
      const words = [...plain.matchAll(/<span class="prl-stage__ev-words">([^<]*)<\/span>/gu)].map(
        (match) => match[1] ?? '',
      );
      return {
        whole: classes.split(' ').includes('prl-stage__ev-words'),
        figure: plain.replace(/<span class="prl-stage__ev-words">[^<]*<\/span>/gu, '').trim(),
        words: words.join(' '),
      };
    },
  );
}

const judgements: { label: string; judgement: Consistency; action: ScenarioAction }[] = [];
for (const scenario of LAB_SCENARIOS) {
  const report = LAB_SCENARIO_ANALYSIS[scenario.id];
  if (report === undefined) continue;
  for (const action of ACTIONS) {
    judgements.push({
      label: `${scenario.id}/${action}`,
      judgement: judgeConsistency(report, action, undefined, scenario.bigBlind),
      action,
    });
  }
}
const setAside = scenarioById('fl-board-plays-itself-river');
assert.ok(setAside !== null, 'premise: the shipped set-aside scenario exists');
const setAsideReport = buildCoachReport(coachInputFor(setAside));
const raise = setAsideReport.candidates.find((row) => row.action === 'raise' && row.to !== undefined);
judgements.push({
  label: `${setAside.id}/raise (set aside)`,
  judgement: judgeConsistency(
    setAsideReport,
    'raise',
    raise?.to,
    setAside.bigBlind,
    setAside.actionsSetAside,
  ),
  action: 'raise',
});

it('keeps every figure at metric size and sets the words around it at body size', () => {
  const seen = { figureWithWords: 0, foldSentence: 0, notEvaluated: 0, notPriced: 0 };
  for (const { label, judgement, action } of judgements) {
    for (const value of values(markup(createVerdict(judgement, action)))) {
      if (value.whole) continue;
      assert.match(value.figure, FIGURE, `${label}: "${value.figure}" is set at figure size`);
      if (value.words !== '') seen.figureWithWords += 1;
    }
    const html = markup(createVerdict(judgement, action));
    if (html.includes('the best row that assumes no folds, worth')) seen.foldSentence += 1;
    if (html.includes('not evaluated in this scenario')) seen.notEvaluated += 1;
    if (html.includes('the analysis did not price this action')) seen.notPriced += 1;
  }
  // A sweep of nothing is not a pass: each kind of value the panel can show was rendered.
  for (const [kind, count] of Object.entries(seen)) assert.ok(count > 0, `no ${kind} value was rendered`);
});

it('keeps the words of each value as they were', () => {
  const call = judgements.find(
    ({ judgement, action }) => action === 'call' && judgement.chosenEv !== null && judgement.reading !== null,
  );
  assert.ok(call !== undefined, 'premise: a priced call with a reading');
  // The same strings main rendered: only the span boundaries changed.
  const text = [...markup(createVerdict(call.judgement, call.action)).matchAll(/<dd[^>]*>(.*?)<\/dd>/gu)].map(
    ([, body = '']) => body.replace(/<[^>]+>/gu, ''),
  );
  assert.ok(text.includes('folding, worth 0'), text.join(' | '));
  assert.ok(text.some((value) => /^[\d.,]+ units? (?:behind it|ahead of it)$|^level with it$/u.test(value)));
  assert.ok(text.some((value) => /^(?:within|outside) the allowance of [\d,]+ units?$/u.test(value)));
  assert.ok(text.some((value) => /^[+\u2212-]?[\d.,]+ units? — \S/u.test(value)));
});

it('sets the words at body size beside a metric-size figure', () => {
  const words = declarationsOf(lab, '.prl-stage__ev-words');
  assert.equal(words.get('font-size'), 'var(--prl-type-body)');
  assert.notEqual(declarationsOf(lab, '.prl-stage__ev-value').get('font-size'), 'var(--prl-type-body)');
});

function createVerdict(judgement: Consistency, action: ScenarioAction): ReactElement {
  return Verdict({ judgement, action, server: { state: 'pending' } });
}
