/**
 * On a short laptop the hand's winner can sit under the header, so the band's shown hands and the Coach
 * card say who won and what the pot paid out.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { redactFor } from '@prl/poker-engine';
import { createElement, type ReactElement } from 'react';
import {
  call,
  check,
  deal,
  fold,
  play,
  raise,
  stackedDeck,
} from '../../../packages/poker-engine/test/helpers.ts';
import { nameList, potWinners } from '../src/lib/hand-winners.ts';
import type { TableState } from '../src/lib/use-live-table.ts';
import { importPage, markup } from './page-render.ts';

const { TableStage } = await importPage<{
  TableStage: (props: {
    status: 'complete';
    view: TableState['view'];
    report: null;
    reviewHref?: string;
    seatNames?: Readonly<Record<number, string>>;
  }) => ReactElement;
}>('../src/components/TableStage.tsx');

const finished = (view: TableState['view'], reviewHref?: string): string =>
  markup(
    createElement(TableStage, {
      status: 'complete',
      view,
      report: null,
      seatNames: { 1: 'Opponent', 2: 'Third' },
      ...(reviewHref === undefined ? {} : { reviewHref }),
    }),
  );
const glance = (html: string): string =>
  /class="prl-play__showdown">([\s\S]*?)<\/div><\/div>/u.exec(html)?.[1] ?? '';
const coach = (html: string): string =>
  /<p class="prl-label">Hand over<\/p>([\s\S]*?)<\/div>/u.exec(html)?.[1] ?? '';
const captions = (html: string): readonly string[] =>
  [...glance(html).matchAll(/<figcaption[^>]*>([^<]*)<\/figcaption>/gu)].map((m) => m[1] ?? '');

it('names the showdown winner in the band and in the Coach card, with the pot paid out', () => {
  const deck = stackedDeck({ 0: 'AhAd', 1: 'KsKc' }, [1, 0], 'Qh 8s 2c 4d 9h');
  const { state } = deal({ stacks: [100, 100], fixedDeck: deck });
  const view = redactFor(play(state, [raise(0, 100), call(1)]), { viewerSeat: 1 });
  const html = finished(view, '/review/hand-7');
  assert.deepEqual(captions(html), ['Board', 'Seat 1 — won', 'You']);
  assert.match(
    coach(html),
    /<p>Seat 1 won the pot — 200 units paid out.<\/p><p>Find the review below the table\.<\/p>/u,
  );
});

it('says the reader won in their own words', () => {
  const deck = stackedDeck({ 0: 'AhAd', 1: 'KsKc' }, [1, 0], 'Qh 8s 2c 4d 9h');
  const { state } = deal({ stacks: [100, 100], fixedDeck: deck });
  const view = redactFor(play(state, [raise(0, 100), call(1)]), { viewerSeat: 0 });
  const html = finished(view);
  assert.deepEqual(captions(html), ['Board', 'You — won', 'Opponent']);
  assert.match(coach(html), /<p>You won the pot — 200 units paid out\.<\/p><p>Nothing left/u);
});

it('names both seats of a split pot', () => {
  const deck = stackedDeck({ 0: '2h3d', 1: '2s3c' }, [1, 0], 'Ah Kd Qc Js Th');
  const { state } = deal({ stacks: [100, 100], fixedDeck: deck });
  const view = redactFor(
    play(state, [call(0), check(1), check(1), check(0), check(1), check(0), check(1), check(0)]),
    {
      viewerSeat: 0,
    },
  );
  assert.deepEqual(potWinners(view.result), [0, 1]);
  const html = finished(view);
  assert.deepEqual(captions(html), ['Board', 'You — won', 'Opponent — won']);
  assert.match(coach(html), /<p>You and Opponent shared the pot — 4 units paid out.<\/p>/u);
});

it('names a fold-out winner with the pot the felt says was paid out', () => {
  const { state } = deal({ stacks: [100, 100, 100] });
  const settled = play(state, [raise(0, 30), fold(1), fold(2)]);
  const view = redactFor(settled, { viewerSeat: 1 });
  assert.deepEqual(potWinners(view.result), [0]);
  const html = finished(view);
  assert.equal(glance(html).includes('figcaption'), false, 'a fold-out shows no hands');
  // A one-seat main pot is never given back, so this matches the felt's "Pot paid out" figure.
  assert.match(html, /Pot paid out<\/span> <strong>33<\/strong>/u);
  assert.match(coach(html), /<p>Seat 1 won the pot — 33 units paid out\.<\/p>/u);
});

it('lists three names the way a sentence does', () => {
  assert.equal(nameList(['A']), 'A');
  assert.equal(nameList(['A', 'B']), 'A and B');
  assert.equal(nameList(['A', 'B', 'C']), 'A, B and C');
  assert.deepEqual(potWinners(null), []);
});
