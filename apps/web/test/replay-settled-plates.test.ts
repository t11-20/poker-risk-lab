/**
 * The replay's settled frame tells each plate its net, from the record's `seats[].net`, keyed by the same
 * chair as the replay's view. Rendered at a chosen step, because a server render opens on a decision.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { plateStatuses } from '../../../packages/ui/test/support/plate-status.ts';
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

/** Each plate's name with its drawn status line, so the result panel's own net words cannot pass for them. */
function plates(
  review: HandReviewResponse,
  step: (replay: ReplayProps['replay']) => number,
): Readonly<Record<string, string>> {
  const replay = buildHandReplay(review);
  const html = markup(createElement(HandReplay, { review, replay, initialStepIndex: step(replay) }));
  const found = plateStatuses(html);
  assert.equal(found.size, review.seats.length, 'every seat has a plate');
  return Object.fromEntries([...found].map(([name, line]) => [name, line.shown]));
}

const last = (replay: ReplayProps['replay']): number => replay.steps.length - 1;
const NET_WORDS = /\bnet\b|gained|lost|broke even/u;

describe('the replay’s settled plates', () => {
  it('say each seat still in its net, and folded for one that folded', () => {
    assert.deepEqual(plates(REVIEW_HAND_SHOWDOWN, last), {
      Ledger: 'folded',
      Quartile: 'net -755',
      You: 'net +765',
    });
  });

  it('say the net of a hand everybody else folded', () => {
    assert.deepEqual(plates(REVIEW_HAND_FOLDED, last), {
      Ledger: 'folded',
      Quartile: 'folded',
      You: 'net +30',
    });
  });

  it('keep the record’s chairs: a net moved to another seat moves on the plates', () => {
    // Rotated, so no seat's index in `seats` is its chair: nets keyed by index land on the wrong plate.
    const [first, ...rest] = REVIEW_HAND_SHOWDOWN.seats;
    const reordered: HandReviewResponse = {
      ...REVIEW_HAND_SHOWDOWN,
      seats: [...rest, ...(first ? [first] : [])].map((seat) =>
        seat.displayName === 'Quartile' ? { ...seat, net: 0 } : seat,
      ),
    };
    assert.ok(
      reordered.seats.every((seat, index) => seat.seat !== index),
      'every listed seat sits at an index other than its chair',
    );
    assert.deepEqual(plates(reordered, last), { Ledger: 'folded', Quartile: 'net 0', You: 'net +765' });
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
