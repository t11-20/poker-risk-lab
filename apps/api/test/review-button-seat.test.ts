/**
 * The hand review sends the stored button, which the browser's deck check pins the deal order to.
 * Pure: `persistHand` builds the rows, so no database is needed.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildHandReview } from '../src/review/build-review.ts';
import { persistHand } from './helpers/hand-rows.ts';

const user = (seat: number): string => `usr_buttonreviewseat${seat}aaaaa`;

describe('the hand review’s buttonSeat', () => {
  it('is the stored button, not seat 0', () => {
    // Seat 2 has the button, so seat 2 opens preflop and seat 0 is the small blind.
    const hand = persistHand({
      handId: 'hand_buttonreviewaaaaaaaaaaa',
      roomId: 'room_buttonreviewaaaaaaaaaaa',
      buttonSeat: 2,
      seats: [0, 1, 2].map((seat) => ({ seat, userId: user(seat), displayName: `Seat ${seat}`, stack: 200 })),
      holeCards: { 0: 'AhKs', 1: '7c2d', 2: '9h8h' },
      steps: [
        { seat: 2, action: { type: 'fold' } },
        { seat: 0, action: { type: 'fold' } },
      ],
    });
    assert.equal(hand.hand.button_seat, 2);
    const built = buildHandReview(
      {
        hand: hand.hand,
        seats: hand.seats,
        actions: hand.actions,
        viewerUserId: user(0),
        maxPotAfter: hand.hand.max_pot_after,
      },
      { maxAnalysedDecisions: 0 },
    );
    assert.equal(built.buttonSeat, 2);
  });
});
