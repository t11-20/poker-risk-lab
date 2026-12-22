/** The sentence at the top of a review, read off hands the real engine settled. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { evaluate, parseCards } from '@prl/poker-engine';
import { plainHandName } from '../src/lib/hand-name.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
import { handStory } from '../src/lib/hand-story.ts';
import { playHand } from './engine-review.ts';

const check = { type: 'check' } as const;
const call = { type: 'call' } as const;
const fold = { type: 'fold' } as const;

/** Button seat 0, blinds in seats 1 and 2, checked down after everyone calls. */
function checkedDown(hole: Readonly<Record<number, string>>, board: string, viewerSeat = 0) {
  return playHand({
    stacks: [1_000, 1_000, 1_000],
    blinds: [5, 10],
    buttonSeat: 0,
    hole,
    board,
    viewerSeat,
    actions: [
      [0, call],
      [1, fold],
      [2, check],
      ...[1, 2, 3].flatMap(() => [[2, check] as const, [0, check] as const]),
    ],
  }).review;
}

const HOLE = { 0: '7c 7d', 1: '3c 4d', 2: 'Ah Qd' };

describe('the plain name of a hand', () => {
  for (const [cards, name] of [
    ['7c 7d Ks 9h 4s 2c 3h', 'a pair of sevens'],
    ['Ah Qd Ks 9h 4s 2c 3h', 'no pair, ace high'],
    ['Kh Kd 3s 3h 4s 9c Jh', 'two pair, kings and threes'],
    ['5h 5d 5s 3h 4s 9c Jh', 'three fives'],
    ['5h 5d 5s 5c 4s 9c Jh', 'four fives'],
    ['5h 6d 7s 8h 9s Kc Kh', 'a straight, nine high'],
    ['Ah 6h 7h 8h 2h Kc Kd', 'a flush, ace high'],
    ['Kh Kd Ks 3h 3s 9c Jh', 'a full house, kings full of threes'],
  ] as const) {
    it(name, () => assert.equal(plainHandName(evaluate(parseCards(cards))), name));
  }
});

describe('the sentence at the top of a review', () => {
  it('says what won and what it beat', () => {
    const review = checkedDown(HOLE, 'Ks 9h 4s 2c 3h');
    assert.equal(
      handStory(review, 0),
      'You won 15 units. You had a pair of sevens. Bot 2 had no pair, ace high.',
    );
  });

  it('says what you lost to', () => {
    const review = checkedDown(HOLE, 'As 9h 4s 2c 3h');
    assert.equal(
      handStory(review, 0),
      'You lost 10 units. You had a pair of sevens. Bot 2 had a pair of aces.',
    );
  });

  it('points to the other cards when both hands have one name', () => {
    const review = checkedDown({ 0: 'Kc Jd', 1: '3c 4d', 2: 'Kh Qd' }, 'Ks 9h 4s 2c 3h');
    assert.equal(
      handStory(review, 0),
      "You lost 10 units. You both had a pair of kings. Bot 2's other cards were higher.",
    );
  });

  it('does not call a split pot a win over anybody', () => {
    const review = checkedDown({ 0: 'Kc Jd', 1: '3c 4d', 2: 'Kh Jh' }, 'Ks 9h 4s 2c 3h');
    assert.equal(handStory(review, 0), 'You won 2 units. More than one player won part of the pot.');
  });

  it('says a fold and its price, and never the hand that was folded against', () => {
    const review = checkedDown(HOLE, 'Ks 9h 4s 2c 3h', 1);
    assert.equal(handStory(review, 1), 'You folded before the flop. This hand cost you 5 units.');
  });

  it('says when everyone else folded', () => {
    const { review } = playHand({
      stacks: [1_000, 1_000, 1_000],
      blinds: [5, 10],
      buttonSeat: 0,
      hole: HOLE,
      board: 'Ks 9h 4s 2c 3h',
      viewerSeat: 0,
      actions: [
        [0, { type: 'raise', to: 30 }],
        [1, fold],
        [2, fold],
      ],
    });
    assert.equal(handStory(review, 0), 'Everyone else folded, so you won 15 units.');
  });

  it('claims no result for a hand that has none', () => {
    const review = checkedDown(HOLE, 'Ks 9h 4s 2c 3h');
    assert.equal(handStory({ ...review, hand: { ...review.hand, completedAt: null } }, 0), null);
    assert.equal(
      handStory({ ...review, hand: { ...review.hand, interrupted: true } }, 0),
      'This hand stopped before it finished. Nobody won or lost units.',
    );
    assert.equal(handStory(review, null), null);
  });
});

describe('the blinds in a replay', () => {
  /** The big blind shoves over a shorter stack and loses, so most of the shove comes back to it. */
  const { review, state } = playHand({
    stacks: [200, 1_000, 1_000],
    blinds: [5, 10],
    buttonSeat: 0,
    hole: { 0: '7c 7d', 1: '3c 4d', 2: 'Ah Qd' },
    board: 'Ks 9h 4s 2c 3h',
    viewerSeat: 0,
    actions: [
      [0, call],
      [1, fold],
      [2, { type: 'raise', to: 1_000 }],
      [0, call],
    ],
  });
  const sent: HandReviewResponse = {
    ...review,
    forcedBets: state.seats.map(({ seat }) => ({
      seat,
      amount: state.forcedBets.filter((bet) => bet.seat === seat).reduce((sum, bet) => sum + bet.amount, 0),
    })),
  };

  it('are the ones the API sends when a losing shove was partly returned', () => {
    const replay = buildHandReplay(sent);
    assert.equal(replay.steps[0]?.view.config.smallBlind, 5);
    assert.equal(replay.steps[0]?.view.config.bigBlind, 10);
    assert.equal(replay.steps[0]?.view.amountToCall, 10);
    assert.equal(replay.forcedBetsApproximate, false);
    assert.equal(replay.potDerivationDisagrees, false);
  });

  it('are a guess without it, which is the fault this field removes', () => {
    assert.equal(buildHandReplay(review).forcedBetsApproximate, true);
  });
});
