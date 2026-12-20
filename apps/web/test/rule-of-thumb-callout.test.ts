/**
 * The hand-review callout prints the rule-of-2-and-4 note, and the note explains an estimate it never
 * states, so the callout must print the estimate first or the figure is not on screen.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { HandComparison } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { HAND_COMPARISON_FIXTURE } from '../src/fixtures/legends.ts';
import { importPage, markup } from './page-render.ts';

const { PostHandComparison } = await importPage<{
  PostHandComparison(props: { comparison: HandComparison; bigBlind?: number }): ReactElement;
}>('../src/components/PostHandComparison.tsx');

it('the rule-of-2-and-4 callout states the estimate before its note', () => {
  const html = markup(
    createElement(PostHandComparison, { comparison: HAND_COMPARISON_FIXTURE, bigBlind: 2 }),
  );
  const rules = HAND_COMPARISON_FIXTURE.decisions.flatMap((d) => d.analysis?.equity.ruleOfThumb ?? []);
  assert.ok(rules.length > 0, 'the fixture has a rule-of-2-and-4 note; a sweep of nothing is not a pass');
  for (const rule of rules) {
    const percent = (rule.estimate * 100).toFixed(1);
    assert.ok(
      html.includes(`The rule of 2 and 4 gives ${percent}%. ${rule.note.slice(0, 40)}`),
      `no ${percent}% before: ${rule.note}`,
    );
  }
});
