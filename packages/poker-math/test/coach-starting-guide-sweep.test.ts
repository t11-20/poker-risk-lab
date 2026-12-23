/** Random preflop decisions dealt and played in the engine, held to what the guide may never do. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import {
  type Action,
  applyAction,
  createDeterministicRandomForTests,
  type HandState,
  type PlayerView,
  redactFor,
  startHand,
} from '@prl/poker-engine';
import { buildCoachReport } from '../src/coach.ts';
import { coachInputFor } from '../src/coach-view.ts';
import { cardsOf, spotOf } from './support/live-preflop.ts';

/** A repeatable stream of whole numbers below `size`, apart from the engine's own shuffle. */
function dice(seed: number): (size: number) => number {
  let state = seed;
  return (size) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * size);
  };
}

/** Raises and all-ins are frequent, because the guide's floor needs several large bets to matter. */
function randomAction(view: PlayerView, roll: (size: number) => number): Action {
  const sized = view.legalActions.find((entry) => entry.type === 'raise');
  const passive = view.legalActions.find((entry) => entry.type === 'call' || entry.type === 'check');
  const die = roll(20);
  if (sized !== undefined && die < 7) {
    const { minTo = 0, maxTo = 0 } = sized;
    const to = die < 3 ? maxTo : minTo + roll(Math.min(maxTo - minTo, 90) + 1);
    return { type: 'raise', to };
  }
  if (passive?.type === 'check') return { type: 'check' };
  return passive !== undefined && die < 16 ? { type: 'call' } : { type: 'fold' };
}

function* pricedDecisions(hands: number): Generator<PlayerView> {
  const roll = dice(20_261_223);
  for (let hand = 0; hand < hands; hand += 1) {
    const seats = 2 + roll(5);
    const most = [60, 400, 2_500][roll(3)] ?? 0;
    let state: HandState = startHand({
      handId: `sweep_${hand}`,
      roomId: 'sweep',
      handNumber: 1,
      config: {
        smallBlind: roll(2) === 0 ? 5 : 9,
        bigBlind: 10,
        ante: roll(3),
        maxSeats: 6,
        actionTimeoutSeconds: 30,
      },
      buttonSeat: roll(seats),
      seats: Array.from({ length: seats }, (_, seat) => ({
        seat,
        playerId: `p${seat}`,
        stack: 10 + roll(most - 9),
      })),
      random: createDeterministicRandomForTests(hand),
    }).state;
    while (state.toAct !== null && state.street === 'preflop') {
      const view = redactFor(state, { viewerSeat: state.toAct });
      if (view.amountToCall > 0) yield view;
      state = applyAction(state, state.toAct, randomAction(view, roll)).state;
    }
  }
}

it('never folds aces or kings before the flop, and never plays the weakest hands on a guide reading', () => {
  let decisions = 0;
  let guided = 0;
  let onTheFloor = 0;
  for (const view of pricedDecisions(500)) {
    const spot = spotOf(view);
    const read = (label: string) =>
      buildCoachReport(coachInputFor({ ...spot, heroCards: cardsOf(label), samples: 40 })).suggestion;
    const where = (label: string) => `${label} to call ${view.amountToCall}: ${JSON.stringify(view.actions)}`;
    for (const label of ['AA', 'KK']) {
      const { action, basis, reason } = read(label);
      assert.notEqual(action, 'fold', where(label));
      if (basis === 'starting-guide') guided += 1;
      if (reason.endsWith('The guide plays aces and kings against any bet.')) onTheFloor += 1;
    }
    for (const label of ['72o', '32o', 'J2o']) {
      const { action, basis } = read(label);
      assert.ok(basis !== 'starting-guide' || action === 'fold', where(label));
    }
    decisions += 1;
  }
  assert.ok(decisions >= 2_000, `${decisions} decisions`);
  assert.ok(guided >= 3_000, `${guided} guide readings`);
  assert.ok(onTheFloor >= 5, `${onTheFloor} readings that only the floor plays`);
});
