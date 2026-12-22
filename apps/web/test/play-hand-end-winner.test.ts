/**
 * On a short laptop the hand's winner can sit under the header, so the band's shown hands say who won which
 * pot, and the band says what the hand did for the reader. Every line is typed by hand.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { redactFor } from '@prl/poker-engine';
import { createElement, type ReactElement } from 'react';
import {
  bet,
  call,
  check,
  deal,
  fold,
  play,
  raise,
  stackedDeck,
} from '../../../packages/poker-engine/test/helpers.ts';
import { eachPlayedHand } from '../../../packages/poker-engine/test/properties/generate.ts';
import type { TableState } from '../src/lib/use-live-table.ts';
import { importPage, markup } from './page-render.ts';

const { TableStage } = await importPage<{
  TableStage: (props: {
    status: 'complete';
    view: TableState['view'];
    report: null;
    reviewHref?: string;
    summary?: readonly string[];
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
/** The result, said once: in the bar, beside what to do next. */
const said = (html: string): string =>
  /<p[^>]*class="prl-action-bar__idle[^"]*"[^>]*>([\s\S]*?)<\/p>/u.exec(html)?.[1] ?? '';
const captions = (html: string): readonly string[] =>
  [...glance(html).matchAll(/<figcaption[^>]*>([^<]*)<\/figcaption>/gu)].map((m) => m[1] ?? '');
const felt = (html: string): string =>
  /<div class="prl-pot">.*?aria-live="polite"[^>]*>Pot paid out: ([\d,]+) units?</u.exec(html)?.[1] ?? '';
const band = (html: string): string =>
  /Pot paid out<\/span> <strong>([^<]*)<\/strong>/u.exec(html)?.[1] ?? '';
const BOARD = '7h 2c 9s 4d 3h';
/** Three-handed from the button at seat 0: aces all in for 50, then a raise to 100 and a call. */
const threeWayAllIn = (hole: Readonly<Record<number, string>>, viewerSeat: number): TableState['view'] => {
  const deck = stackedDeck(hole, [1, 2, 0], BOARD);
  const { state } = deal({ stacks: [50, 100, 100], fixedDeck: deck });
  return redactFor(play(state, [raise(0, 50), raise(1, 100), call(2)]), { viewerSeat });
};

it('names the showdown winner in the band once, with the pot paid out', () => {
  const deck = stackedDeck({ 0: 'AhAd', 1: 'KsKc' }, [1, 0], 'Qh 8s 2c 4d 9h');
  const { state } = deal({ stacks: [100, 100], fixedDeck: deck });
  const view = redactFor(play(state, [raise(0, 100), call(1)]), { viewerSeat: 1 });
  const html = finished(view, '/review/hand-7');
  assert.deepEqual(captions(html), ['Board', 'Seat 1 won', 'You']);
  assert.match(said(html), /^You lost 100 units\. You had a pair of kings\. Seat 1 had a pair of aces\.$/u);
  assert.equal(html.split('You lost 100 units').length, 2, 'the result is said once');
  assert.match(coach(html), /<p class="prl-play__coach-review-note">Find the review below the table\.<\/p>/u);
  const reviewLink = /<a\b[^>]*href="\/review\/hand-7"[^>]*>Review this hand<\/a>/gu;
  assert.match(coach(html), reviewLink, 'the phone sheet has its own link to the hand review');
  assert.equal([...html.matchAll(reviewLink)].length, 2, 'the band still links to the same review');
});

it('says the reader won in their own words', () => {
  const deck = stackedDeck({ 0: 'AhAd', 1: 'KsKc' }, [1, 0], 'Qh 8s 2c 4d 9h');
  const { state } = deal({ stacks: [100, 100], fixedDeck: deck });
  const view = redactFor(play(state, [raise(0, 100), call(1)]), { viewerSeat: 0 });
  const html = finished(view);
  assert.deepEqual(captions(html), ['Board', 'You won', 'Opponent']);
  assert.match(said(html), /^You won 100 units\. You had a pair of aces\. Opponent had a pair of kings\.$/u);
});

it('says a pot was split, and marks both seats', () => {
  const deck = stackedDeck({ 0: '2h3d', 1: '2s3c' }, [1, 0], 'Ah Kd Qc Js Th');
  const { state } = deal({ stacks: [100, 100], fixedDeck: deck });
  const view = redactFor(
    play(state, [call(0), check(1), check(1), check(0), check(1), check(0), check(1), check(0)]),
    {
      viewerSeat: 0,
    },
  );
  const html = finished(view);
  assert.deepEqual(captions(html), ['Board', 'You split the pot', 'Opponent split the pot']);
  assert.match(said(html), /^The pot was split\. You got your units back\.$/u);
});

it('gives the odd chip of a split to the seat that got it', () => {
  const deck = stackedDeck({ 0: '2h 3d', 1: '4c 5d', 2: '2s 3c' }, [1, 2, 0], 'Ah Kd Qc Js Th');
  const { state } = deal({ stacks: [100, 100, 100], fixedDeck: deck });
  const checks = [check(2), check(0)];
  const settled = play(state, [call(0), fold(1), check(2), ...checks, ...checks, ...checks]);
  const html = finished(redactFor(settled, { viewerSeat: 0 }));
  assert.match(said(html), /^The pot was split\. You got your units back\.$/u);
  assert.match(
    said(finished(redactFor(settled, { viewerSeat: 2 }))),
    /^The pot was split\. You got 1 unit more than you put in\.$/u,
  );
  assert.equal(felt(html), '5');
  assert.equal(band(html), '5');
});

it('excludes the small blind’s returned excess when a shorter big blind wins', () => {
  const { state } = deal({ stacks: [500, 500, 3], config: { smallBlind: 5, bigBlind: 10 } });
  const view = redactFor(play(state, [fold(0), fold(1)]), { viewerSeat: 1 });
  const html = finished(view);
  assert.equal(view.potTotal, 8);
  assert.match(said(html), /^You folded before the flop\. This hand cost you 3 units\.$/u);
  assert.deepEqual({ felt: felt(html), band: band(html) }, { felt: '6', band: '6' });
});

it('matches the felt’s payout to the band’s across seeded engine hands', () => {
  let settled = 0;
  let withReturns = 0;
  let withSidePots = 0;
  eachPlayedHand(({ seed, states }) => {
    const state = states.at(-1);
    if (state === undefined) return;
    assert.ok(state.result, `seed ${seed} did not settle`);
    const view = redactFor(state, { viewerSeat: state.buttonSeat });
    const html = finished(view);
    assert.match(felt(html), /^[\d,]+$/u, `seed ${seed} has no payout on the felt`);
    assert.equal(band(html), felt(html), `seed ${seed}`);
    settled += 1;
    if (view.potTotal > state.result.pots.reduce((sum, pot) => sum + pot.amount, 0)) withReturns += 1;
    if (state.result.pots.length > 1) withSidePots += 1;
  });
  assert.ok(
    settled >= 150 && withReturns > 0 && withSidePots > 0,
    'the seed range no longer covers both cases',
  );
});

it('tells a reader who folded what it cost, beside the pot the felt says was paid out', () => {
  const { state } = deal({ stacks: [100, 100, 100] });
  const settled = play(state, [raise(0, 30), fold(1), fold(2)]);
  const view = redactFor(settled, { viewerSeat: 1 });
  const html = finished(view);
  assert.equal(glance(html).includes('figcaption'), false, 'a fold-out shows no hands');
  // A one-seat main pot is never given back, so this matches the felt's "Pot paid out" figure.
  assert.match(html, /Pot paid out<\/span> <strong>33<\/strong>/u);
  assert.match(said(html), /^You folded before the flop\. This hand cost you 1 unit\.$/u);
});

it('gives each pot its own winner when different seats win the main and the side pot (REGRESSION)', () => {
  const html = finished(threeWayAllIn({ 0: 'Ah Ad', 1: 'Ks Kc', 2: 'Qs Qc' }, 2));
  assert.deepEqual(captions(html), ['Board', 'Seat 1 won the main pot', 'Opponent won side pot 1', 'You']);
  assert.match(said(html), /^You lost 100 units\. You had a pair of queens\.$/u);
  assert.equal(felt(html), '250', 'the two pots add up to what the felt says was paid out');
});

it('keeps a main pot won outright apart from a split side pot (REGRESSION)', () => {
  const html = finished(threeWayAllIn({ 0: 'Ah Ad', 1: 'Ks Qs', 2: 'Kc Qd' }, 2));
  assert.deepEqual(captions(html), [
    'Board',
    'Seat 1 won the main pot',
    'Opponent split side pot 1',
    'You split side pot 1',
  ]);
  assert.match(
    said(html),
    /^Seat 1 had the better hand: a pair of aces\. You split part of the pot\. You got 50 units less than you put in\.$/u,
  );
});

it('marks only the showdown winner, though a loser took a folded rival’s side pot (REGRESSION)', () => {
  const deck = stackedDeck({ 0: 'Ks Kc', 1: 'Ah Ad', 2: '7c 2d' }, [1, 2, 0], 'Qh 8s 3c 4d 9h');
  const { state } = deal({ stacks: [200, 50, 200], fixedDeck: deck });
  const settled = play(state, [raise(0, 100), call(1), call(2), check(2), bet(0, 50), fold(2)]);
  const html = finished(redactFor(settled, { viewerSeat: 1 }));
  // The kings lost to the aces: no word on them, as no ring is drawn on them.
  assert.deepEqual(captions(html), ['Board', 'Seat 1', 'You won']);
  assert.match(said(html), /^You won 100 units\. You had a pair of aces\. Seat 1 had a pair of kings\.$/u);
  assert.equal(felt(html), '200');
  assert.match(html, /Main pot 150 units, plus the side pot below\./u);
  assert.match(html, /side pot 1, <\/span><span class="prl-pot__side-amount">50 units<\/span>/u);
});

it('never names a covering stack paid back its own uncalled bet (REGRESSION)', () => {
  const deck = stackedDeck({ 0: 'Ks Kc', 1: 'Ah Ad' }, [1, 0], BOARD);
  const { state } = deal({ stacks: [300, 100], fixedDeck: deck });
  const view = redactFor(play(state, [raise(0, 300), call(1)]), { viewerSeat: 0 });
  assert.equal(view.potTotal, 400, 'the covering stack’s 200 is still in the pot total');
  const html = finished(view);
  assert.deepEqual(captions(html), ['Board', 'You', 'Opponent won']);
  assert.match(said(html), /^You lost 100 units\. You had a pair of kings\. Opponent had a pair of aces\.$/u);
  assert.equal(felt(html), '200', 'the felt’s figure is not the pot total');
});

it('names one seat once for each pot it won (REGRESSION)', () => {
  const deck = stackedDeck({ 0: 'Ks Kc', 1: 'Ah Ad', 2: 'Qs Qc' }, [1, 2, 0], BOARD);
  const { state } = deal({ stacks: [100, 500, 500], fixedDeck: deck });
  const view = redactFor(play(state, [raise(0, 100), raise(1, 500), call(2)]), { viewerSeat: 1 });
  const html = finished(view);
  assert.deepEqual(captions(html), ['Board', 'Seat 1', 'You won the main pot and side pot 1', 'Third']);
  assert.match(said(html), /^You won 600 units\. You had a pair of aces\.$/u);
});

it('lists the pots one by one only when there are several, and always keeps the word on luck', () => {
  const LINE = 'Seat 1 wins 200 from the pot.';
  const ended = (view: TableState['view']): string =>
    markup(createElement(TableStage, { status: 'complete', view, report: null, summary: [LINE] }));
  const deck = stackedDeck({ 0: 'AhAd', 1: 'KsKc' }, [1, 0], 'Qh 8s 2c 4d 9h');
  const { state } = deal({ stacks: [300, 100], fixedDeck: deck });
  const single = ended(redactFor(play(state, [raise(0, 300), call(1)]), { viewerSeat: 1 }));
  assert.doesNotMatch(single, /How the hand ended|Seat 1 wins/u);
  const several = ended(threeWayAllIn({ 0: 'Ah Ad', 1: 'Ks Kc', 2: 'Qs Qc' }, 2));
  assert.match(several, /How the hand ended/u);
  assert.ok(several.includes(LINE));
  const watching = ended(redactFor(play(state, [raise(0, 300), call(1)]), { viewerSeat: null }));
  assert.ok(watching.includes(LINE), 'a watcher has no sentence, so the list stays');
  for (const html of [single, several, watching]) assert.match(html, /One result says little/u);
});
