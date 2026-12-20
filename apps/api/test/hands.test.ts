/**
 * Hand history and hand review. The first half tests `src/review/build-review.ts` as a pure function
 * of rows from a real engine hand. The second half drives the routes against a real database,
 * because caller scoping is a SQL predicate, and skips with a printed reason without one.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { CoachReport, HandListResponse, HandReviewResponse } from '@prl/contracts';
import { cardToString } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import type { SessionAccount } from '../src/auth/session.ts';
import { closeDatabase, configureDatabase, getSql } from '../src/db.ts';
import { newHandId, newRoomId, newUserId } from '../src/repositories/ids.ts';
import type { HandRow, SkippedAnalysis } from '../src/review/build-review.ts';
import { buildHandReview, REVIEW_OPPONENT_RANGE, toHandSummary } from '../src/review/build-review.ts';
import { decodeCursor, encodeCursor } from '../src/routes/hands.ts';
import { holeCardsOf, type PersistedHand, persistHand } from './helpers/hand-rows.ts';
import {
  accountFor,
  announceSkipUnlessDatabase,
  buildHandsApp,
  DB_SKIP_REASON,
  deleteFixtures,
  errorCodeOf,
  insertGuest,
  insertHand,
  insertRoom,
  TEST_DATABASE_URL,
  testConfig,
} from './helpers/hands-app.ts';

const ALICE = 'usr_reviewaliceaaaaaaaaaaaa';
const BORYS = 'usr_reviewborysbbbbbbbbbbb';
const CARLA = 'usr_reviewcarlaccccccccccc';

/** These tests assert structure, not the third digit of an equity. */
const TEST_SAMPLES = 2_000;

/** Heads-up, the button folds preflop. The reveal is empty and must still report "correct". */
function foldOutHand(handId = 'hand_reviewfoldoutaaaaaaaaa'): PersistedHand {
  return persistHand({
    handId,
    roomId: 'room_reviewtableaaaaaaaaaaa',
    seats: [
      { seat: 0, userId: ALICE, displayName: 'Alice', stack: 200 },
      { seat: 1, userId: BORYS, displayName: 'Borys', stack: 200 },
    ],
    holeCards: { 0: 'AhKs', 1: '7c2d' },
    steps: [{ seat: 0, action: { type: 'fold' } }],
  });
}

function showdownHand(handId = 'hand_reviewshowdownaaaaaaa'): PersistedHand {
  return persistHand({
    handId,
    roomId: 'room_reviewtableaaaaqaaaaaa',
    seats: [
      { seat: 0, userId: CARLA, displayName: 'Carla', stack: 200 },
      { seat: 1, userId: ALICE, displayName: 'Alice', stack: 200 },
      { seat: 2, userId: BORYS, displayName: 'Borys', stack: 200, isBot: true },
    ],
    holeCards: { 0: '7c2d', 1: 'AhKs', 2: 'QdQc' },
    board: 'Qh 7h 2c 4d 9s',
    steps: [
      { seat: 0, action: { type: 'fold' } },
      { seat: 1, action: { type: 'call' } },
      { seat: 2, action: { type: 'check' } },
      { seat: 1, action: { type: 'check' } },
      { seat: 2, action: { type: 'check' } },
      { seat: 1, action: { type: 'check' } },
      { seat: 2, action: { type: 'check' } },
      { seat: 1, action: { type: 'check' } },
      { seat: 2, action: { type: 'check' } },
    ],
  });
}

/** Both all-in preflop, so the stored board is longer than the decision street needs. */
function allInPreflopHand(handId = 'hand_reviewallinaaaaaaaaaaa'): PersistedHand {
  return persistHand({
    handId,
    roomId: 'room_reviewtableaaaaaaaaaaa',
    seats: [
      { seat: 0, userId: ALICE, displayName: 'Alice', stack: 200 },
      { seat: 1, userId: BORYS, displayName: 'Borys', stack: 200 },
    ],
    holeCards: { 0: 'AhKs', 1: 'QdQc' },
    board: 'Jh 7h 2c 4d 9s',
    steps: [
      { seat: 0, action: { type: 'raise', to: 200 } },
      { seat: 1, action: { type: 'call' } },
    ],
  });
}

interface ReviewOptions {
  readonly skipped?: SkippedAnalysis[];
  readonly maxAnalysedDecisions?: number;
  readonly budgetMs?: number;
  readonly now?: () => number;
}

function reviewAs(
  fixture: PersistedHand,
  viewerUserId: string,
  options: ReviewOptions = {},
): HandReviewResponse {
  const skipped = options.skipped;
  return buildHandReview(
    {
      hand: fixture.hand,
      seats: fixture.seats,
      actions: fixture.actions,
      viewerUserId,
      maxPotAfter: fixture.hand.max_pot_after,
    },
    {
      equitySamples: TEST_SAMPLES,
      ...(options.maxAnalysedDecisions === undefined
        ? {}
        : { maxAnalysedDecisions: options.maxAnalysedDecisions }),
      ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(skipped === undefined ? {} : { onAnalysisSkipped: (detail) => skipped.push(detail) }),
    },
  );
}

function seatOf(review: HandReviewResponse, seat: number): HandReviewResponse['seats'][number] {
  const found = review.seats.find((entry) => entry.seat === seat);
  assert.ok(found !== undefined, `expected the review to describe seat ${seat}`);
  return found;
}

function analysisAt(review: HandReviewResponse, sequence: number): CoachReport {
  const decision = review.decisions.find((entry) => entry.sequence === sequence);
  assert.ok(decision !== undefined, `expected a decision at sequence ${sequence}`);
  assert.ok(decision.analysis !== null, `expected an analysis at sequence ${sequence}`);
  return decision.analysis;
}

describe('the review replays a hand from its rows, with no deck anywhere', () => {
  it('reconstructs the pot and the price from the action log and the recovered blinds', () => {
    const fixture = foldOutHand();
    const review = reviewAs(fixture, ALICE);

    const fold = review.decisions[0];
    assert.ok(fold !== undefined);
    assert.equal(review.decisions.length, 1);
    // The blinds are recovered from who opened the action and the pot before it, not from
    // `button_seat`. `test/x3-dead-blind-review.test.ts` covers the dead-button cases.
    assert.equal(fold.potBefore, 3);

    const analysis = analysisAt(review, 1);
    assert.equal(analysis.street, 'preflop');
    assert.equal(analysis.potTotal, 3, 'the pot the decision faced');
    assert.equal(analysis.toCall, 1, 'the button had posted the small blind, so it owed one more');
    // The big blind's unmatched 1 counts, so 199. Blinds the wrong way round give 198.
    assert.equal(analysis.stackContext.effectiveStack, 199);
  });

  it('agrees with the engine about the pot at every decision', () => {
    const fixture = showdownHand();
    const review = reviewAs(fixture, ALICE, { maxAnalysedDecisions: 0 });

    let expected =
      fixture.actions[0] === undefined ? 0 : fixture.actions[0].pot_after - fixture.actions[0].amount_paid;
    for (const [index, decision] of review.decisions.entries()) {
      assert.equal(decision.potBefore, expected, `decision ${index} faced the wrong pot`);
      const action = fixture.actions[index];
      assert.ok(action !== undefined);
      expected = action.pot_after;
    }
  });

  it('carries the persisted action detail through unchanged', () => {
    const fixture = showdownHand();
    const review = reviewAs(fixture, ALICE, { maxAnalysedDecisions: 0 });
    assert.equal(review.decisions.length, fixture.actions.length);
    for (const [index, decision] of review.decisions.entries()) {
      const action = fixture.actions[index];
      assert.ok(action !== undefined);
      assert.equal(decision.sequence, action.sequence);
      assert.equal(decision.street, action.street);
      assert.equal(decision.seat, action.seat);
      assert.equal(decision.action, action.action_type);
      assert.equal(decision.to, action.action_to);
      assert.equal(decision.amountPaid, action.amount_paid);
      assert.equal(decision.wasAutomatic, action.was_automatic);
    }
  });

  // A row archived before migration 0009 stays null, because inferring `timeout` from
  // `was_automatic` is the guess the reason replaced.
  it('carries why the server acted, and invents no reason for a row that recorded none', () => {
    const fixture = showdownHand();
    assert.ok(fixture.actions.length >= 3, 'a sweep of nothing is not a pass');
    const recorded = [
      [true, 'timeout'],
      [true, 'departed'],
      [true, null],
    ] as const;
    const actions = fixture.actions.map((action, index) => {
      const marked = recorded[index];
      return marked === undefined
        ? action
        : { ...action, was_automatic: marked[0], automatic_reason: marked[1] };
    });
    const review = reviewAs({ ...fixture, actions }, ALICE, { maxAnalysedDecisions: 0 });
    assert.deepEqual(
      review.decisions.map((decision) => [decision.wasAutomatic, decision.automaticReason]),
      [...recorded, ...actions.slice(recorded.length).map(() => [false, null])],
    );
  });

  it('reconstructs the board for each street from the stored board alone', () => {
    const fixture = showdownHand();
    const review = reviewAs(fixture, ALICE);
    const streets = review.decisions
      .filter((decision) => decision.analysis !== null)
      .map((decision) => decision.analysis?.street);
    assert.deepEqual(streets, ['preflop', 'flop', 'turn', 'river']);
    const river = review.decisions.at(-2);
    assert.equal(river?.analysis?.equity.method, 'exact-enumeration');
  });

  it('analyses a preflop all-in against an empty board, not the board that ran out after it', () => {
    // Handing the whole stored board to a preflop decision would make `buildCoachReport` refuse it.
    const fixture = allInPreflopHand();
    assert.equal(fixture.actions.length, 2, 'a raise and a call, then the board runs itself out');
    const board = fixture.hand.board;
    assert.ok(Array.isArray(board) && board.length === 5, 'five community cards were dealt');

    const review = reviewAs(fixture, ALICE);
    const analysis = analysisAt(review, 1);
    assert.equal(analysis.street, 'preflop');
    assert.equal(analysis.potTotal, 3, 'the blinds, and nothing the run-out added afterwards');
    assert.equal(analysis.toCall, 1);
    assert.equal(analysis.outs, null, 'outs are a postflop idea; preflop there are none to count');
    assert.equal(review.verification.verifiedPositions, 9, 'five board cards and two shown hands');
  });

  it('refuses to analyse when the replay disagrees with the persisted pot', () => {
    const fixture = foldOutHand();
    const skipped: SkippedAnalysis[] = [];
    const tampered = {
      ...fixture,
      actions: fixture.actions.map((action) => ({ ...action, pot_after: 999 })),
    };
    const review = reviewAs(tampered, ALICE, { skipped });
    assert.equal(review.decisions[0]?.analysis, null);
    assert.deepEqual(
      skipped.map((entry) => entry.reason),
      ['the replayed pot disagrees with the persisted pot'],
    );
  });
});

describe('hole cards follow the rule on prl.hand_seats.hole_cards', () => {
  it('shows the viewer their own cards and nobody else in a fold-out hand', () => {
    const fixture = foldOutHand();

    const forAlice = reviewAs(fixture, ALICE, { maxAnalysedDecisions: 0 });
    assert.deepEqual(seatOf(forAlice, 0).holeCards, ['Ah', 'Ks']);
    assert.equal(seatOf(forAlice, 1).holeCards, null, 'the winner never showed, so nobody sees the cards');

    const forBorys = reviewAs(fixture, BORYS, { maxAnalysedDecisions: 0 });
    assert.deepEqual(seatOf(forBorys, 1).holeCards, ['7c', '2d']);
    assert.equal(seatOf(forBorys, 0).holeCards, null, 'a folded hand stays sealed even from the winner');
  });

  it('shows every seat that actually showed down, to everyone', () => {
    const fixture = showdownHand();
    for (const viewer of [ALICE, BORYS, CARLA]) {
      const review = reviewAs(fixture, viewer, { maxAnalysedDecisions: 0 });
      assert.deepEqual(seatOf(review, 1).holeCards, ['Ah', 'Ks'], 'seat 1 showed');
      assert.deepEqual(seatOf(review, 2).holeCards, ['Qd', 'Qc'], 'seat 2 showed');
      assert.equal(seatOf(review, 1).showedDown, true);
      assert.equal(seatOf(review, 2).showedDown, true);
    }
  });

  it('keeps the folder’s cards sealed from everyone but the folder', () => {
    const fixture = showdownHand();
    for (const viewer of [ALICE, BORYS]) {
      const review = reviewAs(fixture, viewer, { maxAnalysedDecisions: 0 });
      assert.equal(
        seatOf(review, 0).holeCards,
        null,
        'whether seat 0 folded a bluff or a monster is exactly what must not leak',
      );
      assert.equal(seatOf(review, 0).showedDown, false);
    }
    const forCarla = reviewAs(fixture, CARLA, { maxAnalysedDecisions: 0 });
    assert.deepEqual(seatOf(forCarla, 0).holeCards, ['7c', '2d'], 'their own cards, always');
  });

  it('shows nothing to a user with no seat in the hand', () => {
    const fixture = showdownHand();
    // Unreachable through the route, but the builder must fail closed on its own.
    const review = buildHandReview(
      {
        hand: fixture.hand,
        seats: fixture.seats,
        actions: fixture.actions,
        viewerUserId: 'usr_strangerzzzzzzzzzzzzzzz',
        maxPotAfter: fixture.hand.max_pot_after,
      },
      { equitySamples: TEST_SAMPLES },
    );
    assert.equal(seatOf(review, 0).holeCards, null, 'the folder is invisible to a stranger too');
    assert.deepEqual(seatOf(review, 1).holeCards, ['Ah', 'Ks'], 'a shown hand is public');
    assert.equal(review.hand.heroNet, null, 'a stranger has no net result in this hand');
    for (const decision of review.decisions) {
      assert.equal(decision.analysis, null, 'a stranger owns none of these decisions');
    }
  });

  it('does not leak a hidden card anywhere in the serialised response', () => {
    const fixture = showdownHand();
    for (const viewer of [ALICE, BORYS]) {
      const serialised = JSON.stringify(reviewAs(fixture, viewer, { maxAnalysedDecisions: 0 }));
      for (const card of holeCardsOf(fixture, 0)) {
        assert.ok(
          !serialised.includes(`"${card}"`),
          `seat 0's ${card} reached a viewer who never paid to see it`,
        );
      }
    }
  });
});

describe('analysis is computed for the viewer’s own decisions and nobody else’s', () => {
  it('analyses only the requesting user’s decisions', () => {
    const fixture = showdownHand();
    const forAlice = reviewAs(fixture, ALICE);
    for (const decision of forAlice.decisions) {
      if (decision.seat === 1) assert.ok(decision.analysis !== null, `seat 1 decision ${decision.sequence}`);
      else assert.equal(decision.analysis, null, `seat ${decision.seat} is not Alice`);
    }
    assert.equal(forAlice.decisions.filter((decision) => decision.analysis !== null).length, 4);
  });

  it('still refuses to analyse an opponent’s decision after they showed down', () => {
    // The review covers the asker's decisions only, whether or not the opponent showed.
    const fixture = showdownHand();
    const forAlice = reviewAs(fixture, ALICE);
    const seatTwo = forAlice.decisions.filter((decision) => decision.seat === 2);
    assert.ok(seatTwo.length > 0);
    for (const decision of seatTwo) assert.equal(decision.analysis, null);
    assert.deepEqual(
      seatOf(forAlice, 2).holeCards,
      ['Qd', 'Qc'],
      'their cards are public; the analysis is not',
    );
  });

  it('states the assumed opponent range as an assumption of its own', () => {
    const analysis = analysisAt(reviewAs(foldOutHand(), ALICE), 1);
    const last = analysis.assumptions.at(-1) ?? '';
    assert.match(last, /fixed range/);
    assert.ok(last.includes(REVIEW_OPPONENT_RANGE), 'the exact range must be legible to the learner');
    assert.match(last, /not a read of what they actually held/);
    assert.ok(analysis.assumptions.length > 1, 'the Coach’s own assumptions are kept, not replaced');
  });

  it('never claims a decision was correct', () => {
    const analysis = analysisAt(reviewAs(foldOutHand(), ALICE), 1);
    assert.ok(['low', 'moderate', 'reasonable'].includes(analysis.suggestion.confidence));
    assert.ok(analysis.suggestion.whatWouldChangeIt.length > 0);
    assert.ok(analysis.uncertainty.limitations.length > 0);
    assert.ok(!JSON.stringify(analysis).includes('"correct"'));
  });

  it('reproduces the same figures on a second read', () => {
    const fixture = foldOutHand();
    const first = analysisAt(reviewAs(fixture, ALICE), 1);
    const second = analysisAt(reviewAs(fixture, ALICE), 1);
    assert.equal(
      first.equity.heroEquity,
      second.equity.heroEquity,
      'a learner who reloads a review must not see the numbers move',
    );
  });

  it('stops at the decision cap and records why', () => {
    const fixture = showdownHand();
    const skipped: SkippedAnalysis[] = [];
    const review = reviewAs(fixture, ALICE, { maxAnalysedDecisions: 1, skipped });
    assert.equal(review.decisions.filter((decision) => decision.analysis !== null).length, 1);
    assert.deepEqual(
      skipped.map((entry) => entry.reason),
      Array.from({ length: 3 }, () => 'the per-review analysis cap was reached'),
    );
  });

  it('stops when the budget is exhausted and records why', () => {
    const fixture = showdownHand();
    const skipped: SkippedAnalysis[] = [];
    let calls = 0;
    const now = (): number => {
      calls += 1;
      return calls === 1 ? 0 : 10_000;
    };
    const review = reviewAs(fixture, ALICE, { budgetMs: 1_000, now, skipped });
    for (const decision of review.decisions) assert.equal(decision.analysis, null);
    assert.deepEqual(
      new Set(skipped.map((entry) => entry.reason)),
      new Set(['the analysis budget was exhausted']),
    );
  });
});

describe('the reveal is verified, and an empty one is a pass', () => {
  it('reports a fold-out hand as verified with nothing to prove', () => {
    const review = reviewAs(foldOutHand(), ALICE, { maxAnalysedDecisions: 0 });
    assert.equal(review.verification.ok, true, 'an empty reveal is correct, never a failure');
    assert.equal(review.verification.verifiedPositions, 0);
    assert.match(review.verification.reason ?? '', /nothing to prove/);
    assert.match(review.commitmentRoot, /^[0-9a-f]{64}$/, 'the root is published either way');
  });

  it('verifies every position a showdown made public', () => {
    const review = reviewAs(showdownHand(), ALICE, { maxAnalysedDecisions: 0 });
    assert.equal(review.verification.ok, true, review.verification.reason);
    assert.equal(review.verification.verifiedPositions, 9);
    assert.equal(review.verification.reason, undefined);
  });

  it('proves only the cards that legitimately became public (REGRESSION)', () => {
    // A reveal serialises cards as deck indices, so a substring search for notation like `"7c"` can
    // never match. The proved set of indices is compared instead.
    const fixture = showdownHand();
    const review = reviewAs(fixture, ALICE, { maxAnalysedDecisions: 0 });
    assert.ok(review.reveal !== null, 'a showdown hand has a reveal to check');
    const serialised = JSON.stringify(review.reveal);
    assert.ok(serialised.includes('"saltHex"'), 'a proof carries the salt for a card already public');

    // `reveal` is `unknown`, so its shape is narrowed and asserted rather than cast past.
    const revealed = review.reveal as { readonly cards?: readonly { readonly card?: unknown }[] };
    const indices = (revealed.cards ?? []).map((entry) => entry.card);
    assert.ok(
      indices.length > 0 && indices.every((card) => typeof card === 'number'),
      `a reveal must carry cards as deck indices; got ${JSON.stringify(indices.slice(0, 3))}`,
    );
    const proved = new Set(indices as readonly number[]);

    const folderCards = fixture.state.seats.find((seat) => seat.seat === 0)?.holeCards ?? [];
    assert.equal(folderCards.length, 2, 'the fixture must seat a folder holding cards to test this');
    for (const card of folderCards) {
      assert.ok(
        !proved.has(card),
        `the reveal proves ${cardToString(card)}, which belongs to a seat that folded`,
      );
    }

    // The positive half, so an empty or truncated reveal cannot satisfy the guard.
    for (const seat of fixture.state.seats) {
      if (seat.seat === 0 || seat.holeCards === null || seat.holeCards === undefined) continue;
      for (const card of seat.holeCards) {
        assert.ok(proved.has(card), `${cardToString(card)} showed down and is not proved`);
      }
    }
  });

  it('refuses a reveal that does not belong to this hand', () => {
    const fixture = showdownHand();
    const other = showdownHand('hand_reviewotherhandaaaaaa');
    const review = reviewAs({ ...fixture, hand: { ...fixture.hand, reveal: other.hand.reveal } }, ALICE, {
      maxAnalysedDecisions: 0,
    });
    assert.equal(review.verification.ok, false);
    assert.equal(review.verification.reason, 'the stored reveal does not belong to this hand');
    assert.equal(review.reveal, null, 'a reveal that failed to parse is not passed on');
  });

  it('refuses a whole-deck reveal outright', () => {
    const fixture = showdownHand();
    const stored = JSON.parse(JSON.stringify(fixture.hand.reveal)) as { complete: boolean };
    stored.complete = true;
    const review = reviewAs({ ...fixture, hand: { ...fixture.hand, reveal: stored } }, ALICE, {
      maxAnalysedDecisions: 0,
    });
    assert.equal(review.verification.ok, false);
    assert.match(review.verification.reason ?? '', /whole-deck reveal is never valid/);
    assert.equal(review.reveal, null);
  });

  it('reports a malformed reveal as unverified rather than throwing', () => {
    const fixture = showdownHand();
    for (const stored of [{ nonsense: true }, 'not an object', 7, { commitment: {}, cards: [] }]) {
      const review = reviewAs(
        { ...fixture, hand: { ...fixture.hand, reveal: stored, result: null } },
        ALICE,
        { maxAnalysedDecisions: 0 },
      );
      assert.equal(review.verification.ok, false, `stored ${JSON.stringify(stored)}`);
      assert.equal(review.reveal, null);
    }
  });

  it('falls back to the reveal inside the result when the column is null', () => {
    const fixture = showdownHand();
    const review = reviewAs({ ...fixture, hand: { ...fixture.hand, reveal: null } }, ALICE, {
      maxAnalysedDecisions: 0,
    });
    assert.equal(review.verification.ok, true, review.verification.reason);
    assert.equal(review.verification.verifiedPositions, 9);
  });

  it('says so plainly when a hand has published no reveal at all', () => {
    const fixture = showdownHand();
    const review = reviewAs({ ...fixture, hand: { ...fixture.hand, reveal: null, result: null } }, ALICE, {
      maxAnalysedDecisions: 0,
    });
    assert.equal(review.verification.ok, false);
    assert.match(review.verification.reason ?? '', /has not published a reveal yet/);
    assert.equal(review.reveal, null);
  });

  it('notices a tampered proof', () => {
    const fixture = showdownHand();
    const stored = JSON.parse(JSON.stringify(fixture.hand.reveal)) as {
      cards: { saltHex: string }[];
    };
    const first = stored.cards[0];
    assert.ok(first !== undefined);
    first.saltHex = first.saltHex.replace(/^./, first.saltHex.startsWith('a') ? 'b' : 'a');
    const review = reviewAs({ ...fixture, hand: { ...fixture.hand, reveal: stored } }, ALICE, {
      maxAnalysedDecisions: 0,
    });
    assert.equal(review.verification.ok, false);
    assert.match(review.verification.reason ?? '', /does not prove against the published root/);
  });
});

describe('the review names the showdown winners from the stored result', () => {
  it('names the queens that won the showdown, and nobody in a fold-out', () => {
    assert.deepEqual(reviewAs(showdownHand(), ALICE, { maxAnalysedDecisions: 0 }).showdownWinners, [2]);
    assert.deepEqual(reviewAs(allInPreflopHand(), ALICE, { maxAnalysedDecisions: 0 }).showdownWinners, [1]);
    assert.deepEqual(reviewAs(foldOutHand(), ALICE, { maxAnalysedDecisions: 0 }).showdownWinners, []);
  });
});

describe('the hand summary', () => {
  const bareHand: HandRow = {
    id: 'hand_summarybareaaaaaaaaaa',
    room_id: 'room_summarybareaaaaaaaaaa',
    hand_number: 4,
    button_seat: 0,
    config: null,
    commitment_root: '',
    commitment_context: '',
    random_source_kind: 'csprng' as const,
    board: ['Qh', '7h', '2c'],
    street: 'complete',
    result: { endedByFold: true, pots: [{ amount: 12 }] },
    reveal: null,
    started_at: new Date('2026-08-17T14:26:23.974456Z'),
    completed_at: new Date('2026-08-17T14:27:23.000000Z'),
  };

  it('prefers the engine’s own running pot total', () => {
    const summary = toHandSummary({ hand: bareHand, heroNet: -12, maxPotAfter: 30 });
    assert.equal(summary.potTotal, 30);
    assert.equal(summary.heroNet, -12);
    assert.equal(summary.endedByFold, true);
    assert.deepEqual(summary.board, ['Qh', '7h', '2c']);
    assert.equal(summary.startedAt, '2026-08-17T14:26:23.974Z');
    assert.equal(summary.completedAt, '2026-08-17T14:27:23.000Z');
  });

  it('falls back to the settled pot layers for a hand with no actions', () => {
    // No action rows, so the only source of the figure is the settled result.
    const summary = toHandSummary({ hand: bareHand, heroNet: null, maxPotAfter: null });
    assert.equal(summary.potTotal, 12);
    assert.equal(summary.heroNet, null);
  });

  it('tolerates an unreadable board rather than failing the whole read', () => {
    const summary = toHandSummary({
      hand: { ...bareHand, board: ['not a card'] },
      heroNet: 0,
      maxPotAfter: 1,
    });
    assert.deepEqual(summary.board, []);
  });

  it('says a hand is not a fold-out when it has no result yet', () => {
    const summary = toHandSummary({
      hand: { ...bareHand, result: null, completed_at: null },
      heroNet: null,
      maxPotAfter: 8,
    });
    assert.equal(summary.endedByFold, false);
    assert.equal(summary.completedAt, null);
  });
});

describe('the review route is rate limited as an expensive one', () => {
  /**
   * The limiter runs in `onRequest`, before the session `preHandler`, so no database is needed.
   * Without `expensiveRateLimit` one session could ask for 300 Monte Carlo runs a minute.
   */
  it('limits the review long before the list', async () => {
    const harness = await buildHandsApp({
      config: testConfig({ RATE_LIMIT_MAX: '100', RATE_LIMIT_EXPENSIVE_MAX: '1' }),
      accounts: new Map(),
    });
    try {
      const url = '/api/v1/hands/hand_ratelimitprobeaaaaaaa';
      const first = await harness.app.inject({ method: 'GET', url });
      const second = await harness.app.inject({ method: 'GET', url });
      assert.equal(first.statusCode, 401, 'refused for want of a session, and counted anyway');
      assert.equal(second.statusCode, 429);
      assert.equal(errorCodeOf(second.payload), 'rate_limited');

      const list = await harness.app.inject({ method: 'GET', url: '/api/v1/hands' });
      assert.equal(list.statusCode, 401);
      assert.equal(errorCodeOf(list.payload), 'not_authenticated');
    } finally {
      await harness.app.close();
    }
  });
});

describe('the list cursor', () => {
  const cursor = { handId: 'hand_cursoraaaaaaaaaaaaaaa', startedAtKey: '2026-08-17T14:26:23.974456Z' };

  it('round trips', () => {
    assert.deepEqual(decodeCursor(encodeCursor(cursor)), cursor);
  });

  it('keeps the microseconds, which is the whole reason it exists', () => {
    assert.ok(encodeCursor(cursor).endsWith('.974456Z'));
  });

  it('rejects anything it did not issue', () => {
    const bad = [
      '',
      'nocolon',
      'hand_cursoraaaaaaaaaaaaaaa:2026-08-17T14:26:23.974Z',
      'hand_cursoraaaaaaaaaaaaaaa:2026-08-17 14:26:23.974456Z',
      ':2026-08-17T14:26:23.974456Z',
      'HAND_UPPERCASE:2026-08-17T14:26:23.974456Z',
      "hand_'; drop table prl.hands; --:2026-08-17T14:26:23.974456Z",
      'hand_cursoraaaaaaaaaaaaaaa:2026-08-17T14:26:23.974456Z:recent:null',
      'hand_cursoraaaaaaaaaaaaaaa:2026-08-17T14:26:23.974456Z:oldest:42',
      'hand_cursoraaaaaaaaaaaaaaa:2026-08-17T14:26:23.974456Z:oldest:-1',
    ];
    for (const raw of bad) {
      assert.throws(
        () => decodeCursor(raw),
        (error: unknown) => error instanceof Error && error.name === 'AppError',
        `expected ${JSON.stringify(raw)} to be refused`,
      );
    }
  });
});

announceSkipUnlessDatabase('the hand route tests');

interface Fixtures {
  readonly app: FastifyInstance;
  readonly cookieFor: (token: string) => string;
  readonly aliceToken: string;
  readonly borysToken: string;
  readonly aliceId: string;
  readonly borysId: string;
  readonly botId: string;
  readonly roomId: string;
  readonly soloHandId: string;
  readonly sharedHandId: string;
  readonly carlaToken: string;
  readonly showdownHandId: string;
}

let fixtures: Fixtures | null = null;

/** Recorded before anything is written, so a `before` hook that throws halfway still cleans up. */
const created: { readonly roomIds: string[]; readonly userIds: string[] } = { roomIds: [], userIds: [] };

before(async () => {
  if (TEST_DATABASE_URL === undefined) return;
  const config = testConfig();
  const sql = configureDatabase(config);

  const aliceId = newUserId();
  const borysId = newUserId();
  const botId = newUserId();
  const roomId = newRoomId();
  const soloHandId = newHandId();
  const sharedHandId = newHandId();
  const carlaId = newUserId();
  const showdownHandId = newHandId();
  created.userIds.push(aliceId, borysId, botId, carlaId);
  created.roomIds.push(roomId);

  await insertGuest(sql, aliceId, 'Alice');
  await insertGuest(sql, borysId, 'Borys');
  await insertGuest(sql, botId, 'Rock');
  await insertGuest(sql, carlaId, 'Carla');
  await insertRoom(sql, roomId, aliceId);

  await insertHand(
    sql,
    persistHand({
      handId: soloHandId,
      roomId,
      handNumber: 1,
      seats: [
        { seat: 0, userId: aliceId, displayName: 'Alice', stack: 200 },
        { seat: 1, userId: botId, displayName: 'Rock', stack: 200, isBot: true },
      ],
      holeCards: { 0: 'AhKs', 1: '7c2d' },
      steps: [{ seat: 0, action: { type: 'fold' } }],
      startedAt: new Date('2026-08-17T10:00:00.111111Z'),
    }),
  );
  await insertHand(
    sql,
    persistHand({
      handId: sharedHandId,
      roomId,
      handNumber: 2,
      seats: [
        { seat: 0, userId: aliceId, displayName: 'Alice', stack: 200 },
        { seat: 1, userId: borysId, displayName: 'Borys', stack: 200 },
      ],
      holeCards: { 0: 'AhKs', 1: '7c2d' },
      steps: [{ seat: 0, action: { type: 'fold' } }],
      startedAt: new Date('2026-08-17T11:00:00.222222Z'),
    }),
  );
  // Carla's alone, so Alice's and Borys's lists stay as the list tests expect.
  await insertHand(
    sql,
    persistHand({
      handId: showdownHandId,
      roomId,
      handNumber: 3,
      seats: [
        { seat: 0, userId: carlaId, displayName: 'Carla', stack: 1000 },
        { seat: 1, userId: botId, displayName: 'Rock', stack: 300, isBot: true },
      ],
      smallBlind: 5,
      bigBlind: 10,
      holeCards: { 0: '7c2d', 1: 'AhKh' },
      board: 'As Kd 9c 4s 3h',
      steps: [
        { seat: 0, action: { type: 'raise', to: 600 } },
        { seat: 1, action: { type: 'call' } },
      ],
      startedAt: new Date('2026-08-17T12:00:00.333333Z'),
    }),
  );

  const aliceToken = 'alice-token-for-the-hand-route-tests';
  const borysToken = 'borys-token-for-the-hand-route-tests';
  const carlaToken = 'carla-token-for-the-hand-route-tests';
  const accounts = new Map<string, SessionAccount>([
    [aliceToken, accountFor(aliceId, 'Alice')],
    [borysToken, accountFor(borysId, 'Borys')],
    [carlaToken, accountFor(carlaId, 'Carla')],
  ]);

  const harness = await buildHandsApp({ config, accounts });

  fixtures = {
    app: harness.app,
    cookieFor: harness.cookieFor,
    aliceToken,
    borysToken,
    aliceId,
    borysId,
    botId,
    roomId,
    soloHandId,
    sharedHandId,
    carlaToken,
    showdownHandId,
  };
});

after(async () => {
  if (TEST_DATABASE_URL === undefined) return;
  await deleteFixtures(getSql(), created.roomIds, created.userIds);
  await fixtures?.app.close();
  await closeDatabase(1_000);
});

function live(): Fixtures {
  assert.ok(fixtures !== null, 'the database fixtures were not created');
  return fixtures;
}

describe('GET /hands', { skip: DB_SKIP_REASON }, () => {
  it('needs a session', async () => {
    const response = await live().app.inject({ method: 'GET', url: '/api/v1/hands' });
    assert.equal(response.statusCode, 401);
    assert.equal(errorCodeOf(response.payload), 'not_authenticated');
  });

  it('returns only the caller’s own hands, newest first', async () => {
    const context = live();
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/hands',
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    assert.equal(response.statusCode, 200);
    const body = response.json<HandListResponse>();
    assert.deepEqual(
      body.hands.map((hand) => hand.id),
      [context.sharedHandId, context.soloHandId],
    );
    assert.equal(body.nextCursor, null);
    assert.equal(body.hands[0]?.endedByFold, true);
    assert.equal(body.hands[0]?.potTotal, 3);
    assert.equal(body.hands[0]?.heroNet, -1, 'Alice folded the small blind');

    const forBorys = await context.app.inject({
      method: 'GET',
      url: '/api/v1/hands',
      headers: { cookie: context.cookieFor(context.borysToken) },
    });
    assert.deepEqual(
      forBorys.json<HandListResponse>().hands.map((hand) => hand.id),
      [context.sharedHandId],
      'Borys held no seat in the other hand, so it is not his history',
    );
  });

  it('never puts a hole card in a list row', async () => {
    const context = live();
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/hands',
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    assert.ok(!response.payload.includes('holeCards'));
    assert.ok(!response.payload.includes('"Ah"'), 'even the caller’s own cards have no place in a list');
  });

  it('pages with a cursor, and the second page follows the first', async () => {
    const context = live();
    const first = await context.app.inject({
      method: 'GET',
      url: '/api/v1/hands?limit=1',
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    const firstPage = first.json<HandListResponse>();
    assert.deepEqual(
      firstPage.hands.map((hand) => hand.id),
      [context.sharedHandId],
    );
    assert.ok(firstPage.nextCursor !== null, 'a further page exists');

    const second = await context.app.inject({
      method: 'GET',
      url: `/api/v1/hands?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`,
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    const secondPage = second.json<HandListResponse>();
    assert.deepEqual(
      secondPage.hands.map((hand) => hand.id),
      [context.soloHandId],
      'no repeat and no gap',
    );
    assert.equal(secondPage.nextCursor, null);
  });

  it('filters by room, and an unknown room is simply empty', async () => {
    const context = live();
    const mine = await context.app.inject({
      method: 'GET',
      url: `/api/v1/hands?roomId=${context.roomId}`,
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    assert.equal(mine.json<HandListResponse>().hands.length, 2);

    const elsewhere = await context.app.inject({
      method: 'GET',
      url: '/api/v1/hands?roomId=room_someoneelsesroomaaaaa',
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    assert.equal(elsewhere.statusCode, 200);
    assert.deepEqual(elsewhere.json<HandListResponse>().hands, []);
  });

  it('refuses a tampered cursor and an out-of-range limit', async () => {
    const context = live();
    const cookie = context.cookieFor(context.aliceToken);
    for (const url of [
      '/api/v1/hands?cursor=not-a-cursor',
      '/api/v1/hands?limit=500',
      '/api/v1/hands?limit=0',
    ]) {
      const response = await context.app.inject({ method: 'GET', url, headers: { cookie } });
      assert.equal(response.statusCode, 400, url);
      assert.equal(errorCodeOf(response.payload), 'invalid_request', url);
    }
  });

  it('refuses a cursor whose timestamp or value the database could not read, rather than failing', async () => {
    const context = live();
    const cookie = context.cookieFor(context.aliceToken);
    const id = 'hand_cursoraaaaaaaaaaaaaaa';
    const at = '2026-08-17T14:26:23.974456Z';
    const refused: readonly (readonly [string, string])[] = [
      ['recent', `${id}:2026-13-45T99:99:99.000000Z`],
      ['recent', `${id}:0000-01-01T00:00:00.000000Z`],
      ['recent', `${id}:2026-02-30T14:26:23.974456Z`],
      ['recent', `${id}:2026-08-17T24:00:00.000000Z`],
      ['recent', `${id}:2026-08-17T23:59:60.000000Z`],
      ['net-high', `${id}:${at}:net-high:999999999999999`],
      ['net-high', `${id}:${at}:net-high:2147483648`],
      ['net-low', `${id}:${at}:net-low:-2147483649`],
    ];
    const answers: Record<string, string> = {};
    for (const [sort, cursor] of refused) {
      const url = `/api/v1/hands?sort=${sort}&cursor=${encodeURIComponent(cursor)}`;
      const response = await context.app.inject({ method: 'GET', url, headers: { cookie } });
      answers[cursor] =
        response.statusCode === 200 ? '200' : `${response.statusCode} ${errorCodeOf(response.payload)}`;
    }
    assert.deepEqual(
      answers,
      Object.fromEntries(refused.map(([, cursor]) => [cursor, '400 invalid_request'])),
    );
    for (const [sort, value] of [
      ['net-high', 2147483647],
      ['net-low', -2147483648],
    ] as const) {
      const url = `/api/v1/hands?sort=${sort}&cursor=${encodeURIComponent(`${id}:${at}:${sort}:${value}`)}`;
      const response = await context.app.inject({ method: 'GET', url, headers: { cookie } });
      assert.equal(response.statusCode, 200, `${sort} at the int32 bound ${value}`);
    }
  });
});

describe('GET /hands/:handId', { skip: DB_SKIP_REASON }, () => {
  it('reviews the caller’s own hand', async () => {
    const context = live();
    const response = await context.app.inject({
      method: 'GET',
      url: `/api/v1/hands/${context.soloHandId}`,
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    assert.equal(response.statusCode, 200);
    const body = response.json<HandReviewResponse>();
    assert.equal(body.hand.id, context.soloHandId);
    assert.equal(body.verification.ok, true, body.verification.reason);
    assert.equal(body.verification.verifiedPositions, 0, 'a fold-out hand proves nothing, correctly');
    assert.deepEqual(body.showdownWinners, [], 'a fold-out has no showdown winner');
    assert.deepEqual(
      body.seats.map((seat) => seat.holeCards),
      [['Ah', 'Ks'], null],
      'own cards visible, the bot’s sealed',
    );
    assert.deepEqual(
      body.seats.map((seat) => seat.displayName),
      ['Alice', 'Rock'],
    );
    assert.equal(body.decisions.length, 1);
    assert.ok(body.decisions[0]?.analysis !== null, 'the fold was Alice’s own decision');
    assert.equal(body.decisions[0]?.analysis?.toCall, 1);
  });

  it('names the showdown winner read back from the database, not the stack paid its own chips', async () => {
    const context = live();
    const response = await context.app.inject({
      method: 'GET',
      url: `/api/v1/hands/${context.showdownHandId}`,
      headers: { cookie: context.cookieFor(context.carlaToken) },
    });
    assert.equal(response.statusCode, 200);
    const body = response.json<HandReviewResponse>();
    assert.deepEqual(
      body.seats.map((seat) => seat.net),
      [-300, 300],
    );
    assert.deepEqual(body.showdownWinners, [1]);
    // `persistHand` defaults the button to seat 0; the review must carry it for the deck check.
    assert.equal(body.buttonSeat, 0);
  });

  it('answers hand_not_found for somebody else’s hand', async () => {
    const context = live();
    const response = await context.app.inject({
      method: 'GET',
      url: `/api/v1/hands/${context.soloHandId}`,
      headers: { cookie: context.cookieFor(context.borysToken) },
    });
    assert.equal(response.statusCode, 404);
    assert.equal(errorCodeOf(response.payload), 'hand_not_found');
  });

  it('answers hand_not_found for a hand that does not exist, with the same code', async () => {
    const context = live();
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/hands/hand_thisoneneverexistedxx',
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    assert.equal(response.statusCode, 404);
    assert.equal(errorCodeOf(response.payload), 'hand_not_found');
  });

  it('rejects a hand id that is not an id at all', async () => {
    const context = live();
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/hands/NOT-AN-ID',
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(errorCodeOf(response.payload), 'invalid_request');
  });

  it('is not cached, because it is one learner’s history', async () => {
    const context = live();
    const response = await context.app.inject({
      method: 'GET',
      url: `/api/v1/hands/${context.sharedHandId}`,
      headers: { cookie: context.cookieFor(context.aliceToken) },
    });
    assert.equal(response.headers['cache-control'], 'no-store');
  });
});
