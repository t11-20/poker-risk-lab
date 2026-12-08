/**
 * The replay's settled frame rings each awarded showdown hand's best five, as the live table rings
 * `result.awards`. The hands are played on the real engine, and each expected ring is the engine's own
 * `bestFive` for the seats its `awards` name, so the oracle is the settlement the live table rang.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { cardToString } from '@prl/poker-engine';
import { createElement, type ReactElement } from 'react';
import { REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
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

/** What the live table rings: every showdown seat the engine paid, in seat order, five cards each. */
function liveTableRing({ state }: Played): readonly string[] {
  const result = state.result;
  assert.ok(result !== null, 'the hand did not settle');
  const paid = new Set(result.awards.map((award) => award.seat));
  return result.showdowns
    .filter((showdown) => paid.has(showdown.seat))
    .sort((a, b) => a.seat - b.seat)
    .flatMap((showdown) => showdown.bestFive.map(cardToString));
}

/** Order-free, for an expectation typed by hand. The live-table comparison pins the order. */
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

/**
 * The small blind is all in for its 1 and the board plays for all three. Splitting the 3 posted as 0
 * and 3 settles to the same nets with the small blind paid nothing, so the payload cannot say who won.
 */
const UNKNOWABLE_SPLIT = playHand({
  stacks: [200, 1, 200],
  blinds: [1, 2],
  buttonSeat: 0,
  hole: { 0: '3c 2c', 1: '4d 3h', 2: '7s 6s' },
  board: 'Ah Kd Qc Js Tc',
  actions: [[0, call], [2, check], ...checkedDown([2, 0])],
  viewerSeat: 0,
});

/** Too many chips of blinds to try every split, so the replay reads each blind's post off the betting. */
const BIG_BLINDS = [10_000, 20_000] as const;

const BIG_HEADS_UP_CHOP = playHand({
  stacks: [400_000, 400_000],
  blinds: BIG_BLINDS,
  buttonSeat: 0,
  hole: { 0: '9h 8h', 1: '9s 8s' },
  board: 'Ac Kd Qh 5c 4s',
  actions: [[0, call], [1, check], ...checkedDown([1, 0])],
  viewerSeat: 1,
});

/** The button raises, the small blind folds and the big blind calls and loses. */
const BIG_RAISED = playHand({
  stacks: [400_000, 400_000, 400_000],
  blinds: BIG_BLINDS,
  buttonSeat: 0,
  hole: { 0: 'Ad Kc', 1: '7c 6c', 2: 'As Qd' },
  board: 'Ah 8d 5c 3s 2h',
  actions: [[0, raise(60_000)], [1, fold], [2, call], ...checkedDown([2, 0])],
  viewerSeat: 2,
});

/** `UNKNOWABLE_SPLIT` at stakes where the betting, not a search, says the small blind posted its stack. */
const BIG_ALL_IN_BLIND = playHand({
  stacks: [400_000, 10_000, 400_000],
  blinds: BIG_BLINDS,
  buttonSeat: 0,
  hole: { 0: '3c 2c', 1: '4d 3h', 2: '7s 6s' },
  board: 'Ah Kd Qc Js Tc',
  actions: [[0, call], [2, check], ...checkedDown([2, 0])],
  viewerSeat: 0,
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

describe('the replay’s settled frame', () => {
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

  it('rings both tied hands when the odd chip leaves one at 0 and the other at +1 (REGRESSION)', () => {
    assert.deepEqual(netsOf(ODD_CHIP_CHOP), [0, -1, 1], 'the engine no longer settles this as an odd chip');
    assert.deepEqual(
      sorted(ringed(ODD_CHIP_CHOP.review)),
      sorted(['Ac', 'Kd', 'Qh', '9h', '8h', 'Ac', 'Kd', 'Qh', '9s', '8s']),
    );
    assert.deepEqual(ringed(ODD_CHIP_CHOP.review), liveTableRing(ODD_CHIP_CHOP));
  });

  it('rings a side-pot winner who finished down (REGRESSION)', () => {
    assert.deepEqual(netsOf(SIDE_POT), [400, -180, -220]);
    assert.deepEqual(
      sorted(ringed(SIDE_POT.review)),
      sorted(['Ad', 'As', '9s', '7h', '4d', 'Kc', 'Kd', '9s', '7h', '4d']),
    );
    assert.deepEqual(ringed(SIDE_POT.review), liveTableRing(SIDE_POT));
  });

  it('rings both hands of a heads-up chop with no dead money (REGRESSION)', () => {
    assert.deepEqual(netsOf(HEADS_UP_CHOP), [0, 0]);
    assert.deepEqual(
      sorted(ringed(HEADS_UP_CHOP.review)),
      sorted(['Ac', 'Kd', 'Qh', '9h', '8h', 'Ac', 'Kd', 'Qh', '9s', '8s']),
    );
    assert.deepEqual(ringed(HEADS_UP_CHOP.review), liveTableRing(HEADS_UP_CHOP));
  });

  it('rings the board once for each winner when the board plays', () => {
    const board = ['Ah', 'Kd', 'Qc', 'Js', 'Tc'];
    assert.deepEqual(sorted(ringed(BOARD_PLAYS.review)), sorted([...board, ...board]));
    assert.deepEqual(ringed(BOARD_PLAYS.review), liveTableRing(BOARD_PLAYS));
  });

  it('rings the kicker that decided it, and nothing of the hand it beat', () => {
    assert.deepEqual(sorted(ringed(KICKER.review)), sorted(['Ad', 'Kc', 'Ah', '8d', '5c']));
    assert.deepEqual(ringed(KICKER.review), liveTableRing(KICKER));
  });

  it('rings nothing in a hand won without a showdown, though a board was dealt', () => {
    assert.equal(RIVER_FOLD_OUT.review.hand.board?.length, 5);
    assert.ok((RIVER_FOLD_OUT.review.seats[0]?.net ?? 0) > 0, 'you won it');
    assert.deepEqual(ringed(RIVER_FOLD_OUT.review), []);
  });

  it('rings nothing in an interrupted hand or one still being played', () => {
    assert.deepEqual(ringed(interrupted(KICKER.review)), []);
    assert.deepEqual(ringed(inProgress(KICKER.review)), []);
  });

  it('rings nothing when a settlement re-run cannot reproduce the recorded nets', () => {
    const { review } = KICKER;
    const tampered: HandReviewResponse = {
      ...review,
      // One chip moved from the winner to the loser: still a winner on the old `net > 0` reading.
      seats: review.seats.map((seat) => ({ ...seat, net: seat.net + ([-1, 1, 0][seat.seat] ?? 0) })),
    };
    assert.deepEqual(ringed(tampered), []);
  });

  it('rings nothing when the blinds’ split leaves who was paid open', () => {
    assert.deepEqual(netsOf(UNKNOWABLE_SPLIT), [0, 0, 0]);
    assert.deepEqual(ringed(UNKNOWABLE_SPLIT.review), []);
  });
  it('reads each blind’s post off the betting when the blinds are too big to search', () => {
    for (const played of [BIG_HEADS_UP_CHOP, BIG_RAISED, BIG_ALL_IN_BLIND]) {
      assert.ok((played.review.decisions[0]?.potBefore ?? 0) > 5_000, 'below the split search cap');
      assert.ok(liveTableRing(played).length >= 5, 'the live table rang nothing');
      assert.deepEqual(ringed(played.review), liveTableRing(played));
    }
  });

  it('rings nothing, and does not throw, when a shown hand, a river card or the preflop is missing', () => {
    const { review } = KICKER;
    const cardless: HandReviewResponse = {
      ...review,
      seats: review.seats.map((seat) => (seat.seat === 0 ? { ...seat, holeCards: null } : seat)),
    };
    const shortBoard: HandReviewResponse = {
      ...review,
      hand: { ...review.hand, board: review.hand.board?.slice(0, 4) ?? null },
    };
    const noPreflop: HandReviewResponse = {
      ...HEADS_UP_CHOP.review,
      decisions: HEADS_UP_CHOP.review.decisions.filter((decision) => decision.street !== 'preflop'),
    };
    assert.deepEqual(ringed(cardless), []);
    assert.deepEqual(ringed(shortBoard), []);
    assert.deepEqual(ringed(noPreflop), [], 'no preflop decision to find the blinds from');
  });

  it('rings nothing when no decision says where the blinds sat', () => {
    assert.equal(NO_DECISIONS.review.decisions.length, 0);
    assert.ok(liveTableRing(NO_DECISIONS).length > 0, 'the engine settled no showdown');
    assert.deepEqual(ringed(NO_DECISIONS.review), []);
  });
});
