/**
 * `showdownWinners` on the hand review, built from the stored `prl.hands.result` of hands the real
 * engine settled. Pure: rows are built here, so no database is needed.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import {
  type Action,
  applyAction,
  cardToString,
  createDeterministicRandomForTests,
  orderedDeck,
  orderFrom,
  parseCards,
  startHand,
} from '@prl/poker-engine';
import { buildHandReview, type HandRow } from '../src/review/build-review.ts';

const MAX_SEATS = 6;
const user = (seat: number): string => `usr_winnersreviewseat${seat}aaaa`;

interface Spec {
  readonly stacks: readonly number[];
  readonly blinds: readonly [number, number];
  readonly hole: Readonly<Record<number, string>>;
  readonly board: string;
  readonly actions: readonly (readonly [number, Action])[];
}

/** Hole cards dealt twice round from left of button seat 0, then the board. */
function stackedDeck(spec: Spec): number[] {
  const order = orderFrom(
    0,
    MAX_SEATS,
    spec.stacks.map((_, seat) => seat),
  );
  const dealt = [0, 1].flatMap((round) => order.map((seat) => parseCards(spec.hole[seat] ?? '')[round]));
  const sequence = [...dealt, ...parseCards(spec.board)].map((card) => {
    if (card === undefined) throw new Error('every seat needs two hole cards');
    return card;
  });
  return [...sequence, ...orderedDeck().filter((card) => !sequence.includes(card))];
}

function review(spec: Spec, result?: (stored: unknown) => unknown): HandReviewResponse {
  const config = {
    smallBlind: spec.blinds[0],
    bigBlind: spec.blinds[1],
    ante: 0,
    maxSeats: MAX_SEATS,
    actionTimeoutSeconds: 30,
  };
  let state = startHand({
    handId: 'hand_winnersreviewaaaaaaaaaa',
    roomId: 'room_winnersreviewaaaaaaaaaa',
    handNumber: 1,
    config,
    buttonSeat: 0,
    seats: spec.stacks.map((stack, seat) => ({ seat, playerId: user(seat), stack })),
    random: createDeterministicRandomForTests(3),
    fixedDeck: stackedDeck(spec),
  }).state;
  for (const [seat, action] of spec.actions) state = applyAction(state, seat, action).state;
  assert.ok(state.result !== null, 'the hand did not settle');
  const stored: unknown = JSON.parse(JSON.stringify(state.result));
  const shown = new Set(state.result.showdowns.map((showdown) => showdown.seat));
  const startedAt = new Date('2026-12-01T09:00:00.000Z');
  const hand: HandRow = {
    id: state.handId,
    room_id: state.roomId,
    hand_number: 1,
    button_seat: 0,
    config,
    commitment_root: state.commitment.root,
    commitment_context: state.commitment.context,
    random_source_kind: state.randomSourceKind,
    board: state.board.map(cardToString),
    street: state.street,
    result: result === undefined ? stored : result(stored),
    reveal: null,
    started_at: startedAt,
    completed_at: new Date(startedAt.getTime() + 60_000),
  };
  return buildHandReview(
    {
      hand,
      seats: state.seats.map((seat) => ({
        seat: seat.seat,
        user_id: user(seat.seat),
        display_name: `Seat ${seat.seat}`,
        is_bot: false,
        starting_stack: spec.stacks[seat.seat] ?? 0,
        hole_cards: seat.holeCards?.map(cardToString) ?? null,
        net_result: state.result?.netBySeat[seat.seat] ?? 0,
        status: seat.status,
        showed_down: shown.has(seat.seat),
      })),
      actions: [],
      viewerUserId: user(0),
      maxPotAfter: null,
    },
    { maxAnalysedDecisions: 0 },
  );
}

const call: Action = { type: 'call' };
const fold: Action = { type: 'fold' };
const raise = (to: number): Action => ({ type: 'raise', to });

/** The bigger stack raises and loses to a short all-in call; the engine pays it back its 300 uncalled. */
const COVERING_LOSS: Spec = {
  stacks: [1000, 300],
  blinds: [5, 10],
  hole: { 0: '7c 2d', 1: 'Ah Kh' },
  board: 'As Kd 9c 4s 3h',
  actions: [
    [0, raise(600)],
    [1, call],
  ],
};

const FOLD_OUT: Spec = {
  stacks: [200, 200],
  blinds: [1, 2],
  hole: { 0: 'Ah Kh', 1: '7c 2d' },
  board: 'As Kd 9c 4s 3h',
  actions: [
    [0, raise(6)],
    [1, fold],
  ],
};

describe('the hand review’s showdownWinners', () => {
  it('names the short stack that won, not the covering stack paid its own chips back', () => {
    const built = review(COVERING_LOSS);
    assert.deepEqual(
      built.seats.map((seat) => seat.net),
      [-300, 300],
    );
    assert.deepEqual(built.showdownWinners, [1]);
  });

  it('reads an erased learner’s result, whose player ids are null', () => {
    let erased = '';
    const scrubbed = review(COVERING_LOSS, (stored) => {
      erased = JSON.stringify(stored).replaceAll(`"playerId":"${user(1)}"`, '"playerId":null');
      return JSON.parse(erased);
    });
    assert.ok(erased.includes('"playerId":null'), 'nothing was erased');
    assert.deepEqual(scrubbed.showdownWinners, [1]);
  });

  it('names nobody in a fold-out, an interrupted hand, one still running or a malformed result', () => {
    assert.deepEqual(review(FOLD_OUT).showdownWinners, []);
    const interrupted = {
      showdowns: [],
      pots: [],
      awards: [],
      netBySeat: {},
      endedByFold: true,
      abandoned: true,
      abandonedReason: 'interrupted-by-restart',
    };
    assert.deepEqual(review(COVERING_LOSS, () => interrupted).showdownWinners, []);
    assert.deepEqual(review(COVERING_LOSS, () => null).showdownWinners, []);
    const noEligible = (stored: unknown): unknown => {
      const copy = JSON.parse(JSON.stringify(stored)) as { pots: Record<string, unknown>[] };
      return { ...copy, pots: copy.pots.map(({ eligibleSeats: _, ...pot }) => pot) };
    };
    assert.deepEqual(review(COVERING_LOSS, noEligible).showdownWinners, []);
  });

  it('names nobody from a stored result it cannot read in full', () => {
    const edited =
      (edit: (copy: Record<string, unknown>) => Record<string, unknown>) =>
      (stored: unknown): unknown =>
        edit(JSON.parse(JSON.stringify(stored)) as Record<string, unknown>);
    const pots = (copy: Record<string, unknown>): Record<string, unknown>[] =>
      copy['pots'] as Record<string, unknown>[];
    const awards = (copy: Record<string, unknown>): Record<string, unknown>[] =>
      copy['awards'] as Record<string, unknown>[];
    const unreadable = [
      edited(({ endedByFold: _, ...copy }) => copy),
      edited((copy) => ({ ...copy, pots: pots(copy).map(({ index: _, ...pot }) => pot) })),
      edited((copy) => ({ ...copy, pots: pots(copy).map((pot) => ({ ...pot, eligibleSeats: [0, 1.5] })) })),
      edited((copy) => ({ ...copy, awards: awards(copy).map(({ seat: _, ...award }) => award) })),
      edited((copy) => ({ ...copy, awards: awards(copy).map(({ potIndex: _, ...award }) => award) })),
    ];
    for (const [index, edit] of unreadable.entries()) {
      assert.deepEqual(review(COVERING_LOSS, edit).showdownWinners, [], `edit ${index}`);
    }
  });
});
