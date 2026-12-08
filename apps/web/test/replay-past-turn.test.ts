/**
 * A replay step is a decision already made. Its table names who was to act and what they faced, but
 * not with the live prompt's words or caution tone, which ask the reader to act now.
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

/** The table's header badges, as the reader sees them. */
function badges(html: string): readonly { readonly className: string; readonly text: string }[] {
  const meta = /<ul class="prl-table__meta">([\s\S]*?)<\/ul>/u.exec(html)?.[1] ?? '';
  return [...meta.matchAll(/<li class="([^"]*)">([^<]*)<\/li>/gu)].map((match) => ({
    className: match[1] ?? '',
    text: match[2] ?? '',
  }));
}

describe('a replay step that was the reader’s turn', () => {
  for (const review of [REVIEW_HAND_SHOWDOWN, REVIEW_HAND_FOLDED]) {
    const replay = buildHandReplay(review);
    const own = replay.steps.filter((step) => step.isViewerDecision);
    const facing = own.filter((step) => step.view.amountToCall > 0);

    it(`${review.hand.id}: names the reader as to act, never "Your turn" (REGRESSION)`, () => {
      assert.ok(own.length > 0, 'no step of the reader’s own; a sweep of nothing is not a pass');
      for (const step of own) {
        const html = markup(createElement(HandReplay, { review, replay, initialStepIndex: step.index }));
        const texts = badges(html).map((badge) => badge.text);
        assert.ok(texts.includes('You to act'), `step ${step.index}: ${texts.join(' | ')}`);
        assert.ok(!html.includes('Your turn'), `step ${step.index} says "Your turn"`);
        assert.match(html, /<section class="prl-table prl-table--history"/u);
      }
    });

    it(`${review.hand.id}: says what was to call without the caution tone (REGRESSION)`, () => {
      assert.ok(facing.length > 0, 'no step faced a bet; a sweep of nothing is not a pass');
      for (const step of facing) {
        const html = markup(createElement(HandReplay, { review, replay, initialStepIndex: step.index }));
        const toCall = badges(html).find((badge) => badge.text.endsWith(' to call'));
        assert.equal(toCall?.className, 'prl-badge', `step ${step.index}`);
        assert.ok(!html.includes('prl-badge--caution'), `step ${step.index} carries a caution badge`);
      }
    });
  }
});
