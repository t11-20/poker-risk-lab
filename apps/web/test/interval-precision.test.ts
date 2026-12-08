/**
 * A hand review shows each decision's equity with its interval and, below it, the uncertainty note
 * that states the same interval. They printed `± 0.9 points` and `± 0.90 points` for one half-width.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandComparison } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const { PostHandComparison } = await importPage<{
  PostHandComparison(props: { comparison: HandComparison; bigBlind?: number }): ReactElement;
}>('../src/components/PostHandComparison.tsx');
const { demoHandComparison } = await import('../src/lib/legends-data.ts');

/** The demo hand with every half-width replaced by `half`, as an unrounded API answer carries it. */
function withHalfWidth(half: number): HandComparison {
  return JSON.parse(JSON.stringify(demoHandComparison()), (key, value) =>
    key === 'confidenceHalfWidthPoints' || key === 'halfWidthPoints' ? half : value,
  ) as HandComparison;
}

const textOf = (html: string, className: string): string[] =>
  [...html.matchAll(new RegExp(`class="${className}[^"]*"[^>]*>([\\s\\S]*?)</`, 'gu'))].map((match) =>
    (match[1] ?? '').replace(/<[^>]*>/gu, '').trim(),
  );

function intervals(comparison: HandComparison): { figures: string[]; notes: string[] } {
  const html = markup(createElement(PostHandComparison, { comparison, bigBlind: 2 }));
  const figures = textOf(html, 'prl-metric__interval');
  const notes = textOf(html, 'prl-uncertainty__interval').map((sentence) =>
    sentence.replace(/^\d+% confidence interval: (.*)\.$/u, '$1'),
  );
  assert.ok(figures.length > 0, 'no equity figure carried an interval');
  return { figures, notes };
}

describe('the hand review prints each interval at one precision', () => {
  it('the figure beside the equity and the note under it agree, as the demo hand shows them', () => {
    const { figures, notes } = intervals(demoHandComparison());
    assert.deepEqual(figures, notes);
    for (const figure of figures) assert.match(figure, /^± \d+\.\d{2} points?$/u);
  });

  it('an unrounded half-width reads the same in both places', () => {
    const { figures, notes } = intervals(withHalfWidth(0.870472729869626));
    assert.deepEqual(new Set([...figures, ...notes]), new Set(['± 0.87 points']));
  });
});
