/**
 * At the end of a hand the review, where the useful feedback is, was a small link at the foot of the
 * result card while Deal was the band's only button. The band now offers both, the review first.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createElement, type ReactElement, type ReactNode } from 'react';
import type { TableState } from '../src/lib/use-live-table.ts';
import { importPage, markup } from './page-render.ts';

const { COMPLETED_HAND_VIEW } = await import('../src/fixtures/table.ts');
const { TableStage } = await importPage<{
  TableStage: (props: {
    status: 'complete' | 'ready';
    view: TableState['view'];
    report: null;
    reviewHref?: string;
    summary?: readonly string[];
    idleAction?: ReactNode;
    dealNext?: { onDeal: () => void; disabled: boolean };
  }) => ReactElement;
}>('../src/components/TableStage.tsx');

const REVIEW = '/review/hand-7';
const reviewButton = [
  `<a class="prl-btn prl-btn--secondary prl-btn--md" href="${REVIEW}">`,
  'Review this hand</a>',
].join('');
const idleAction = (html: string): string =>
  /<div class="prl-action-bar__idle-action">([\s\S]*?)<\/div><\/div>/u.exec(html)?.[1] ?? '';
const card = (html: string): string =>
  /How the hand ended<\/p>([\s\S]*?)<\/aside>|How the hand ended([\s\S]*?)<\/div><\/div>/u.exec(html)?.[0] ??
  '';

const finished = (extra: Record<string, unknown>): string =>
  markup(
    createElement(TableStage, {
      status: 'complete',
      view: COMPLETED_HAND_VIEW,
      report: null,
      summary: ['Ada won 120 units with two pair.'],
      ...extra,
    }),
  );

it('puts "Review this hand" before Deal in the band once the hand is complete', () => {
  const html = finished({ reviewHref: REVIEW, dealNext: { onDeal: () => undefined, disabled: false } });
  const action = idleAction(html);
  assert.ok(action.startsWith(`<div class="prl-btn-row">${reviewButton}<button`), action);
  assert.match(action, /<button[^>]*>Deal the next hand<\/button>/u);
});

it('offers the review beside a seat offer too, for a reader who stood up', () => {
  const seat = createElement('button', { type: 'button' }, 'Take seat 3');
  const action = idleAction(finished({ reviewHref: REVIEW, idleAction: seat }));
  assert.equal(action, `<div class="prl-btn-row">${reviewButton}<button type="button">Take seat 3</button>`);
});

it('offers Deal alone where there is no review to open', () => {
  const action = idleAction(finished({ dealNext: { onDeal: () => undefined, disabled: false } }));
  assert.match(action, /^<button[^>]*>Deal the next hand<\/button>$/u);
});

it('offers no review while the hand is still running', () => {
  const html = markup(
    createElement(TableStage, {
      status: 'ready',
      view: COMPLETED_HAND_VIEW,
      report: null,
      reviewHref: REVIEW,
    }),
  );
  assert.ok(!html.includes('Review this hand</a>'), idleAction(html));
});

it('leaves the result card its sentence, without a second link to the same review', () => {
  const html = finished({ reviewHref: REVIEW, dealNext: { onDeal: () => undefined, disabled: false } });
  const result = card(html);
  assert.match(result, /is where the useful feedback is\./u);
  assert.ok(!result.includes(`href="${REVIEW}"`), result);
});
