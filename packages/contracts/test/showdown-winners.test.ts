/**
 * `showdownWinners` against hands settled by the real engine. Every expected seat list is typed by hand
 * from the cards, never read off `awards`, because `awards` also pays a seat its own uncalled chips.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandResult } from '@prl/poker-engine';
import { showdownWinners } from '../src/index.ts';
import { bet, call, check, checkedDown, fold, playHand, raise } from './play-hand.ts';

const awarded = (result: HandResult): readonly number[] =>
  [...new Set(result.awards.map((award) => award.seat))].sort((a, b) => a - b);

const nets = (result: HandResult, seats: number): readonly number[] =>
  Array.from({ length: seats }, (_, seat) => result.netBySeat[seat] ?? 0);

/** The bigger stack raises, the short stack calls all in with the better hand: 300 comes back unwon. */
const COVERING_LOSS = playHand({
  stacks: [1000, 300],
  blinds: [5, 10],
  buttonSeat: 0,
  hole: { 0: '7c 2d', 1: 'Ah Kh' },
  board: 'As Kd 9c 4s 3h',
  actions: [
    [0, raise(600)],
    [1, call],
  ],
});

/** Kings shove over a short all-in and lose to aces; the 900 above the aces' stack goes back to the kings. */
const COVERING_LOSS_THREE_WAY = playHand({
  stacks: [100, 1000, 1000],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ad As', 1: 'Kc Kd', 2: '7c 2d' },
  board: '7h 3c 9s 4d 5h',
  actions: [
    [0, raise(100)],
    [1, raise(1000)],
    [2, fold],
  ],
});

const ODD_CHIP_CHOP = playHand({
  stacks: [200, 200, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: '9h 8h', 1: '3d 2d', 2: '9s 8s' },
  board: 'Ac Kd Qh 5c 4s',
  actions: [[0, call], [1, fold], [2, check], ...checkedDown([2, 0])],
});

/** Aces win the main pot all in; kings beat queens for the side pot and still finish down. */
const SIDE_POT = playHand({
  stacks: [200, 1000, 1000],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ad As', 1: 'Kc Kd', 2: 'Qc Qd' },
  board: '7h 2c 9s 4d 3h',
  actions: [[0, raise(200)], [1, call], [2, call], [1, bet(20)], [2, call], ...checkedDown([1, 2], 2)],
});

const HEADS_UP_CHOP = playHand({
  stacks: [200, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: '9h 8h', 1: '9s 8s' },
  board: 'Ac Kd Qh 5c 4s',
  actions: [[0, call], [1, check], ...checkedDown([1, 0])],
});

const BOARD_PLAYS = playHand({
  stacks: [200, 200, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: '3c 2c', 1: '4d 3h', 2: '7s 6s' },
  board: 'Ah Kd Qc Js Tc',
  actions: [[0, raise(6)], [1, call], [2, fold], ...checkedDown([1, 0])],
});

const KICKER_HAND = {
  stacks: [200, 200, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ad Kc', 1: 'As Qd', 2: '7c 6c' },
  board: 'Ah 8d 5c 3s 2h',
  actions: [[0, raise(6)], [1, call], [2, fold], ...checkedDown([1, 0])],
} as const;
const KICKER = playHand(KICKER_HAND);

const RIVER_FOLD_OUT = playHand({
  stacks: [200, 200, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: '9h 8h', 1: '3d 2d', 2: '7s 6c' },
  board: 'Ah 5h 2c 7d Kh',
  actions: [
    [0, call],
    [1, call],
    [2, check],
    ...checkedDown([1, 2, 0], 2),
    [1, check],
    [2, check],
    [0, bet(10)],
    [1, fold],
    [2, fold],
  ],
});

/** Three-handed with a 25 ante: the big blind is all in for its stack and loses to the button. */
const ANTE_ALL_IN = playHand({
  stacks: [5000, 100, 5000],
  blinds: [50, 100],
  ante: 25,
  buttonSeat: 2,
  hole: { 0: 'Qc Qd', 1: '7c 2d', 2: 'Ah Kh' },
  board: 'As Kd 9c 4s 3h',
  actions: [
    [2, call],
    [0, fold],
  ],
});

const ANTE_KICKER = playHand({ ...KICKER_HAND, ante: 1 });

/** 2,500/5,000 blinds: the big blind calls all in short and loses; the button gets 1,000 back unwon. */
const BIG_BLINDS_SHORT_CALL = playHand({
  stacks: [20000, 14000],
  blinds: [2500, 5000],
  buttonSeat: 0,
  hole: { 0: 'Ah Kh', 1: '7c 2d' },
  board: 'As Kd 9c 4s 3h',
  actions: [
    [0, raise(15000)],
    [1, call],
  ],
});

/** Aces are all in for 100; kings bet the queens' 300 off them on the flop and lose the main pot. */
const SIDE_POT_FOLDED = playHand({
  stacks: [100, 1000, 1000],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ad As', 1: 'Kc Kd', 2: '7c 2d' },
  board: '7h 3c 9s 4d 5h',
  actions: [
    [0, raise(100)],
    [1, raise(300)],
    [2, call],
    [1, bet(400)],
    [2, fold],
  ],
});

/** Aces in seat 2, all in for 200, take the main pot, paid first; kings beat queens for the side pot. */
const MAIN_POT_TO_HIGHER_SEAT = playHand({
  stacks: [1000, 1000, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Qc Qd', 1: 'Kc Kd', 2: 'Ad As' },
  board: '7h 2c 9s 4d 3h',
  actions: [[0, raise(200)], [1, call], [2, call], [1, bet(20)], [0, call], ...checkedDown([1, 0], 2)],
});

/** As `abandonInterruptedHands` writes it. */
const STORED_INTERRUPTED = {
  showdowns: [],
  pots: [],
  awards: [],
  netBySeat: {},
  endedByFold: true,
  abandoned: true,
  abandonedReason: 'interrupted-by-restart',
} as const;

describe('showdownWinners', () => {
  it('never names a covering stack that lost and got its own uncalled chips back', () => {
    assert.deepEqual(nets(COVERING_LOSS, 2), [-300, 300]);
    assert.deepEqual(awarded(COVERING_LOSS), [0, 1], 'the engine no longer pays back uncalled chips');
    assert.deepEqual(showdownWinners(COVERING_LOSS), [1]);

    assert.deepEqual(nets(COVERING_LOSS_THREE_WAY, 3), [102, -100, -2]);
    assert.deepEqual(awarded(COVERING_LOSS_THREE_WAY), [0, 1]);
    assert.deepEqual(showdownWinners(COVERING_LOSS_THREE_WAY), [0]);
  });

  it('names both seats of an odd-chip chop, the one left at 0 too', () => {
    assert.deepEqual(nets(ODD_CHIP_CHOP, 3), [0, -1, 1]);
    assert.deepEqual(showdownWinners(ODD_CHIP_CHOP), [0, 2]);
  });

  it('names a side-pot winner who finished down', () => {
    assert.deepEqual(nets(SIDE_POT, 3), [400, -180, -220]);
    assert.deepEqual(showdownWinners(SIDE_POT), [0, 1]);
  });

  it('never names a seat paid a folded rival’s chips from a pot nobody contested', () => {
    assert.deepEqual(
      SIDE_POT_FOLDED.pots.map((pot) => [pot.amount, pot.eligibleSeats]),
      [
        [300, [0, 1]],
        [800, [1]],
      ],
      'the one-seat pot holds 200 of the folder’s chips',
    );
    assert.deepEqual(nets(SIDE_POT_FOLDED, 3), [200, 100, -300]);
    assert.deepEqual(awarded(SIDE_POT_FOLDED), [0, 1]);
    assert.deepEqual(showdownWinners(SIDE_POT_FOLDED), [0]);
  });

  it('names the winners in ascending seat order, whatever order the pots were paid in', () => {
    assert.deepEqual(
      MAIN_POT_TO_HIGHER_SEAT.awards.map((award) => award.seat),
      [2, 1],
      'the engine no longer pays seat 2 first, so this no longer tests the order',
    );
    assert.deepEqual(showdownWinners(MAIN_POT_TO_HIGHER_SEAT), [1, 2]);
  });

  it('names both seats of a heads-up chop', () => {
    assert.deepEqual(nets(HEADS_UP_CHOP, 2), [0, 0]);
    assert.deepEqual(showdownWinners(HEADS_UP_CHOP), [0, 1]);
  });

  it('names both seats when the board plays', () => {
    assert.deepEqual(showdownWinners(BOARD_PLAYS), [0, 1]);
  });

  it('names only the seat whose kicker played', () => {
    assert.deepEqual(showdownWinners(KICKER), [0]);
  });

  it('names nobody in a fold-out', () => {
    assert.equal(RIVER_FOLD_OUT.endedByFold, true);
    assert.deepEqual(awarded(RIVER_FOLD_OUT), [0], 'the fold-out paid nobody');
    assert.deepEqual(showdownWinners(RIVER_FOLD_OUT), []);
  });

  it('names nobody in an interrupted hand as it is stored', () => {
    assert.deepEqual(showdownWinners(STORED_INTERRUPTED), []);
  });

  it('names the right seat with antes', () => {
    assert.deepEqual(nets(ANTE_ALL_IN, 3), [-75, -100, 175]);
    assert.deepEqual(showdownWinners(ANTE_ALL_IN), [2]);
    assert.deepEqual(showdownWinners(ANTE_KICKER), [0]);
  });

  it('names the right seat at blinds of thousands when the big blind calls all in short', () => {
    assert.deepEqual(nets(BIG_BLINDS_SHORT_CALL, 2), [14000, -14000]);
    assert.deepEqual(awarded(BIG_BLINDS_SHORT_CALL), [0]);
    assert.deepEqual(showdownWinners(BIG_BLINDS_SHORT_CALL), [0]);
  });

  it('reads a result whose player ids were erased', () => {
    const scrubbed = JSON.parse(
      JSON.stringify(SIDE_POT).replaceAll(/"playerId":"[^"]*"/gu, '"playerId":null'),
    );
    assert.ok(JSON.stringify(scrubbed).includes('"playerId":null'), 'nothing was scrubbed');
    assert.deepEqual(showdownWinners(scrubbed), [0, 1]);
  });

  it('pays nobody from an award whose pot is missing', () => {
    assert.deepEqual(showdownWinners({ ...KICKER, pots: [] }), []);
  });
});
