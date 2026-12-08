/**
 * `showdownWinners` on the hand review, built from the stored `prl.hands.result` of hands the real
 * engine settled. Pure: `persistHand` builds the rows, so no database is needed.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { buildHandReview } from '../src/review/build-review.ts';
import { type PersistedHand, persistHand } from './helpers/hand-rows.ts';

const user = (seat: number): string => `usr_winnersreviewseat${seat}aaaa`;

function review(fixture: PersistedHand, edit?: (stored: unknown) => unknown): HandReviewResponse {
  const hand = edit === undefined ? fixture.hand : { ...fixture.hand, result: edit(fixture.hand.result) };
  return buildHandReview(
    {
      hand,
      seats: fixture.seats,
      actions: fixture.actions,
      viewerUserId: user(0),
      maxPotAfter: fixture.hand.max_pot_after,
    },
    { maxAnalysedDecisions: 0 },
  );
}

const seats = (stacks: readonly number[]) =>
  stacks.map((stack, seat) => ({ seat, userId: user(seat), displayName: `Seat ${seat}`, stack }));

/** The bigger stack raises and loses to a short all-in call; the engine pays it back its 300 uncalled. */
const COVERING_LOSS = persistHand({
  handId: 'hand_winnersreviewaaaaaaaaaa',
  roomId: 'room_winnersreviewaaaaaaaaaa',
  seats: seats([1000, 300]),
  smallBlind: 5,
  bigBlind: 10,
  holeCards: { 0: '7c 2d', 1: 'Ah Kh' },
  board: 'As Kd 9c 4s 3h',
  steps: [
    { seat: 0, action: { type: 'raise', to: 600 } },
    { seat: 1, action: { type: 'call' } },
  ],
});

const FOLD_OUT = persistHand({
  handId: 'hand_winnersfoldoutaaaaaaaaa',
  roomId: 'room_winnersreviewaaaaaaaaaa',
  seats: seats([200, 200]),
  holeCards: { 0: 'Ah Kh', 1: '7c 2d' },
  board: 'As Kd 9c 4s 3h',
  steps: [
    { seat: 0, action: { type: 'raise', to: 6 } },
    { seat: 1, action: { type: 'fold' } },
  ],
});

describe('the hand review’s showdownWinners', () => {
  it('names the short stack that won, not the covering stack paid its own chips back', () => {
    const built = review(COVERING_LOSS);
    assert.deepEqual(
      built.seats.map((seat) => seat.net),
      [-300, 300],
    );
    assert.deepEqual(built.showdownWinners, [1]);
  });

  it('reads an erased learner’s result, whose player ids are null', () => {
    let erased = '';
    const scrubbed = review(COVERING_LOSS, (stored) => {
      erased = JSON.stringify(stored).replaceAll(`"playerId":"${user(1)}"`, '"playerId":null');
      return JSON.parse(erased);
    });
    assert.ok(erased.includes('"playerId":null'), 'nothing was erased');
    assert.deepEqual(scrubbed.showdownWinners, [1]);
  });

  it('names nobody in a fold-out, an interrupted hand, one still running or a malformed result', () => {
    assert.deepEqual(review(FOLD_OUT).showdownWinners, []);
    const interrupted = {
      showdowns: [],
      pots: [],
      awards: [],
      netBySeat: {},
      endedByFold: true,
      abandoned: true,
      abandonedReason: 'interrupted-by-restart',
    };
    assert.deepEqual(review(COVERING_LOSS, () => interrupted).showdownWinners, []);
    assert.deepEqual(review(COVERING_LOSS, () => null).showdownWinners, []);
    const noEligible = (stored: unknown): unknown => {
      const copy = JSON.parse(JSON.stringify(stored)) as { pots: Record<string, unknown>[] };
      return { ...copy, pots: copy.pots.map(({ eligibleSeats: _, ...pot }) => pot) };
    };
    assert.deepEqual(review(COVERING_LOSS, noEligible).showdownWinners, []);
  });

  it('names nobody from a stored result it cannot read in full', () => {
    const edited =
      (edit: (copy: Record<string, unknown>) => Record<string, unknown>) =>
      (stored: unknown): unknown =>
        edit(JSON.parse(JSON.stringify(stored)) as Record<string, unknown>);
    const pots = (copy: Record<string, unknown>): Record<string, unknown>[] =>
      copy['pots'] as Record<string, unknown>[];
    const awards = (copy: Record<string, unknown>): Record<string, unknown>[] =>
      copy['awards'] as Record<string, unknown>[];
    const unreadable = [
      edited(({ endedByFold: _, ...copy }) => copy),
      edited((copy) => ({ ...copy, pots: pots(copy).map(({ index: _, ...pot }) => pot) })),
      edited((copy) => ({ ...copy, pots: pots(copy).map((pot) => ({ ...pot, eligibleSeats: [0, 1.5] })) })),
      edited((copy) => ({ ...copy, awards: awards(copy).map(({ seat: _, ...award }) => award) })),
      edited((copy) => ({ ...copy, awards: awards(copy).map(({ potIndex: _, ...award }) => award) })),
    ];
    for (const [index, edit] of unreadable.entries()) {
      assert.deepEqual(review(COVERING_LOSS, edit).showdownWinners, [], `edit ${index}`);
    }
  });
});
