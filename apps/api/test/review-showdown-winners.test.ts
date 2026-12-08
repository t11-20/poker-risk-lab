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

/** The board plays a royal flush, so the two seats split the only pot. */
const CHOP = persistHand({
  handId: 'hand_winnerschopaaaaaaaaaaaa',
  roomId: 'room_winnersreviewaaaaaaaaaa',
  seats: seats([200, 200]),
  holeCards: { 0: '2c 3d', 1: '2d 3c' },
  board: 'As Ks Qs Js Ts',
  steps: [
    { seat: 0, action: { type: 'call' } },
    { seat: 1, action: { type: 'check' } },
    ...[0, 1, 2].flatMap(() => [
      { seat: 1, action: { type: 'check' } } as const,
      { seat: 0, action: { type: 'check' } } as const,
    ]),
  ],
});

interface Stored {
  pots: unknown[];
  awards: unknown[];
}

function record(value: unknown): object {
  assert.ok(typeof value === 'object' && value !== null, 'the stored entry is not a record');
  return value;
}

/** COVERING_LOSS's one-seat pot of the 300 the short stack could not call. */
const uncalled = (copy: Stored): object => record(copy.pots[1]);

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

  it('names nobody from a stored result it cannot read in full, not the winners of the entries it can', () => {
    // Each edit breaks one pot or award that names no winner, so skipping it would still name one.
    const unreadable: readonly (readonly [string, PersistedHand, (copy: Stored) => void])[] = [
      ['no endedByFold', COVERING_LOSS, (copy) => Reflect.deleteProperty(copy, 'endedByFold')],
      ['an uncalled pot that is not a record', COVERING_LOSS, (copy) => copy.pots.splice(1, 1, 7)],
      [
        'an uncalled pot with no index',
        COVERING_LOSS,
        (copy) => Reflect.deleteProperty(uncalled(copy), 'index'),
      ],
      [
        'an uncalled pot with no seats',
        COVERING_LOSS,
        (copy) => Reflect.deleteProperty(uncalled(copy), 'eligibleSeats'),
      ],
      [
        'an uncalled pot whose seats are a number',
        COVERING_LOSS,
        (copy) => Reflect.set(uncalled(copy), 'eligibleSeats', 0),
      ],
      [
        'a contested pot with a half seat',
        COVERING_LOSS,
        (copy) => Reflect.set(record(copy.pots[0]), 'eligibleSeats', [0, 1, 1.5]),
      ],
      ['an uncalled award that is not a record', COVERING_LOSS, (copy) => copy.awards.splice(1, 1, 7)],
      [
        'an uncalled award with no pot',
        COVERING_LOSS,
        (copy) => Reflect.deleteProperty(record(copy.awards[1]), 'potIndex'),
      ],
      [
        'one award of a chop with no seat',
        CHOP,
        (copy) => Reflect.deleteProperty(record(copy.awards[0]), 'seat'),
      ],
    ];
    assert.deepEqual(review(COVERING_LOSS).showdownWinners, [1]);
    assert.deepEqual(review(CHOP).showdownWinners, [0, 1]);
    const stored = COVERING_LOSS.hand.result as Stored;
    assert.deepEqual(Reflect.get(uncalled(stored), 'eligibleSeats'), [0], 'pots[1] is not the uncalled pot');
    assert.equal(Reflect.get(record(stored.awards[1]), 'potIndex'), 1, 'awards[1] does not pay it');
    const named: Record<string, readonly number[]> = {};
    for (const [label, fixture, edit] of unreadable) {
      const copy = JSON.parse(JSON.stringify(fixture.hand.result)) as Stored;
      edit(copy);
      assert.notEqual(JSON.stringify(copy), JSON.stringify(fixture.hand.result), `${label} changed nothing`);
      named[label] = review(fixture, () => copy).showdownWinners;
    }
    assert.deepEqual(named, Object.fromEntries(unreadable.map(([label]) => [label, []])));
  });
});
