/** What it leaves out: a score where nothing was scored, and a margin the guide does not claim. */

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

it('sets the share against the price on a units reading, and not on a starting guide reading', () => {
  const [preflop] = HAND_COMPARISON_FIXTURE.decisions.filter((entry) => entry.analysis !== null);
  assert.ok(preflop?.analysis);
  const { basis, ...units } = preflop.analysis.suggestion;
  assert.equal(basis, 'starting-guide', 'the fixture opens on a guide reading');
  const shown = (analysis: typeof preflop.analysis): string =>
    markup(
      createElement(PostHandComparison, {
        comparison: { ...HAND_COMPARISON_FIXTURE, decisions: [{ ...preflop, analysis }] },
        bigBlind: 2,
      }),
    );
  assert.doesNotMatch(shown(preflop.analysis), /against the [\d.]+% this price needs/u);
  assert.match(shown({ ...preflop.analysis, suggestion: units }), /against the 25\.0% this price needs/u);
});
