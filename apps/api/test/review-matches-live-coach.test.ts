/**
 * The hand review reads a decision exactly as the live Coach did. Seeded hands are played in the engine,
 * archived as rows, and every decision is rebuilt from the rows and compared with the view the seat acted
 * on. Uneven stacks, antes and dead small blinds are dealt on purpose, because short all-ins are where a
 * replay's legal actions and minimum raise drift from the engine's.
 */

import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { CoachReport } from '@prl/contracts';
import type { Action, HandState, PlayerView, SeatIndex } from '@prl/poker-engine';
import {
  applyAction,
  createDeterministicRandomForTests,
  legalActions,
  mayRaise,
  redactFor,
  seatAt,
  startHand,
} from '@prl/poker-engine';
import { buildCoachReport, coachInputFor, coachSpotForView, LIVE_COACH_POLICY } from '@prl/poker-math';
import {
  buildComparisonDecisions,
  buildHandReview,
  buildHandReviewOn,
  type SkippedAnalysis,
} from '../src/review/build-review.ts';
import type { CoachTask } from '../src/workers/equity-worker.ts';
import { coachTaskForView } from '../src/ws/router.ts';
import { type PersistedHand, persistedFrom, type SeatFixture } from './helpers/hand-rows.ts';

const HANDS = 400;
/** Whole reports sample 2,000 run-outs each, so only this many hands compare those too. */
const REPORTED_HANDS = 20;
const MAX_SEATS = 6;
const NO_CAP = { budgetMs: 600_000, maxAnalysedDecisions: 1_000 } as const;

interface Decision {
  readonly seat: SeatIndex;
  /** What the live table sent this seat before it acted. */
  readonly view: PlayerView;
  /** The bet level is above the last complete raise, so a short all-in is in front of this seat. */
  readonly facesShortAllIn: boolean;
  /** The seat has already acted and nothing since then gives it the right to raise again. */
  readonly raiseWithheld: boolean;
}

interface PlayedHand {
  readonly rows: PersistedHand;
  readonly decisions: readonly Decision[];
  readonly names: ReadonlyMap<number, string>;
}

interface Game {
  readonly stacks: readonly number[];
  readonly antes: readonly number[];
}

/** No stack is as small as an ante, so nobody is all-in before the blinds are posted. */
const USUAL: Game = { stacks: [4, 25, 37, 60, 95, 140, 230, 400, 1_000], antes: [1, 0, 0, 0] };
const ANTES_BUST_SEATS: Game = { stacks: [1, 3, 5, 10, 25, 60, 230], antes: [1, 5, 10] };

/** Every hand plays to the end. The mix leans on raises, and on all-ins from seats of every depth. */
function play(index: number, game: Game): PlayedHand {
  const random = createDeterministicRandomForTests(1_000 + index);
  const pick = <T>(items: readonly T[]): T => items[random.nextInt(items.length)] as T;

  const seats: SeatIndex[] = [0, 1, 2, 3, 4, 5];
  const players = 2 + (index % 5);
  while (seats.length > players) seats.splice(random.nextInt(seats.length), 1);
  const fixtures: SeatFixture[] = seats.map((seat) => ({
    seat,
    userId: `usr_reviewlive${seat}`,
    // Two seats share a name, which the live Coach tells apart by seat number.
    displayName: seat < 2 ? 'Alex' : `Player ${seat}`,
    stack: pick(game.stacks),
  }));

  const buttonSeat = pick(seats);
  const afterButton = seats.find((seat) => seat > buttonSeat) ?? (seats[0] as SeatIndex);
  const deadSmallBlind = players > 2 && index % 7 === 0;
  let state = startHand({
    handId: `hand_reviewlive${index}`,
    roomId: 'room_reviewlive',
    handNumber: index + 1,
    config: {
      smallBlind: 5,
      bigBlind: 10,
      ante: game.antes[index % game.antes.length] ?? 0,
      maxSeats: MAX_SEATS,
      actionTimeoutSeconds: 30,
    },
    buttonSeat,
    seats: fixtures.map(({ seat, userId, stack }) => ({ seat, playerId: userId, stack })),
    random,
    ...(deadSmallBlind ? { blinds: { smallBlindSeat: null, bigBlindSeat: afterButton } } : {}),
  }).state;

  const decisions: Decision[] = [];
  while (state.toAct !== null) {
    const seat = state.toAct;
    decisions.push({
      seat,
      view: redactFor(state, { viewerSeat: seat }),
      facesShortAllIn: state.betLevel > state.lastFullRaiseBetLevel,
      raiseWithheld: !mayRaise(state, seatAt(state, seat)),
    });
    state = applyAction(state, seat, chooseAction(state, seat, random)).state;
  }
  return {
    rows: persistedFrom(state, fixtures),
    decisions,
    names: new Map(fixtures.map(({ seat, displayName }) => [seat, displayName])),
  };
}

function chooseAction(state: HandState, seat: SeatIndex, random: { nextInt(limit: number): number }): Action {
  const legal = legalActions(state, seat);
  const sized = legal.find((entry) => entry.type === 'bet' || entry.type === 'raise');
  const roll = random.nextInt(100);
  if (sized !== undefined && roll < 40) {
    const { minTo = 0, maxTo = 0 } = sized;
    // The minimum, all in, or a size between, capped so a deep stack does not end every hand at once.
    const span = Math.min(maxTo - minTo, 60);
    const to = roll < 12 ? minTo : roll < 22 ? maxTo : minTo + random.nextInt(span + 1);
    return { type: sized.type as 'bet' | 'raise', to };
  }
  if (roll > 88 && legal.some((entry) => entry.type === 'call')) return { type: 'fold' };
  return { type: legal.some((entry) => entry.type === 'check') ? 'check' : 'call' };
}

/** The fields the Coach reads off a view, plus the ones that decide what a seat may do. */
function coachFields(view: PlayerView): unknown {
  return {
    street: view.street,
    board: view.board,
    potTotal: view.potTotal,
    betLevel: view.betLevel,
    amountToCall: view.amountToCall,
    minimumRaiseTo: view.minimumRaiseTo,
    legalActions: view.legalActions,
    seats: view.seats.map(
      ({ seat, status, stack, committedThisStreet, committedTotal, isSelf, holeCards }) => ({
        seat,
        status,
        stack,
        committedThisStreet,
        committedTotal,
        isSelf,
        // The viewer sees no cards but their own, whoever acts, so only other seats are compared.
        othersCards: isSelf ? null : holeCards,
      }),
    ),
  };
}

function reviewInputFor(hand: PlayedHand, seat: SeatIndex) {
  const { rows } = hand;
  return {
    hand: rows.hand,
    seats: rows.seats,
    actions: rows.actions,
    viewerUserId: `usr_reviewlive${seat}`,
    maxPotAfter: rows.hand.max_pot_after,
  };
}

function rebuiltViews(hand: PlayedHand) {
  return buildComparisonDecisions({
    ...reviewInputFor(hand, hand.decisions[0]?.seat ?? 0),
    budgetMs: 0,
    maxAnalysedDecisions: 0,
    analyse: () => Promise.reject(new Error('unreachable: nothing may be analysed')),
  });
}

interface SentTasks {
  readonly review: readonly CoachTask[];
  readonly live: readonly CoachTask[];
  readonly skipped: readonly SkippedAnalysis[];
}

/** One seat's decisions as calculator tasks: from the stored rows, and from the views it was sent. */
async function tasksOf(hand: PlayedHand, seat: SeatIndex): Promise<SentTasks> {
  const review: CoachTask[] = [];
  const skipped: SkippedAnalysis[] = [];
  const onAnalysisSkipped = (detail: SkippedAnalysis): void => {
    skipped.push(detail);
  };
  await buildHandReviewOn(reviewInputFor(hand, seat), { ...NO_CAP, onAnalysisSkipped }, (task) => {
    review.push(task);
    return Promise.reject(new Error('the task is all this test reads'));
  });
  const live = hand.decisions
    .filter((decision) => decision.seat === seat)
    .map(({ view }) => coachTaskForView(view, { samples: LIVE_COACH_POLICY.samples, names: hand.names }));
  return { review, live, skipped };
}

const seatsDeciding = (hand: PlayedHand): ReadonlySet<SeatIndex> =>
  new Set(hand.decisions.map((decision) => decision.seat));

/** What the live Coach reports on a view, by the path `apps/bot` runs in process. */
function liveReport(view: PlayerView, names: ReadonlyMap<number, string>): CoachReport {
  const reading = coachSpotForView(view, LIVE_COACH_POLICY, (seat) => names.get(seat));
  assert.ok(reading.kind === 'spot', 'the live Coach refused a view its seat acted on');
  return buildCoachReport(coachInputFor(reading.spot));
}

/** The parts D4 names, first, so a failure prints a reading rather than a whole report. */
function readingOf(report: CoachReport): unknown {
  return {
    action: report.suggestion.action,
    sizeRange: report.suggestion.sizeRange,
    priced: report.candidates.map(({ action, to }) => ({ action, to })),
    share: report.equity.heroEquity,
  };
}

const hands: PlayedHand[] = [];
before(() => {
  for (let index = 0; index < HANDS; index++) {
    const hand = play(index, USUAL);
    // Blinds and antes alone can end the betting, and then nobody decided anything.
    if (hand.decisions.length > 0) hands.push(hand);
  }
});

describe('a reviewed decision is the decision the live Coach read', () => {
  it('deals the hands that could tell the two apart', () => {
    const all = hands.flatMap((hand) => hand.decisions);
    const raised = all.filter(({ view }) => view.minimumRaiseTo - view.betLevel > view.config.bigBlind);
    assert.ok(hands.length > HANDS * 0.9, `only ${hands.length} hands had a decision`);
    assert.ok(raised.length > 200, `only ${raised.length} decisions faced a raise above the minimum`);
    const short = all.filter((decision) => decision.facesShortAllIn);
    assert.ok(short.length > 50, `only ${short.length} decisions faced a short all-in`);
    const withheld = all.filter((decision) => decision.raiseWithheld);
    assert.ok(withheld.length > 5, `only ${withheld.length} decisions had their raise withheld`);
  });

  it('rebuilds the view each seat acted on', async () => {
    let compared = 0;
    for (const hand of hands) {
      const rebuilt = await rebuiltViews(hand);
      assert.ok(rebuilt !== null, `${hand.rows.hand.id} could not be replayed`);
      assert.equal(rebuilt.decisions.length, hand.decisions.length);
      for (const [index, { view }] of hand.decisions.entries()) {
        const replayed: PlayerView | undefined = rebuilt.decisions[index]?.view;
        assert.ok(replayed !== undefined);
        assert.deepEqual(coachFields(replayed), coachFields(view), `${view.handId}, decision ${index + 1}`);
        compared += 1;
      }
    }
    assert.ok(compared > 2_000, `compared only ${compared} decisions`);
  });

  it('sends the calculator the task the live table sent', async () => {
    let compared = 0;
    for (const hand of hands) {
      for (const seat of seatsDeciding(hand)) {
        const { review, live } = await tasksOf(hand, seat);
        assert.deepEqual(review, live, `${hand.rows.hand.id}, seat ${seat}`);
        compared += review.length;
      }
    }
    assert.ok(compared > 2_000, `compared only ${compared} tasks`);
  });

  it('reports what the live Coach reported, plus the one sentence that says so', () => {
    let compared = 0;
    let guided = 0;
    for (const hand of hands.slice(0, REPORTED_HANDS)) {
      const seat = hand.decisions[0]?.seat ?? 0;
      const skipped: SkippedAnalysis[] = [];
      const review = buildHandReview(reviewInputFor(hand, seat), {
        ...NO_CAP,
        onAnalysisSkipped: (detail) => skipped.push(detail),
      });
      assert.deepEqual(skipped, [], hand.rows.hand.id);
      for (const [index, decision] of hand.decisions.entries()) {
        const reviewed = review.decisions[index]?.analysis ?? null;
        if (decision.seat !== seat) {
          assert.equal(reviewed, null, 'another seat’s decision was analysed');
          continue;
        }
        const where = `${hand.rows.hand.id}, decision ${index + 1}`;
        const live = liveReport(decision.view, hand.names);
        assert.ok(reviewed !== null, where);
        assert.deepEqual(readingOf(reviewed), readingOf(live), where);
        const added =
          'The review assumes what the live Coach assumed: each opponent holds one of the strongest ' +
          '40% of starting hands. That is a guess, not a read of their cards.';
        assert.deepEqual(reviewed, { ...live, assumptions: [...live.assumptions, added] }, where);
        compared += 1;
        if (reviewed.suggestion.basis === 'starting-guide') guided += 1;
      }
    }
    assert.ok(compared > REPORTED_HANDS, `compared only ${compared} reports`);
    assert.ok(guided > 5, `only ${guided} of them read the starting guide`);
  });

  /**
   * An ante can take the whole stack of the seat before the opener, so that seat may have been skipped. The
   * recorded pot shows whether it posted the big blind, and a pot that fits neither reading is refused.
   */
  it('matches every hand whose antes broke a seat, and refuses only a pot that fits no blinds', async () => {
    const seen = { broke: 0, matched: 0, refused: 0, compared: 0 };
    for (let index = 0; index < HANDS * 2; index++) {
      const hand = play(index, ANTES_BUST_SEATS);
      const { seats, hand: row, actions } = hand.rows;
      const { ante } = row.config as { readonly ante: number };
      const opener = seats.findIndex((seat) => seat.seat === actions[0]?.seat);
      const brokeBeforeOpener = seats.length > 2 && (seats.at(opener - 1)?.starting_stack ?? 0) <= ante;
      for (const seat of seatsDeciding(hand)) {
        const { review, live, skipped } = await tasksOf(hand, seat);
        seen.compared += review.length;
        if (brokeBeforeOpener) seen.broke += 1;
        if (review.length === 0 && live.length > 0) {
          assert.ok(brokeBeforeOpener, `${row.id}: refused with no ante to blame`);
          assert.equal(skipped.length, live.length);
          assert.ok(skipped.every(({ reason }) => reason === 'the situation could not be reconstructed'));
          assert.equal(await rebuiltViews(hand), null, row.id);
          seen.refused += 1;
          continue;
        }
        assert.deepEqual(review, live, `${row.id}, seat ${seat}`);
        if (brokeBeforeOpener) seen.matched += 1;
      }
    }
    assert.ok(seen.matched > 200 && seen.refused > 20, JSON.stringify(seen));
    assert.ok(seen.compared > 500, JSON.stringify(seen));
  });
});
