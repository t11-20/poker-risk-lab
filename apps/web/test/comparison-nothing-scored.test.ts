/** A hand with no scored decision shows no score: the aggregate is a zero, which reads as a perfect hand. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { HandComparison } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { HAND_COMPARISON_FIXTURE } from '../src/fixtures/legends.ts';
import { importPage, markup } from './page-render.ts';

const { PostHandComparison } = await importPage<{
  PostHandComparison(props: { comparison: HandComparison; bigBlind?: number }): ReactElement;
}>('../src/components/PostHandComparison.tsx');

const quality = (comparison: HandComparison): string => {
  const html = markup(createElement(PostHandComparison, { comparison, bigBlind: 2 }));
  const panel = html.slice(html.indexOf('Decision quality'), html.indexOf('Decision by decision'));
  assert.ok(panel.length > 0, 'the decision quality panel was not found');
  return panel;
};

it('shows the score only when a decision was scored', () => {
  assert.match(quality(HAND_COMPARISON_FIXTURE), /Expected value given up/u);
  const note = 'No decision in this hand was scored.';
  const unscored = quality({
    ...HAND_COMPARISON_FIXTURE,
    decisions: HAND_COMPARISON_FIXTURE.decisions.map((entry) => ({ ...entry, userDecisionQuality: null })),
    decisionQuality: { ...HAND_COMPARISON_FIXTURE.decisionQuality, evGivenUp: 0, note },
  });
  assert.doesNotMatch(unscored, /Expected value given up|onsistent with the analysis/u);
  assert.ok(unscored.includes(note));
});
