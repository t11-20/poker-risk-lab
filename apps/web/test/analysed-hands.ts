/**
 * Hands the engine deals and random players act in, with the reader's decisions read by the real Coach under
 * the live policy. For tests that need the reports a review gets rather than rows typed in.
 */

import type { CoachReport, HandReviewResponse } from '@prl/contracts';
import {
  type Action,
  applyAction,
  createDeterministicRandomForTests,
  type HandState,
  type LegalAction,
  redactFor,
  startHand,
} from '@prl/poker-engine';
import { buildCoachReport, coachInputFor, coachSpotForView, LIVE_COACH_POLICY } from '@prl/poker-math';
import { settledReview } from './engine-review.ts';

const VIEWER = 0;

/** A small deterministic generator, so a failing hand can be dealt again from its seed. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Half the reader's sizes are ones the Coach priced and half are not, as the slider allows. */
function actionFrom(legal: readonly LegalAction[], report: CoachReport | null, random: () => number): Action {
  // Folds end a hand before it has anything to compare, so they come up less often.
  const offered = legal.filter((entry) => entry.type !== 'fold' || random() < 0.35);
  const pick = offered[Math.floor(random() * offered.length)] ?? legal[0];
  if (pick === undefined) throw new Error('nobody can act');
  if (pick.type !== 'bet' && pick.type !== 'raise') return { type: pick.type };
  const { minTo = 0, maxTo = 0 } = pick;
  const priced = (report?.candidates ?? []).flatMap((row) =>
    row.action === pick.type && row.to !== undefined && row.to >= minTo && row.to <= maxTo ? [row.to] : [],
  );
  const to = priced[Math.floor(random() * priced.length)];
  if (to !== undefined && random() < 0.5) return { type: pick.type, to };
  return { type: pick.type, to: minTo + Math.floor(random() * Math.min(maxTo - minTo + 1, 120)) };
}

export function analysedHand(seed: number): HandReviewResponse {
  const random = rng(seed);
  const stacks = Array.from({ length: 2 + (seed % 3) }, () => 400 + Math.floor(random() * 1600));
  let state: HandState = startHand({
    handId: `hand_${seed}`,
    roomId: 'room_analysed',
    handNumber: seed,
    config: { smallBlind: 10, bigBlind: 20, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
    buttonSeat: seed % stacks.length,
    seats: stacks.map((stack, seat) => ({ seat, playerId: `p${seat}`, stack })),
    random: createDeterministicRandomForTests(seed),
  }).state;
  const forcedBets = stacks.map((_, seat) => ({
    seat,
    amount: state.forcedBets.reduce((sum, bet) => sum + (bet.seat === seat ? bet.amount : 0), 0),
  }));
  const analyses = new Map<number, CoachReport>();
  while (state.result === null && state.toAct !== null) {
    const seat = state.toAct;
    const view = redactFor(state, { viewerSeat: seat });
    let report: CoachReport | null = null;
    if (seat === VIEWER) {
      const reading = coachSpotForView(view, LIVE_COACH_POLICY);
      if (reading.kind !== 'spot') throw new Error(`seed ${seed}: the Coach refused the reader's own spot`);
      report = buildCoachReport(coachInputFor(reading.spot));
    }
    state = applyAction(state, seat, actionFrom(view.legalActions, report, random)).state;
    const taken = state.actions.at(-1);
    if (report !== null && taken !== undefined) analyses.set(taken.sequence, report);
  }
  const review = settledReview(state, VIEWER, stacks);
  return {
    ...review,
    forcedBets,
    decisions: review.decisions.map((decision) => ({
      ...decision,
      analysis: analyses.get(decision.sequence) ?? null,
    })),
  };
}
