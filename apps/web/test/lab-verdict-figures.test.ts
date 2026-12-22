/**
 * The Verdict panel sets its figures at metric size and every qualifier word at body size, so a tile
 * never sets a phrase like "within the allowance of" at figure size. The words themselves do not change.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { scenarioById } from '@prl/content';
import { buildCoachReport } from '@prl/poker-math';
import { formatSignedUnits, formatUnits } from '@prl/ui/format';
import type { ReactElement } from 'react';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { LAB_SCENARIO_ANALYSIS, LAB_SCENARIOS } from '../src/fixtures/scenarios.ts';
import { type Consistency, judgeConsistency, type ScenarioAction } from '../src/lib/consistency.ts';
import { fallsShort } from '../src/lib/verdict-rule.ts';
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
    const html = markup(createVerdict(judgement, action));
    for (const value of values(html)) {
      if (value.whole) continue;
      assert.match(value.figure, FIGURE, `${label}: "${value.figure}" is set at figure size`);
      if (value.words !== '') seen.figureWithWords += 1;
    }
    if (html.includes('the best row that assumes no folds, worth')) seen.foldSentence += 1;
    if (html.includes('not evaluated in this scenario')) seen.notEvaluated += 1;
    if (html.includes('the analysis did not price this action')) seen.notPriced += 1;
  }
  // A sweep of nothing is not a pass: each kind of value the panel can show was rendered.
  for (const [kind, count] of Object.entries(seen)) assert.ok(count > 0, `no ${kind} value was rendered`);
});

/** The plain text of the value under the label `term`, or undefined when the panel has no such row. */
function row(html: string, term: string): string | undefined {
  const at = new RegExp(`<dt class="prl-label">${term}</dt>(?:<!--.*?-->)*<dd[^>]*>(.*?)</dd>`, 'u').exec(
    html,
  );
  return at?.[1]?.replace(/<[^>]+>/gu, '');
}

it('names the chosen action’s worth, reading, benchmark, distance and allowance', () => {
  const seen = { behind: 0, ahead: 0, level: 0, within: 0, outside: 0, moot: 0 };
  const signed = (ev: number): string => formatSignedUnits(ev, { decimals: 1 });
  for (const { label, judgement, action } of judgements) {
    const html = markup(createVerdict(judgement, action));
    const {
      chosenEv,
      reading,
      benchmarkEv,
      behindBenchmarkUnits: behind,
      withinAllowance: within,
    } = judgement;
    const worth =
      chosenEv !== null
        ? signed(chosenEv)
        : judgement.setAside
          ? 'not evaluated in this scenario'
          : 'the analysis did not price this action';
    assert.equal(row(html, 'Your action is worth'), worth, label);
    assert.equal(
      row(html, 'One reading of this spot'),
      reading === null ? undefined : `${signed(reading.ev)} — ${reading.name}`,
      label,
    );
    if (behind === null || within === null) {
      for (const term of ['Judged against', 'Distance from that', 'Allowance']) {
        assert.equal(row(html, term), undefined, label);
      }
      continue;
    }
    assert.equal(
      row(html, 'Judged against'),
      action === 'fold'
        ? `the best row that assumes no folds, worth ${signed(benchmarkEv)}`
        : 'folding, worth 0',
      label,
    );

    // Rounded to the figure's one decimal, so a distance never reads "0.0 units behind it".
    const distance = Number(Math.abs(behind).toFixed(1));
    const kind = distance === 0 ? 'level' : behind > 0 ? 'behind' : 'ahead';
    seen[kind] += 1;
    assert.equal(
      row(html, 'Distance from that'),
      kind === 'level'
        ? 'level with it'
        : `${formatUnits(distance, { decimals: 1 })} ${kind === 'behind' ? 'behind it' : 'ahead of it'}`,
      label,
    );

    // The allowance is for falling short, so a choice level with or ahead of its benchmark has none.
    if (!fallsShort(judgement)) {
      assert.equal(kind === 'behind', false, `${label}: behind but no allowance`);
      assert.equal(row(html, 'Allowance'), undefined, label);
      seen.moot += 1;
      continue;
    }
    seen[within ? 'within' : 'outside'] += 1;
    assert.equal(
      row(html, 'Allowance'),
      `${within ? 'within' : 'outside'} the allowance of ${formatUnits(judgement.toleranceUnits)}`,
      label,
    );
  }
  for (const [kind, count] of Object.entries(seen)) assert.ok(count > 0, `no ${kind} distance was rendered`);
});

it('sets the words at body size beside a metric-size figure', () => {
  const words = declarationsOf(lab, '.prl-stage__ev-words');
  assert.equal(words.get('font-size'), 'var(--prl-type-body)');
  assert.notEqual(declarationsOf(lab, '.prl-stage__ev-value').get('font-size'), 'var(--prl-type-body)');
});

function createVerdict(judgement: Consistency, action: ScenarioAction): ReactElement {
  return Verdict({ judgement, action, server: { state: 'pending' } });
}
