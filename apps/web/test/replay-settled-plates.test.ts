/**
 * The replay's settled frame tells each plate its net, from the record's `seats[].net`, keyed by the same
 * chair as the replay's view. Rendered at a chosen step, because a server render opens on a decision.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { REVIEW_HAND_FOLDED, REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { replayTableOutcome } from '../src/lib/hand-ending.ts';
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

/** Each plate's name with its status line, so the result panel's own net words cannot pass for them. */
function plates(
  review: HandReviewResponse,
  step: (replay: ReplayProps['replay']) => number,
): Readonly<Record<string, string>> {
  const replay = buildHandReplay(review);
  const html = markup(createElement(HandReplay, { review, replay, initialStepIndex: step(replay) }));
  const found = [
    ...html.matchAll(/<p class="prl-seat__name">([^<]*)[\s\S]*?<p class="prl-seat__status"[^>]*>([^<]*)</gu),
  ];
  assert.equal(found.length, review.seats.length, 'every seat has a plate');
  return Object.fromEntries(found.map((match) => [match[1] ?? '', match[2] ?? '']));
}

const last = (replay: ReplayProps['replay']): number => replay.steps.length - 1;
const NET_WORDS = /gained|lost|broke even/u;

describe('the replay’s settled plates', () => {
  it('say each seat still in its net, and folded for one that folded', () => {
    assert.deepEqual(plates(REVIEW_HAND_SHOWDOWN, last), {
      Ledger: 'folded',
      Quartile: 'lost 755',
      You: 'gained 765',
    });
  });

  it('say the net of a hand everybody else folded', () => {
    assert.deepEqual(plates(REVIEW_HAND_FOLDED, last), {
      Ledger: 'folded',
      Quartile: 'folded',
      You: 'gained 30',
    });
  });

  it('keep the record’s chairs: a net moved to another seat moves on the plates', () => {
    // Reversed, so no seat's index in `seats` is its chair: nets keyed by index land on the wrong plate.
    const reordered: HandReviewResponse = {
      ...REVIEW_HAND_SHOWDOWN,
      seats: [...REVIEW_HAND_SHOWDOWN.seats]
        .reverse()
        .map((seat) => (seat.displayName === 'Quartile' ? { ...seat, net: 0 } : seat)),
    };
    assert.notEqual(reordered.seats[0]?.seat, 0, 'the first listed seat is not chair 0');
    assert.deepEqual(plates(reordered, last), { Ledger: 'folded', Quartile: 'broke even', You: 'gained 765' });
  });

  it('say no net on a frame before the end', () => {
    const lines = plates(REVIEW_HAND_SHOWDOWN, (replay) => last(replay) - 1);
    assert.ok(!Object.values(lines).some((line) => NET_WORDS.test(line)), JSON.stringify(lines));
  });

  it('say no net on the end of an interrupted hand, which settled nothing', () => {
    const interrupted: HandReviewResponse = {
      ...REVIEW_HAND_FOLDED,
      hand: { ...REVIEW_HAND_FOLDED.hand, endedByFold: false, interrupted: true },
    };
    assert.equal(replayTableOutcome(buildHandReplay(interrupted)), 'interrupted');
    const lines = plates(interrupted, last);
    assert.ok(!Object.values(lines).some((line) => NET_WORDS.test(line)), JSON.stringify(lines));
  });
});
