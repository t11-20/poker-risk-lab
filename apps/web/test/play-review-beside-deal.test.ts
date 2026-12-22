/**
 * At the end of a hand the review, where the useful feedback is, was a small link at the foot of the
 * result card while Deal was the band's only button. The band now offers both, the review first.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { redactFor } from '@prl/poker-engine';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { call, deal, play, raise } from '../../../packages/poker-engine/test/helpers.ts';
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
    dealNext?: { onDeal: () => void };
  }) => ReactElement;
}>('../src/components/TableStage.tsx');

const REVIEW = '/review/hand-7';
const reviewButton = [
  `<a class="prl-btn prl-btn--secondary prl-btn--md prl-play__band-review" href="${REVIEW}">`,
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
  const html = finished({ reviewHref: REVIEW, dealNext: { onDeal: () => undefined } });
  const action = idleAction(html);
  assert.ok(action.startsWith(`<div class="prl-btn-row">${reviewButton}<button`), action);
  assert.match(action, /<button[^>]*>Deal the next hand<\/button>/u);
  // play.css uses the two classes to keep only the active review link visible.
  const links = [...html.matchAll(new RegExp(`<a class="([^"]*)" href="${REVIEW}">`, 'gu'))].map(
    ([, classes = '']) => classes.split(' '),
  );
  assert.equal(
    links.filter((classes) => !classes.includes('prl-play__coach-review')).length,
    1,
    'band links',
  );
  assert.equal(links.length, 2, 'review links on the finished stage');
  assert.equal(links.filter((classes) => classes.includes('prl-play__band-review')).length, 1);
  assert.doesNotMatch(html, /Hand over: review it/u);
  const handOver = /<p class="prl-label">Hand over<\/p><a [^>]*>Review this hand<\/a>/u;
  const railNote = /<p class="prl-play__coach-review-note">Find the review below the table\.<\/p>/u;
  assert.match(html, new RegExp(handOver.source + railNote.source, 'u'));
});

it('puts the settled board and pot after the result and the next action', () => {
  const { state } = deal({ stacks: [100, 100] });
  const view = redactFor(play(state, [raise(0, 100), call(1)]), { viewerSeat: 0 });
  const winner = view.result?.showdowns.find(({ seat }) => seat === view.result?.awards[0]?.seat);
  assert.ok(winner);
  const html = finished({
    view,
    reviewHref: REVIEW,
    seatNames: { 1: 'Opponent' },
    highlightedCards: winner.bestFive,
  });
  const glance = html.indexOf('class="prl-play__showdown"');
  const sentence = html.indexOf('You ');
  const review = html.indexOf('prl-play__band-review');
  assert.ok(sentence >= 0 && review > sentence && glance > review, 'sentence, then buttons, then cards');
  const context = html.slice(glance, html.indexOf('class="prl-play__coach"', glance));
  assert.match(context, /Pot paid out.*>200<\/strong>/u);
  assert.match(context, />Board<\/figcaption>/u);
  assert.match(context, />You<\/figcaption>/u);
  assert.match(context, />Opponent won<\/figcaption>/u);
  assert.equal(context.match(/prl-card--highlighted/gu)?.length, 5);
});

it('pays out only the contested pot when an all-in is called for less', () => {
  const { state } = deal({ stacks: [300, 100] });
  const view = redactFor(play(state, [raise(0, 300), call(1)]), { viewerSeat: 0 });
  const contested = (view.result?.pots ?? [])
    .filter(({ eligibleSeats }) => eligibleSeats.length > 1)
    .reduce((sum, { amount }) => sum + amount, 0);
  assert.ok(contested > 0 && contested < view.potTotal, 'no bet went back uncalled: not the case');
  const html = finished({ view, seatNames: { 1: 'Opponent' } });
  assert.match(html, new RegExp(`Pot paid out</span> <strong>${String(contested)}</strong>`, 'u'));
});

it('offers the review beside a seat offer too, for a reader who stood up', () => {
  const seat = createElement('button', { type: 'button' }, 'Take seat 3');
  const action = idleAction(finished({ reviewHref: REVIEW, idleAction: seat }));
  assert.equal(action, `<div class="prl-btn-row">${reviewButton}<button type="button">Take seat 3</button>`);
});

it('offers Deal alone where there is no review to open', () => {
  const action = idleAction(finished({ dealNext: { onDeal: () => undefined } }));
  assert.match(action, /^<button[^>]*>Deal the next hand<\/button>$/u);
});

it('leaves the street line and the stack readout to the running hand, not its result', () => {
  const view = redactFor(play(deal({ stacks: [100, 100] }).state, [raise(0, 20)]), { viewerSeat: 1 });
  const running = markup(createElement(TableStage, { status: 'ready', view, report: null }));
  const html = finished({ view, dealNext: { onDeal: () => undefined } });
  for (const block of ['class="prl-play__street"', 'class="prl-play__hud"']) {
    assert.ok(running.includes(block), `the running hand has no ${block}`);
    assert.ok(!html.includes(block), `the finished hand still draws ${block}`);
  }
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
  const html = finished({ reviewHref: REVIEW, dealNext: { onDeal: () => undefined } });
  const result = card(html);
  assert.match(result, /The hand’s review checks each decision\./u);
  assert.ok(!result.includes(`href="${REVIEW}"`), result);
});
