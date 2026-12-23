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

/** The reader's decisions in hand 0042, whose blinds are 10 and 20, so the rule's allowance is 5 units. */
const OWN = [0, 4, 6, 8] as const;

type Row = readonly [action: ActionCandidate['action'], ev: number, to?: number, folds?: number];
interface Spot {
  readonly action: string;
  readonly to?: number;
  readonly rows: readonly Row[];
  readonly guide?: true;
  readonly automatic?: true;
}

const flop = REVIEW_HAND_SHOWDOWN.decisions[4]?.analysis as CoachReport;

function reportOf({ rows, guide }: Spot): CoachReport {
  const { basis: _basis, sizeRange: _range, ...suggestion } = flop.suggestion;
  return {
    ...flop,
    candidates: rows.map(([action, ev, to, folds]) => ({
      action,
      ev,
      cost: 10,
      derivation: 'test row',
      ...(to === undefined ? {} : { to }),
      ...(folds === undefined ? {} : { foldEquityAssumed: folds }),
    })),
    suggestion: { ...suggestion, action: 'fold', ...(guide ? { basis: 'starting-guide' as const } : {}) },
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
      analysis: reportOf(spot),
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
    assert.deepEqual(worthALook(replayOf(call(-10), fine, call(-269.7), call(-1348.46))), {
      index: 8,
      sentence: 'Decision 4 is worth a look: folding was ahead by 1,348.5 units.',
    });
    assert.equal(worthALook(replayOf(call(-10), call(-300), call(-269.7), fine))?.index, 4);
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

  it('says nothing inside the rule’s allowance, and speaks just past it', () => {
    assert.equal(worthALook(replayOf(call(-5), null, null, null)), null);
    assert.equal(worthALook(replayOf(call(-5.1), null, null, null))?.index, 0);
  });

  it('says nothing about folding for free when checking was worth no more', () => {
    const level = (ev: number): Spot => ({
      action: 'fold',
      rows: [
        ['check', ev],
        ['fold', 0],
      ],
    });
    assert.equal(worthALook(replayOf(level(0), level(4), null, null)), null);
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

  it('says nothing when the blind is unknown, since the allowance is a share of it', () => {
    const replay = replayOf(call(-300), null, null, null);
    const steps = replay.steps.map((step) => ({
      ...step,
      view: { ...step.view, config: { ...step.view.config, bigBlind: 0 } },
    }));
    assert.equal(worthALook({ steps }), null);
  });

  it('judges the decision and not the result', () => {
    const won = handOf([fine, call(-120), fine, fine]);
    const lost = { ...won, hand: { ...won.hand, heroNet: -765 } };
    assert.ok((won.hand.heroNet ?? 0) > 0, 'hand 0042 is a win');
    assert.equal(worthALook(buildHandReplay(won))?.index, 4);
    assert.deepEqual(worthALook(buildHandReplay(lost)), worthALook(buildHandReplay(won)));
    const lostWell = { ...REVIEW_HAND_SHOWDOWN, hand: { ...REVIEW_HAND_SHOWDOWN.hand, heroNet: -765 } };
    assert.equal(worthALook(buildHandReplay(lostWell)), null);
  });

  it('says nothing on either bundled sample, whose every priced decision stands', () => {
    for (const review of [REVIEW_HAND_SHOWDOWN, REVIEW_HAND_FOLDED]) {
      assert.equal(worthALook(buildHandReplay(review)), null, review.hand.id);
    }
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
  const review = handOf([call(-10), fine, call(-1269.74), fine]);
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
    assert.equal(pointer(render(REVIEW_HAND_SHOWDOWN)), '');
  });
});
