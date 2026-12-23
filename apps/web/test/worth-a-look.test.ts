/**
 * The decision a review points to. The reports are the bundled hand's own with rows swapped in, and the
 * last suite reads the figure back off the rendered panel, so the sentence cannot drift from it.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ActionCandidate, CoachReport, HandReviewDecision, HandReviewResponse } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { REVIEW_HAND_FOLDED, REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay, type HandReplay } from '../src/lib/hand-replay.ts';
import { worthALook } from '../src/lib/worth-a-look.ts';
import { importPage, markup } from './page-render.ts';

/** The reader's decisions in hand 0042, whose blinds are 10 and 20, so half a big blind is 10 units. */
const OWN = [0, 4, 6, 8] as const;

type Row = readonly [action: ActionCandidate['action'], ev: number, to?: number, folds?: number];
interface Spot {
  readonly action: string;
  readonly to?: number;
  readonly rows: readonly Row[];
  readonly guide?: true;
  readonly automatic?: true;
  readonly confidence?: CoachReport['suggestion']['confidence'];
  /** The sizes the panel suggests, when more than the one. */
  readonly range?: { readonly min: number; readonly max: number };
}

const flop = REVIEW_HAND_SHOWDOWN.decisions[4]?.analysis as CoachReport;

/** The suggestion follows the rows as the Coach's does: the highest that does not count on folds. */
function reportOf({ rows, guide, confidence, range }: Spot, street: CoachReport['street']): CoachReport {
  const { basis: _basis, sizeRange: _range, ...suggestion } = flop.suggestion;
  const candidates = rows.map(([action, ev, to, folds]) => ({
    action,
    ev,
    cost: 10,
    derivation: 'test row',
    ...(to === undefined ? {} : { to }),
    ...(folds === undefined ? {} : { foldEquityAssumed: folds }),
  }));
  const measured = candidates.filter((row) => row.foldEquityAssumed === undefined);
  const best = measured.reduce((high, row) => (row.ev > high.ev ? row : high));
  const sizeRange = range ?? (best.to === undefined ? undefined : { min: best.to, max: best.to });
  return {
    ...flop,
    street,
    candidates,
    suggestion: {
      ...suggestion,
      action: best.action,
      confidence: confidence ?? 'reasonable',
      ...(sizeRange === undefined ? {} : { sizeRange }),
      ...(guide ? { basis: 'starting-guide' as const } : {}),
    },
  };
}

/** Hand 0042 with the reader's four decisions replaced; `null` leaves one with no analysis. */
function handOf(spots: readonly (Spot | null)[]): HandReviewResponse {
  const decisions = REVIEW_HAND_SHOWDOWN.decisions.map((decision, index): HandReviewDecision => {
    const at = OWN.indexOf(index as (typeof OWN)[number]);
    if (at < 0) return decision;
    const spot = spots[at] ?? null;
    if (spot === null) return { ...decision, analysis: null };
    return {
      ...decision,
      action: spot.action,
      to: spot.to ?? null,
      wasAutomatic: spot.automatic === true,
      analysis: reportOf(spot, decision.street as CoachReport['street']),
    };
  });
  return { ...REVIEW_HAND_SHOWDOWN, decisions };
}

const replayOf = (...spots: readonly (Spot | null)[]): HandReplay => buildHandReplay(handOf(spots));
const call = (ev: number): Spot => ({
  action: 'call',
  rows: [
    ['fold', 0],
    ['call', ev],
  ],
});
const fine = call(40);

describe('the decision worth a look', () => {
  it('reads the spots it expects, so a silence below is not an empty hand', () => {
    const replay = replayOf(fine, fine, fine, fine);
    assert.deepEqual(
      replay.steps.filter((step) => step.isViewerDecision).map((step) => step.index),
      [...OWN],
    );
    assert.equal(replay.steps[0]?.view.config.bigBlind, 20);
  });

  it('is the one furthest behind, counted among the reader’s own', () => {
    assert.deepEqual(worthALook(replayOf(call(-20), fine, call(-269.7), call(-1348.46))), {
      index: 8,
      sentence: 'Decision 4 is worth a look: folding was ahead by 1,348.5 units.',
    });
    assert.equal(worthALook(replayOf(call(-20), call(-300), call(-269.7), fine))?.index, 4);
  });

  it('is the earlier of two level ones', () => {
    assert.equal(worthALook(replayOf(fine, call(-50), call(-50), fine))?.index, 4);
  });

  it('names what a fold gave up, leaving out rows that count on folds', () => {
    const fold: Spot = {
      action: 'fold',
      rows: [
        ['fold', 0],
        ['call', 80.04],
        ['raise', 200, 90, 0.4],
      ],
    };
    assert.equal(
      worthALook(replayOf(fold, null, null, null))?.sentence,
      'Decision 1 is worth a look: calling was ahead by 80.0 units.',
    );
  });

  it('says nothing when every decision stands', () => {
    assert.equal(worthALook(replayOf(fine, fine, fine, fine)), null);
  });

  it('names the free check a bet gave up, not the fold nobody had to make (REGRESSION)', () => {
    // Measured against folding, this read "folding was ahead by 30.8 units" above a panel saying to check.
    const bet: Spot = {
      action: 'bet',
      to: 200,
      rows: [
        ['check', 77],
        ['fold', 0],
        ['bet', 23.1, 100],
        ['bet', -30.8, 200],
      ],
    };
    assert.equal(
      worthALook(replayOf(bet, null, null, null))?.sentence,
      'Decision 1 is worth a look: checking was ahead by 107.8 units.',
    );
  });

  it('names the size of a bet or raise the panel suggests, and an all-in as one', () => {
    const sized = (action: 'bet' | 'raise', to: number): string | undefined => {
      const spot: Spot = { ...fine, rows: [...fine.rows, [action, 90, to]] };
      return worthALook(replayOf(spot, null, null, null))?.sentence;
    };
    assert.equal(sized('bet', 1200), 'Decision 1 is worth a look: betting 1,200 was ahead by 50.0 units.');
    assert.equal(sized('raise', 90), 'Decision 1 is worth a look: raising to 90 was ahead by 50.0 units.');
    assert.equal(
      worthALook(buildHandReplay(REVIEW_HAND_SHOWDOWN))?.sentence,
      'Decision 4 is worth a look: raising to 745, all in, was ahead by 127.1 units.',
    );
  });

  it('says nothing within half a big blind, and speaks just past it', () => {
    assert.equal(worthALook(replayOf(call(-10), null, null, null)), null);
    assert.equal(worthALook(replayOf(call(-10.1), null, null, null))?.index, 0);
  });

  it('says nothing about a size the panel itself suggests', () => {
    const raised = (to: number): Spot => ({
      action: 'raise',
      to,
      rows: [
        ['fold', 0],
        ['raise', 60, 80],
        ['raise', 75, 120],
        ['raise', 60, 200],
      ],
      range: { min: 80, max: 120 },
    });
    assert.equal(worthALook(replayOf(raised(80), null, null, null)), null);
    assert.equal(worthALook(replayOf(raised(200), null, null, null))?.index, 0);
  });

  it('still names a fold far behind two lines that are close to each other (REGRESSION)', () => {
    // The Coach calls this reading low, because checking and betting 20 are 1.2 units apart.
    const folded: Spot = {
      action: 'fold',
      rows: [
        ['check', 97.3],
        ['bet', 96.1, 20],
        ['fold', 0],
      ],
      confidence: 'low',
    };
    assert.equal(
      worthALook(replayOf(null, folded, null, null))?.sentence,
      'Decision 2 is worth a look: checking was ahead by 97.3 units.',
    );
  });

  it('still names a shove far behind a fold and a call that are close (REGRESSION)', () => {
    const shoved: Spot = {
      action: 'raise',
      to: 1430,
      rows: [
        ['fold', 0],
        ['call', -2.5],
        ['raise', -604.6, 1430],
      ],
      confidence: 'low',
    };
    assert.equal(
      worthALook(replayOf(null, shoved, null, null))?.sentence,
      'Decision 2 is worth a look: folding was ahead by 604.6 units.',
    );
  });

  it('says nothing where the report doubts its own figures', () => {
    // A call others may still join, and any low reading before the flop, whose share ignores later bets.
    const low = (spot: Spot): Spot => ({ ...spot, confidence: 'low' });
    const missed: Spot = { action: 'fold', rows: call(300).rows };
    assert.equal(worthALook(replayOf(null, low(call(-300)), null, null)), null, 'a call');
    assert.equal(worthALook(replayOf(low(missed), null, null, null)), null, 'before the flop');
    assert.equal(worthALook(replayOf(null, low(missed), null, null))?.index, 4);
    assert.equal(worthALook(replayOf(null, { ...call(-300), confidence: 'moderate' }, null, null))?.index, 4);
  });

  it('says nothing about folding for free when checking was worth no more', () => {
    const level = (ev: number): Spot => ({
      action: 'fold',
      rows: [
        ['check', ev],
        ['fold', 0],
      ],
    });
    assert.equal(worthALook(replayOf(level(0), level(10), null, null)), null);
    assert.equal(worthALook(replayOf(level(0), level(30), null, null))?.index, 4);
  });

  it('never points where there is no figure to stand on', () => {
    const guide: Spot = { ...call(-300), guide: true };
    const unpriced: Spot = {
      action: 'raise',
      to: 77,
      rows: [
        ['fold', 0],
        ['raise', -300, 90],
      ],
    };
    const unsized: Spot = { action: 'raise', rows: unpriced.rows };
    assert.equal(worthALook(replayOf(guide, null, null, null)), null, 'read from the starting guide');
    assert.equal(worthALook(replayOf(unpriced, null, null, null)), null, 'a size nobody priced');
    assert.equal(worthALook(replayOf(unsized, null, null, null)), null, 'a raise with no size');
    assert.equal(worthALook(replayOf(null, null, null, null)), null, 'no analysis');
    assert.equal(worthALook(replayOf({ ...unpriced, to: 90 }, null, null, null))?.index, 0);
  });

  it('leaves out an action the server took when the clock ran out', () => {
    assert.equal(worthALook(replayOf({ ...call(-300), automatic: true }, null, null, null)), null);
  });

  it('says nothing when the big blind was all in from posting, since it may have posted less', () => {
    // Read as the blind, those 4 units would make half a blind 2, and a 9-unit gap worth a look.
    const review = handOf([call(-9), call(-300), null, null]);
    const posting = (stack: number, amount: number): HandReplay =>
      buildHandReplay({
        ...review,
        seats: review.seats.map((seat) => (seat.seat === 2 ? { ...seat, startingStack: stack } : seat)),
        forcedBets: [0, 10, amount].map((posted, seat) => ({ seat, amount: posted })),
      });
    assert.equal(posting(4, 4).bigBlind, null);
    assert.equal(worthALook(posting(4, 4)), null);
    assert.equal(posting(1000, 20).bigBlind, 20);
    assert.equal(worthALook(posting(1000, 20))?.index, 4);
  });

  it('says nothing when the review sends no posts and they can only be estimated', () => {
    const { forcedBets: _posts, ...review } = handOf([call(-300), null, null, null]);
    const split = review.seats.map((seat) => ({ ...seat, net: 5 }));
    assert.equal(buildHandReplay({ ...review, seats: split }).forcedBetsApproximate, true);
    assert.equal(worthALook(buildHandReplay({ ...review, seats: split })), null);
  });

  it('judges the decision and not the result', () => {
    const won = handOf([fine, call(-120), fine, fine]);
    const lost = { ...won, hand: { ...won.hand, heroNet: -765 } };
    assert.ok((won.hand.heroNet ?? 0) > 0, 'hand 0042 is a win');
    assert.equal(worthALook(buildHandReplay(won))?.index, 4);
    assert.deepEqual(worthALook(buildHandReplay(lost)), worthALook(buildHandReplay(won)));
    const playedWell = handOf([fine, fine, fine, fine]);
    const lostWell = { ...playedWell, hand: { ...playedWell.hand, heroNet: -765 } };
    assert.equal(worthALook(buildHandReplay(lostWell)), null);
  });

  it('speaks on the sample every browser gate opens, and not on the one the starting guide reads', () => {
    assert.equal(worthALook(buildHandReplay(REVIEW_HAND_SHOWDOWN))?.index, 8);
    assert.equal(worthALook(buildHandReplay(REVIEW_HAND_FOLDED)), null);
  });
});

describe('the replay’s pointer', async () => {
  const { HandReplay: Replay } = await importPage<{
    HandReplay: (props: {
      review: HandReviewResponse;
      replay: HandReplay;
      initialStepIndex?: number;
    }) => ReactElement;
  }>('../src/components/HandReplay.tsx');
  const render = (review: HandReviewResponse, at?: number): string =>
    markup(
      createElement(Replay, {
        review,
        replay: buildHandReplay(review),
        ...(at === undefined ? {} : { initialStepIndex: at }),
      }),
    );
  const review = handOf([call(-20), fine, call(-1269.74), fine]);
  const pointer = (html: string): string =>
    /<div class="prl-replay__worth">.*?<\/div>/u.exec(html)?.[0] ?? '';

  it('opens on the first decision with the button beside the stepper, above the table', () => {
    const html = render(review);
    assert.match(html, /<span class="prl-replay__position-value">1 \/ 4<\/span>/u);
    assert.match(pointer(html), />Go to it<\/button>/u);
    const at = html.indexOf('class="prl-replay__worth"');
    assert.ok(html.indexOf('class="prl-replay__transport"') < at);
    assert.ok(at < html.indexOf('class="prl-replay__stage"'));
  });

  it('drops the button and says so on that decision, whose table prints the same figure', () => {
    const html = render(review, 6);
    assert.doesNotMatch(pointer(html), /<button/u);
    assert.match(pointer(html), /You are on it/u);
    const said = /ahead by ([\d,.]+) units/u.exec(pointer(html))?.[1];
    assert.equal(said, '1,269.7');
    assert.match(html, new RegExp(`class="prl-candidates__ev"[^>]*>-${said} units<`, 'u'));
  });

  it('is absent when nothing is worth a look', () => {
    assert.equal(pointer(render(handOf([fine, fine, fine, fine]))), '');
  });
});
