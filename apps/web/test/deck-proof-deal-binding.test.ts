/**
 * "Proof holds" must mean the proved cards ARE the board and shown hands on the page, at the deck
 * positions the deal gives them. Every proof below hashes correctly against the published root, so only
 * the binding to the hand can tell the honest reveal from the others.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  applyAction,
  cardToString,
  createDeterministicRandomForTests,
  type DeckReveal,
  type HandState,
  legalActions,
  orderFrom,
  revealPositions,
  type StartedHand,
  startHand,
} from '@prl/poker-engine';
import { handReviewFixture } from '../src/fixtures/review.ts';
import { checkDeckProof, outcomeOf, type PublicDealSource, publicDealOf } from '../src/lib/deck-proof.ts';

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

/** The review fields the binding reads, shaped as the API shapes them from a settled hand. */
function reviewOf(state: HandState, startingStacks: ReadonlyMap<number, number>): PublicDealSource {
  const shown = new Set((state.result?.showdowns ?? []).map((showdown) => showdown.seat));
  return {
    hand: { board: state.board.map(cardToString) },
    seats: state.seats.map((seat) => ({
      seat: seat.seat,
      startingStack: startingStacks.get(seat.seat) ?? 0,
      holeCards: shown.has(seat.seat) ? (seat.holeCards?.map(cardToString) ?? null) : null,
      showedDown: shown.has(seat.seat),
    })),
  };
}

function check(reveal: DeckReveal, state: HandState, source: PublicDealSource) {
  return checkDeckProof(wire(reveal), state.commitment.root, state.commitment.context, publicDealOf(source));
}

/** Three seats, everybody checks it down: the honest reveal is positions 0-10. */
function checkedDown(): { readonly started: StartedHand; readonly state: HandState } {
  const started = startHand({
    handId: 'hand_x',
    roomId: 'room_x',
    handNumber: 7,
    config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 3, actionTimeoutSeconds: 30 },
    buttonSeat: 0,
    seats: [0, 1, 2].map((seat) => ({ seat, playerId: `p${seat}`, stack: 1000 })),
    random: createDeterministicRandomForTests(11),
  });
  let state = started.state;
  state = applyAction(state, 0, { type: 'call' }).state;
  state = applyAction(state, 1, { type: 'call' }).state;
  state = applyAction(state, 2, { type: 'check' }).state;
  while (state.street !== 'complete' && state.toAct !== null) {
    state = applyAction(state, state.toAct, { type: 'check' }).state;
  }
  return { started, state };
}

const STACKS_1000 = new Map([0, 1, 2].map((seat) => [seat, 1000]));

describe('a proof of other deck positions is not a proof of this hand', () => {
  it('proves the honest reveal, the board at 6-10 and both hands round the table', () => {
    const { state } = checkedDown();
    const honest = state.result?.reveal;
    assert.ok(honest !== undefined);
    assert.deepEqual(
      honest.cards.map((card) => card.index).sort((a, b) => a - b),
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    );
    assert.equal(outcomeOf(check(honest, state, reviewOf(state, STACKS_1000)), false), 'proved');
  });

  it('refuses a board proved from positions 40-44, which the deal never reached', () => {
    // The final review's probe: every hash checks out against the published root.
    const { started, state } = checkedDown();
    const swapped = revealPositions(state.commitment, started.secret, [40, 41, 42, 43, 44]);
    const result = check(swapped, state, reviewOf(state, STACKS_1000));
    assert.equal(outcomeOf(result, false), 'mismatch');
    assert.match(result.state === 'checked' ? (result.result.reason ?? '') : '', /position 6\b/u);
  });

  it('refuses the right positions when the page shows other cards there', () => {
    const { state } = checkedDown();
    const honest = state.result?.reveal;
    assert.ok(honest !== undefined);
    const source = reviewOf(state, STACKS_1000);
    const board = [...source.hand.board];
    board.reverse();
    const result = check(honest, state, { ...source, hand: { board } });
    assert.equal(outcomeOf(result, false), 'mismatch');
  });

  it('refuses shown hole cards proved from another seat’s positions', () => {
    // Seats 1 and 2 show; prove them from seats 0 and 1's positions, the board where it was dealt.
    const { started, state } = checkedDown();
    const order = orderFrom(state.buttonSeat, 3, [0, 1, 2]);
    const at = (seat: number): number[] => [order.indexOf(seat), order.indexOf(seat) + 3];
    const shifted = revealPositions(state.commitment, started.secret, [6, 7, 8, 9, 10, ...at(0), ...at(1)]);
    const source = reviewOf(state, STACKS_1000);
    const twoShow: PublicDealSource = {
      ...source,
      seats: source.seats.map((seat) =>
        seat.seat === 0 ? { ...seat, holeCards: null, showedDown: false } : seat,
      ),
    };
    assert.equal(outcomeOf(check(shifted, state, twoShow), false), 'mismatch');
  });

  it('refuses a reveal that adds a position nobody made public', () => {
    const { started, state } = checkedDown();
    const positions = [...(state.result?.reveal.cards.map((card) => card.index) ?? []), 30];
    const extra = revealPositions(state.commitment, started.secret, positions);
    assert.equal(outcomeOf(check(extra, state, reviewOf(state, STACKS_1000)), false), 'mismatch');
  });

  it('refuses an empty reveal for a hand that shows a board', () => {
    const { started, state } = checkedDown();
    const empty = revealPositions(state.commitment, started.secret, []);
    assert.equal(outcomeOf(check(empty, state, reviewOf(state, STACKS_1000)), false), 'mismatch');
  });

  it('keeps an interrupted hand’s empty reveal interrupted, board or none', () => {
    const { started, state } = checkedDown();
    const empty = revealPositions(state.commitment, started.secret, []);
    const source: PublicDealSource = {
      ...reviewOf(state, STACKS_1000),
      hand: { board: ['Ah', 'Kd', '2c'], interrupted: true },
    };
    assert.equal(outcomeOf(check(empty, state, source), true), 'interrupted');
  });

  it('still reports a failed hash before any binding, so the 6.7 fixture reads as it did', () => {
    const { state } = checkedDown();
    const honest = wire(state.result?.reveal) as { cards: { saltHex: string }[] };
    const first = honest.cards[0];
    assert.ok(first !== undefined);
    first.saltHex = `${first.saltHex[0] === 'a' ? 'b' : 'a'}${first.saltHex.slice(1)}`;
    const result = checkDeckProof(
      honest,
      state.commitment.root,
      state.commitment.context,
      publicDealOf(reviewOf(state, STACKS_1000)),
    );
    assert.equal(outcomeOf(result, false), 'mismatch');
    assert.match(
      result.state === 'checked' ? (result.result.reason ?? '') : '',
      /position \d+ does not prove against the published root/u,
    );
  });
});

/** A small deterministic generator, so a failing hand can be replayed from its seed. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Shape {
  readonly occupied: readonly number[];
  readonly stacks: ReadonlyMap<number, number>;
  readonly buttonSeat: number;
  readonly blinds?: { readonly smallBlindSeat: number | null; readonly bigBlindSeat: number };
  readonly ante: number;
}

/** Heads-up and three to six seats with gaps, a button on an empty chair, dead small blinds, antes. */
function shapeFor(random: () => number): Shape {
  const count = 2 + Math.floor(random() * 5);
  const chairs = [0, 1, 2, 3, 4, 5].sort(() => random() - 0.5).slice(0, count);
  const occupied = [...chairs].sort((a, b) => a - b);
  // Short stacks put seats all-in on the blinds, and some hands then have no decision at all.
  const stacks = new Map(
    occupied.map((seat) => [seat, random() < 0.2 ? 1 + Math.floor(random() * 12) : 200]),
  );
  const ante = random() < 0.25 ? 2 : 0;
  if (occupied.length === 2 || random() < 0.5) {
    const buttonSeat = occupied[Math.floor(random() * occupied.length)] ?? 0;
    return { occupied, stacks, buttonSeat, ante };
  }
  const buttonSeat = Math.floor(random() * 6);
  const after = orderFrom(buttonSeat, 6, occupied);
  const deadSmall = random() < 0.4;
  const smallBlindSeat = deadSmall ? null : (after[0] ?? 0);
  const bigBlindSeat = (deadSmall ? after[0] : after[1]) ?? 0;
  return { occupied, stacks, buttonSeat, blinds: { smallBlindSeat, bigBlindSeat }, ante };
}

function playRandom(seed: number): { readonly state: HandState; readonly shape: Shape } {
  const random = rng(seed);
  const shape = shapeFor(random);
  let state = startHand({
    handId: `hand_${seed}`,
    roomId: 'room_prop',
    handNumber: seed,
    config: { smallBlind: 5, bigBlind: 10, ante: shape.ante, maxSeats: 6, actionTimeoutSeconds: 30 },
    buttonSeat: shape.buttonSeat,
    ...(shape.blinds === undefined ? {} : { blinds: shape.blinds }),
    seats: shape.occupied.map((seat) => ({ seat, playerId: `p${seat}`, stack: shape.stacks.get(seat) ?? 0 })),
    random: createDeterministicRandomForTests(seed),
  }).state;
  for (let guard = 0; state.street !== 'complete' && state.toAct !== null && guard < 200; guard += 1) {
    const legal = legalActions(state, state.toAct);
    const pick = legal[Math.floor(random() * legal.length)];
    if (pick === undefined) break;
    const action =
      pick.type === 'bet' || pick.type === 'raise'
        ? { type: pick.type, to: random() < 0.3 ? (pick.maxTo ?? 0) : (pick.minTo ?? 0) }
        : { type: pick.type };
    state = applyAction(state, state.toAct, action as Parameters<typeof applyAction>[2]).state;
  }
  return { state, shape };
}

describe('every honest hand still proves', () => {
  it('holds on 1,500 engine hands of every shape the table deals', () => {
    const seen = { proved: 0, nothing: 0, headsUp: 0, deadButton: 0, noDecision: 0 };
    for (let seed = 1; seed <= 1500; seed += 1) {
      const { state, shape } = playRandom(seed);
      const reveal = state.result?.reveal;
      assert.ok(reveal !== undefined, `seed ${seed} did not settle`);
      const result = check(reveal, state, reviewOf(state, shape.stacks));
      const outcome = outcomeOf(result, false);
      const why = result.state === 'checked' ? result.result.reason : result.state;
      assert.ok(
        outcome === 'proved' || outcome === 'nothing-to-prove',
        `seed ${seed}: an honest hand read "${outcome}" (${String(why)})`,
      );
      if (outcome === 'proved') seen.proved += 1;
      else seen.nothing += 1;
      if (shape.occupied.length === 2) seen.headsUp += 1;
      if (!shape.occupied.includes(shape.buttonSeat)) seen.deadButton += 1;
      if (state.actions.length === 0) seen.noDecision += 1;
    }
    // A sweep of nothing is not a pass: every shape it claims to cover must have come up.
    for (const [shape, count] of Object.entries(seen)) assert.ok(count > 0, `no ${shape} hand was dealt`);
  });

  it('holds on every bundled review fixture', () => {
    for (const id of ['hand-0041', 'hand-0042']) {
      const review = handReviewFixture(id);
      assert.ok(review !== null, `${id} is not bundled`);
      const result = checkDeckProof(
        review.reveal,
        review.commitmentRoot,
        review.commitmentContext,
        publicDealOf(review),
      );
      const outcome = outcomeOf(result, review.hand.interrupted === true);
      assert.ok(outcome === 'proved' || outcome === 'nothing-to-prove', `${id} read "${outcome}"`);
    }
  });
});

describe('the review page binds the check to the hand it shows', () => {
  // `@prl/ui` cannot load in this runner, so the wiring is read from source.
  const read = (file: string): string =>
    readFileSync(new URL(`../src/components/${file}`, import.meta.url), 'utf8');

  it('hands the verifier the review it replays, and checks against that', () => {
    assert.match(read('HandReplay.tsx'), /<CommitmentVerifier[^>]*\bshown=\{review\}/u);
    assert.match(
      read('CommitmentVerifier.tsx'),
      /checkDeckProof\(reveal, commitmentRoot, commitmentContext, publicDealOf\(shown\)\)/u,
    );
  });
});
