/**
 * `potsWon` and `settledAwards` against hands settled by the real engine. Every expected pot is typed by
 * hand from the cards and stacks, never read off `awards`, which also pays a seat its own unmatched bet.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandResult } from '@prl/poker-engine';
import { potsWon, settledAwards } from '../src/index.ts';
import { bet, call, check, checkedDown, fold, playHand, raise } from './play-hand.ts';

const BOARD = '7h 2c 9s 4d 3h';

/** Aces all in for 50 take the main pot; kings beat queens for the side pot. */
const DIFFERENT_WINNERS = playHand({
  stacks: [50, 100, 100],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ah Ad', 1: 'Ks Kc', 2: 'Qs Qc' },
  board: BOARD,
  actions: [
    [0, raise(50)],
    [1, raise(100)],
    [2, call],
  ],
});

/** Aces take the main pot outright; two king-queens split the side pot. */
const SIDE_POT_SPLIT = playHand({
  stacks: [50, 100, 100],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ah Ad', 1: 'Ks Qs', 2: 'Kc Qd' },
  board: BOARD,
  actions: [
    [0, raise(50)],
    [1, raise(100)],
    [2, call],
  ],
});

/** Kings lose the main pot to aces, then bet a third seat off its chips: a pot only the kings could win. */
const FOLDED_RIVAL = playHand({
  stacks: [200, 50, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ks Kc', 1: 'Ah Ad', 2: '7c 2d' },
  board: 'Qh 8s 3c 4d 9h',
  actions: [
    [0, raise(100)],
    [1, call],
    [2, call],
    [2, check],
    [0, bet(50)],
    [2, fold],
  ],
});

/** The short stack's aces win; 200 of the covering stack's 300 goes back to it unmatched. */
const UNCALLED_BACK = playHand({
  stacks: [300, 100],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ks Kc', 1: 'Ah Ad' },
  board: BOARD,
  actions: [
    [0, raise(300)],
    [1, call],
  ],
});

/** Aces cover both all-ins and win the main pot and the side pot. */
const ONE_SEAT_TWO_POTS = playHand({
  stacks: [100, 500, 500],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ks Kc', 1: 'Ah Ad', 2: 'Qs Qc' },
  board: BOARD,
  actions: [
    [0, raise(100)],
    [1, raise(500)],
    [2, call],
  ],
});

const FOLD_OUT = playHand({
  stacks: [100, 100, 100],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ks Kc', 1: 'Ah Ad', 2: 'Qs Qc' },
  board: BOARD,
  actions: [
    [0, raise(30)],
    [1, fold],
    [2, fold],
  ],
});

const paidOut = (result: HandResult): number => potsWon(result).reduce((sum, pot) => sum + pot.amount, 0);

describe('potsWon', () => {
  it('gives each pot its own winner when different seats win the main and the side pot', () => {
    assert.deepEqual(potsWon(DIFFERENT_WINNERS), [
      { potIndex: 0, amount: 150, seats: [0] },
      { potIndex: 1, amount: 100, seats: [1] },
    ]);
  });

  it('lists both seats of a split side pot and only the main pot’s winner against it', () => {
    assert.deepEqual(potsWon(SIDE_POT_SPLIT), [
      { potIndex: 0, amount: 150, seats: [0] },
      { potIndex: 1, amount: 100, seats: [1, 2] },
    ]);
  });

  it('adds both shares when one seat receives the odd chip', () => {
    const result = playHand({
      stacks: [100, 100, 100],
      blinds: [1, 2],
      buttonSeat: 0,
      hole: { 0: '2h 3d', 1: '4c 5d', 2: '2s 3c' },
      board: 'Ah Kd Qc Js Th',
      actions: [[0, call], [1, fold], [2, check], ...checkedDown([2, 0])],
    });
    assert.deepEqual(
      result.awards.map(({ amount }) => amount).sort((a, b) => b - a),
      [3, 2],
    );
    assert.deepEqual(potsWon(result), [{ potIndex: 0, amount: 5, seats: [0, 2] }]);
  });

  it('counts a folded rival’s chips as won and the winner’s own bet as given back', () => {
    assert.deepEqual(
      FOLDED_RIVAL.pots.map((pot) => [pot.index, pot.amount, pot.eligibleSeats]),
      [
        [0, 150, [0, 1]],
        [1, 150, [0]],
      ],
      'the engine no longer builds a one-seat pot from the folder’s chips',
    );
    assert.deepEqual(potsWon(FOLDED_RIVAL), [
      { potIndex: 0, amount: 150, seats: [1] },
      { potIndex: 1, amount: 50, seats: [0] },
    ]);
    assert.equal(paidOut(FOLDED_RIVAL), 200);
  });

  it('leaves out a pot that only went back unmatched, so the hand had one pot', () => {
    assert.deepEqual(potsWon(UNCALLED_BACK), [{ potIndex: 0, amount: 200, seats: [1] }]);
  });

  it('names one seat once per pot when it wins two', () => {
    assert.deepEqual(potsWon(ONE_SEAT_TWO_POTS), [
      { potIndex: 0, amount: 300, seats: [1] },
      { potIndex: 1, amount: 800, seats: [1] },
    ]);
  });

  it('gives a fold-out its one pot, blinds included', () => {
    assert.deepEqual(potsWon(FOLD_OUT), [{ potIndex: 0, amount: 33, seats: [0] }]);
  });

  it('names nobody in an interrupted hand as it is stored', () => {
    assert.deepEqual(potsWon({ pots: [], awards: [] }), []);
  });
});

describe('settledAwards', () => {
  it('splits the covering stack’s award into what went back and nothing won', () => {
    assert.deepEqual(
      settledAwards(UNCALLED_BACK).map(({ potIndex, seat, returned, won }) => [
        potIndex,
        seat,
        returned,
        won,
      ]),
      [
        [0, 1, 0, 200],
        [1, 0, 200, 0],
      ],
    );
  });

  it('gives back only the layer the winner put in, not the folder’s chips above it', () => {
    assert.deepEqual(
      settledAwards(FOLDED_RIVAL).map(({ potIndex, seat, returned, won }) => [potIndex, seat, returned, won]),
      [
        [0, 1, 0, 150],
        [1, 0, 100, 50],
      ],
    );
  });
});
