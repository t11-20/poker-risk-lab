/**
 * The replay's settled frame and the live table ring each showdown winner's best five. Hands are played
 * on the real engine, and every expected ring is typed by hand from the cards, never read off `awards`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { cardToString, redactFor } from '@prl/poker-engine';
import { createElement, type ReactElement } from 'react';
import { REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
import { winningCards } from '../src/lib/use-live-table.ts';
import { bet, call, check, fold, type Played, playHand, raise } from './engine-review.ts';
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
function ringedOnTable(review: HandReviewResponse, at: (steps: number) => number): readonly string[] {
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

const ringed = (review: HandReviewResponse): readonly string[] =>
  buildHandReplay(review).winningCards.map(cardToString);

/** What the live table rings from the engine's own settled view. */
const liveRing = ({ state }: Played): readonly string[] =>
  winningCards(redactFor(state, { viewerPlayerId: null })).map(cardToString);

/** Order-free, for an expectation typed by hand. */
const sorted = (cards: readonly string[]): readonly string[] => [...cards].sort();

const netsOf = ({ review }: Played): readonly number[] => review.seats.map((seat) => seat.net);

/** 1/2 blinds, button seat 0. The small blind folds and the button and big blind tie for a pot of 5. */
const ODD_CHIP_CHOP = playHand({
  stacks: [200, 200, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: '9h 8h', 1: '3d 2d', 2: '9s 8s' },
  board: 'Ac Kd Qh 5c 4s',
  actions: [[0, call], [1, fold], [2, check], ...checkedDown([2, 0])],
  viewerSeat: 0,
});

/** Seat 0 is all in for 200 with aces and takes the main pot. Kings win the 40 side pot and finish down. */
const SIDE_POT = playHand({
  stacks: [200, 1000, 1000],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ad As', 1: 'Kc Kd', 2: 'Qc Qd' },
  board: '7h 2c 9s 4d 3h',
  actions: [
    [0, raise(200)],
    [1, call],
    [2, call],
    [1, bet(20)],
    [2, call],
    [1, check],
    [2, check],
    [1, check],
    [2, check],
  ],
  viewerSeat: 1,
});

/** Heads-up, nothing dead: the two nines-and-eights split 4 chips 2 and 2, and both finish at 0. */
const HEADS_UP_CHOP = playHand({
  stacks: [200, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: '9h 8h', 1: '9s 8s' },
  board: 'Ac Kd Qh 5c 4s',
  actions: [[0, call], [1, check], ...checkedDown([1, 0])],
  viewerSeat: 1,
});

/** Two seats play a board straight and chop. The third folds its big blind. */
const BOARD_PLAYS = playHand({
  stacks: [200, 200, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: '3c 2c', 1: '4d 3h', 2: '7s 6s' },
  board: 'Ah Kd Qc Js Tc',
  actions: [[0, raise(6)], [1, call], [2, fold], ...checkedDown([1, 0])],
  viewerSeat: 0,
});

/** A-K against A-Q on an ace-high board: the king plays, the queen does not. */
const KICKER = playHand({
  stacks: [200, 200, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ad Kc', 1: 'As Qd', 2: '7c 6c' },
  board: 'Ah 8d 5c 3s 2h',
  actions: [[0, raise(6)], [1, call], [2, fold], ...checkedDown([1, 0])],
  viewerSeat: 1,
});

/** You bet the river and everybody folds: your cards are known, and nobody showed. */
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
  viewerSeat: 0,
});

/** The small blind is all in for its 1 and the board plays for all three, so all three chop. */
const ALL_IN_BLIND_CHOP = playHand({
  stacks: [200, 1, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: '3c 2c', 1: '4d 3h', 2: '7s 6s' },
  board: 'Ah Kd Qc Js Tc',
  actions: [[0, call], [2, check], ...checkedDown([2, 0])],
  viewerSeat: 0,
});

/** The bigger stack raises and the short stack calls all in and wins; the 300 above it goes back unwon. */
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
  viewerSeat: 0,
});

/** Kings shove over a short all-in and lose to aces; the engine pays the kings their own 900 back. */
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
  viewerSeat: 1,
});

/** A 25 ante, three-handed: the big blind is all in for its stack and loses to the button. */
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
  viewerSeat: 2,
});

/** 2,500/5,000 blinds: the big blind calls all in short and loses; the button gets 1,000 back. */
const BIG_BLINDS_SHORT_CALL = playHand({
  stacks: [20_000, 14_000],
  blinds: [2500, 5000],
  buttonSeat: 0,
  hole: { 0: 'Ah Kh', 1: '7c 2d' },
  board: 'As Kd 9c 4s 3h',
  actions: [
    [0, raise(15_000)],
    [1, call],
  ],
  viewerSeat: 1,
});

/** Both blinds are all in as they post, so no decision is recorded to anchor the blinds on. */
const NO_DECISIONS = playHand({
  stacks: [1, 2],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: 'Ad Kc', 1: '7c 6c' },
  board: 'Ah 8d 5c 3s 2h',
  actions: [],
  viewerSeat: 0,
});

/** A round of checks in `order` on each of `streets` streets, from the flop. */
function checkedDown(order: readonly number[], streets = 3): (readonly [number, typeof check])[] {
  return Array.from({ length: streets }, () => order.map((seat) => [seat, check] as const)).flat();
}

/** As the API sends a hand a restart closed: no showdown, every net 0, only your own cards. */
function interrupted(review: HandReviewResponse): HandReviewResponse {
  return {
    ...review,
    showdownWinners: [],
    hand: { ...review.hand, endedByFold: false, interrupted: true, heroNet: 0 },
    seats: review.seats.map((seat) => ({
      ...seat,
      net: 0,
      showedDown: false,
      holeCards: seat.displayName === 'You' ? seat.holeCards : null,
    })),
  };
}

/** As the API sends a hand still being played: not completed, no showdown, nets not yet settled. */
function inProgress(review: HandReviewResponse): HandReviewResponse {
  return { ...interrupted(review), hand: { ...review.hand, completedAt: null, heroNet: null } };
}

/** The replay's ring and the live table's, which must both be `cards`. */
function assertRings(played: Played, cards: readonly string[]): void {
  assert.deepEqual(sorted(ringed(played.review)), sorted(cards), 'the replay');
  assert.deepEqual(sorted(liveRing(played)), sorted(cards), 'the live table');
}

describe('the replay’s settled frame and the live table', () => {
  it('rings the winner’s best five at a showdown, on the table (REGRESSION)', () => {
    // You hold 9h 8h on Ah 5h 2c 7d Kh: a heart flush, A-K-9-8-5. Quartile's A-K showed and lost.
    const names = ringedOnTable(REVIEW_HAND_SHOWDOWN, (steps) => steps - 1);
    assert.equal(names.length, 5, names.join(' | '));
    for (const rank of ['ace', 'king', 'nine', 'eight', 'five']) {
      assert.ok(
        names.some((name) => name.toLowerCase().startsWith(rank) && name.toLowerCase().includes('heart')),
        `${rank} of hearts is not ringed: ${names.join(' | ')}`,
      );
    }
  });

  it('rings nothing before the hand has settled', () => {
    assert.deepEqual(
      ringedOnTable(REVIEW_HAND_SHOWDOWN, (steps) => steps - 2),
      [],
    );
  });

  it('never rings a covering stack that lost and was paid its own uncalled chips back (REGRESSION)', () => {
    assert.deepEqual(netsOf(COVERING_LOSS), [-300, 300]);
    assertRings(COVERING_LOSS, ['Ah', 'Kh', 'As', 'Kd', '9c']);
    assert.deepEqual(netsOf(COVERING_LOSS_THREE_WAY), [102, -100, -2]);
    assertRings(COVERING_LOSS_THREE_WAY, ['Ad', 'As', '7h', '9s', '5h']);
  });

  it('rings both tied hands when the odd chip leaves one at 0 and the other at +1', () => {
    assert.deepEqual(netsOf(ODD_CHIP_CHOP), [0, -1, 1], 'the engine no longer settles this as an odd chip');
    assertRings(ODD_CHIP_CHOP, ['Ac', 'Kd', 'Qh', '9h', '8h', 'Ac', 'Kd', 'Qh', '9s', '8s']);
  });

  it('rings a side-pot winner who finished down', () => {
    assert.deepEqual(netsOf(SIDE_POT), [400, -180, -220]);
    assertRings(SIDE_POT, ['Ad', 'As', '9s', '7h', '4d', 'Kc', 'Kd', '9s', '7h', '4d']);
  });

  it('rings both hands of a heads-up chop', () => {
    assert.deepEqual(netsOf(HEADS_UP_CHOP), [0, 0]);
    assertRings(HEADS_UP_CHOP, ['Ac', 'Kd', 'Qh', '9h', '8h', 'Ac', 'Kd', 'Qh', '9s', '8s']);
  });

  it('rings the board once for each winner when the board plays', () => {
    const board = ['Ah', 'Kd', 'Qc', 'Js', 'Tc'];
    assertRings(BOARD_PLAYS, [...board, ...board]);
    assert.deepEqual(netsOf(ALL_IN_BLIND_CHOP), [0, 0, 0]);
    assertRings(ALL_IN_BLIND_CHOP, [...board, ...board, ...board]);
  });

  it('rings the kicker that decided it, and nothing of the hand it beat', () => {
    assertRings(KICKER, ['Ad', 'Kc', 'Ah', '8d', '5c']);
  });

  it('rings the winner and not the all-in loser with antes', () => {
    assert.deepEqual(netsOf(ANTE_ALL_IN), [-75, -100, 175]);
    assertRings(ANTE_ALL_IN, ['Ah', 'Kh', 'As', 'Kd', '9c']);
  });

  it('rings the winner and not the short all-in caller at blinds of thousands', () => {
    assert.deepEqual(netsOf(BIG_BLINDS_SHORT_CALL), [14_000, -14_000]);
    assertRings(BIG_BLINDS_SHORT_CALL, ['Ah', 'Kh', 'As', 'Kd', '9c']);
  });

  it('rings the winner when the blinds were all in as they posted and nobody decided anything', () => {
    assert.equal(NO_DECISIONS.review.decisions.length, 0);
    assertRings(NO_DECISIONS, ['Ad', 'Kc', 'Ah', '8d', '5c']);
  });

  it('rings nothing in a hand won without a showdown, though a board was dealt', () => {
    assert.equal(RIVER_FOLD_OUT.review.hand.board?.length, 5);
    assert.ok((RIVER_FOLD_OUT.review.seats[0]?.net ?? 0) > 0, 'you won it');
    assertRings(RIVER_FOLD_OUT, []);
  });

  it('rings nothing in an interrupted hand or one still being played', () => {
    assert.deepEqual(ringed(interrupted(KICKER.review)), []);
    assert.deepEqual(ringed(inProgress(KICKER.review)), []);
  });

  it('rings exactly the seats the API names, and nothing from an API that names none', () => {
    const { review } = KICKER;
    assert.deepEqual(
      sorted(ringed({ ...review, showdownWinners: [1] })),
      sorted(['As', 'Qd', 'Ah', '8d', '5c']),
    );
    const { showdownWinners: _, ...older } = review;
    assert.deepEqual(ringed(older as HandReviewResponse), []);
  });

  it('rings nothing, and does not throw, when a winner’s cards or a river card is missing', () => {
    const { review } = KICKER;
    const cardless: HandReviewResponse = {
      ...review,
      seats: review.seats.map((seat) => (seat.seat === 0 ? { ...seat, holeCards: null } : seat)),
    };
    const shortBoard: HandReviewResponse = {
      ...review,
      hand: { ...review.hand, board: review.hand.board?.slice(0, 4) ?? null },
    };
    // Two winners, so dropping one winner's cards cannot pass for ringing nobody.
    const chop = HEADS_UP_CHOP.review;
    const oneCardless: HandReviewResponse = {
      ...chop,
      seats: chop.seats.map((seat) => (seat.seat === 0 ? { ...seat, holeCards: null } : seat)),
    };
    assert.deepEqual(ringed(cardless), []);
    assert.deepEqual(ringed(oneCardless), []);
    assert.deepEqual(ringed(shortBoard), []);
  });
});
