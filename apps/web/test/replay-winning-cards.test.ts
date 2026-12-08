/**
 * The replay's settled frame rings the winning hand's five cards, as the live table does at the end of
 * a hand. The expected cards are read off the fixture by hand, not computed by the code under test.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { REVIEW_HAND_FOLDED, REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
import { importPage, markup } from './page-render.ts';

interface ReplayProps {
  readonly review: HandReviewResponse;
  readonly replay: ReturnType<typeof buildHandReplay>;
  readonly initialStepIndex?: number;
}

const { HandReplay } = await importPage<{ HandReplay: (props: ReplayProps) => ReactElement }>(
  '../src/components/HandReplay.tsx',
);

const MARK = ', part of the winning hand';

/** The accessible names of every ringed card on the table at one step. */
function ringed(review: HandReviewResponse, at: (steps: number) => number): readonly string[] {
  const replay = buildHandReplay(review);
  const html = markup(
    createElement(HandReplay, { review, replay, initialStepIndex: at(replay.steps.length) }),
  );
  const table = /<section class="prl-table[\s\S]*?<\/section>/u.exec(html)?.[0] ?? '';
  assert.ok(table.includes('prl-card'), 'no cards on the table; a sweep of nothing is not a pass');
  return [...table.matchAll(/aria-label="([^"]*)"/gu)]
    .map((match) => match[1] ?? '')
    .filter((name) => name.endsWith(MARK))
    .map((name) => name.slice(0, -MARK.length))
    .sort();
}

const last = (steps: number): number => steps - 1;

describe('the replay’s settled frame', () => {
  it('rings the winner’s best five at a showdown (REGRESSION)', () => {
    // You hold 9h 8h on Ah 5h 2c 7d Kh: a heart flush, A-K-9-8-5. Quartile's A-K showed and lost.
    const names = ringed(REVIEW_HAND_SHOWDOWN, last);
    assert.equal(names.length, 5, names.join(' | '));
    for (const rank of ['ace', 'king', 'nine', 'eight', 'five']) {
      assert.ok(
        names.some((name) => name.toLowerCase().startsWith(rank) && name.toLowerCase().includes('heart')),
        `${rank} of hearts is not ringed: ${names.join(' | ')}`,
      );
    }
  });

  it('rings nothing in a hand won without a showdown', () => {
    assert.deepEqual(ringed(REVIEW_HAND_FOLDED, last), []);
  });

  it('rings nothing before the hand has settled', () => {
    assert.deepEqual(
      ringed(REVIEW_HAND_SHOWDOWN, (steps) => steps - 2),
      [],
    );
  });
});
