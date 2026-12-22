/** Live preflop decisions, dealt and played in the engine, so a test reads the view the table would send. */

import {
  type Action,
  applyAction,
  createDeterministicRandomForTests,
  type PlayerView,
  redactFor,
  startHand,
} from '@prl/poker-engine';
import { type CoachSpot, coachSpotForView, LIVE_COACH_POLICY } from '../../src/coach-view.ts';
import { allHandClasses, type Combo, combosOfClass } from '../../src/ranges.ts';

export const fold: Action = { type: 'fold' };
export const call: Action = { type: 'call' };
export const raiseTo = (to: number): Action => ({ type: 'raise', to });

/** The view of the seat to act once `actions` have been played, first to act first. Seat 0 has the button. */
export function viewAfter(
  actions: readonly Action[],
  stacks: readonly number[] = Array(6).fill(1_000),
  smallBlind = 5,
  ante = 0,
) {
  let { state } = startHand({
    handId: 'hand_guide',
    roomId: 'room_guide',
    handNumber: 1,
    config: { smallBlind, bigBlind: 10, ante, maxSeats: 6, actionTimeoutSeconds: 30 },
    buttonSeat: 0,
    seats: stacks.map((stack, seat) => ({ seat, playerId: `p${seat}`, stack })),
    random: createDeterministicRandomForTests(1),
  });
  for (const action of actions) {
    if (state.toAct === null) throw new Error('the hand ended before the decision');
    state = applyAction(state, state.toAct, action).state;
  }
  if (state.toAct === null) throw new Error('the hand ended before the decision');
  return redactFor(state, { viewerSeat: state.toAct });
}

export function spotOf(view: PlayerView): CoachSpot {
  const reading = coachSpotForView(view, LIVE_COACH_POLICY);
  if (reading.kind === 'refused') throw new Error(`refused: ${reading.refusal.kind}`);
  return reading.spot;
}

/** One combination per class with the share of deals it stands for. The preflop ranking ignores suits. */
export const HANDS: readonly { readonly label: string; readonly cards: Combo; readonly weight: number }[] =
  allHandClasses().map((handClass) => {
    const [cards] = combosOfClass(handClass);
    if (cards === undefined) throw new Error(`no cards for ${handClass.label}`);
    return { label: handClass.label, cards, weight: handClass.comboCount / 13.26 };
  });

export function cardsOf(label: string): Combo {
  const hand = HANDS.find((entry) => entry.label === label);
  if (hand === undefined) throw new Error(`no class ${label}`);
  return hand.cards;
}
