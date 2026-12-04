/**
 * A Legend's noise stays inside the bounds the policy states, and what it says about a decision is the
 * decision it made. The bounds are the header's own sentence, `p = (1 - noise) x p_score + noise / k` over
 * the plausible actions, with a free-check fold and a fold of a won hand at exactly zero. Spots are dealt
 * by the engine, and the nut spots are built from a fixed deck so their equity is 1 by construction.
 * Sampled frequencies are `test/simulation/sampler-calibration.test.ts`; this file does not repeat them.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Action,
  applyAction,
  type Card,
  createDeterministicRandomForTests,
  type HandState,
  type LegalAction,
  legalActions,
  type PlayerView,
  parseCards,
  redactFor,
  seatAt,
  startHand,
} from '@prl/poker-engine';
import { explainModelDecision } from '../../src/commentary.ts';
import { profileDisclosure } from '../../src/labelling.ts';
import { createOpponentModel } from '../../src/opponent-model.ts';
import { decide, type PolicyDecision } from '../../src/policy.ts';
import { DIFFICULTY_SETTINGS, type Difficulty, expressTraits, PROFILES } from '../../src/profiles.ts';
import { TRAIT_LABELS } from '../../src/traits.ts';

const DIFFICULTIES: readonly Difficulty[] = ['educational', 'realistic', 'expert'];
/** The noise each difficulty states in its own settings, written out so a silent change is visible. */
const STATED_NOISE: Readonly<Record<Difficulty, number>> = {
  educational: 0.18,
  realistic: 0.1,
  expert: 0.05,
};
/** The header's threshold, as a player would put it: past nine in ten, folding to a bet is a mistake. */
const WON_HAND_EQUITY = 0.9;
const EPSILON = 1e-9;

function reach(actual: number, floor: number, rule: string): void {
  assert.ok(actual >= floor, `${rule}: reached ${actual}, expected at least ${floor}`);
}

function stream(seed: number): () => number {
  let word = (seed * 2654435761) >>> 0 || 1;
  return () => {
    word ^= word << 13;
    word ^= word >>> 17;
    word ^= word << 5;
    return (word >>> 0) / 4294967296;
  };
}

interface Spot {
  readonly seed: number;
  readonly seat: number;
  readonly holeCards: readonly [Card, Card];
  readonly view: PlayerView;
}

/** A hand played to a random point by random legal actions, at 2 to 6 seats and mixed stack depths. */
function dealtSpot(seed: number): Spot | null {
  const draw = stream(seed);
  const players = 2 + Math.floor(draw() * 5);
  const started = startHand({
    handId: `noise-${seed}`,
    roomId: 'noise-property',
    handNumber: seed,
    config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
    buttonSeat: Math.floor(draw() * players),
    seats: Array.from({ length: players }, (_, seat) => ({
      seat,
      playerId: `p${seat}`,
      stack: 150 + Math.floor(draw() * 3000),
    })),
    random: createDeterministicRandomForTests(seed),
  });
  let state: HandState = started.state;
  const steps = Math.floor(draw() * 14);
  for (let step = 0; step < steps; step += 1) {
    const seat = state.toAct;
    if (seat === null) break;
    const legal = legalActions(state, seat);
    const roll = draw();
    const pick =
      roll < 0.12
        ? legal.find((entry) => entry.type === 'fold')
        : roll < 0.35
          ? legal.find((entry) => entry.type === 'bet' || entry.type === 'raise')
          : legal.find((entry) => entry.type === 'check' || entry.type === 'call');
    const chosen = pick ?? legal.find((entry) => entry.type !== 'fold') ?? legal[0];
    if (chosen === undefined) break;
    const action: Action =
      chosen.type === 'bet' || chosen.type === 'raise'
        ? { type: chosen.type, to: chosen.minTo ?? 0 }
        : { type: chosen.type };
    state = applyAction(state, seat, action).state;
    if (state.street === 'complete' || state.street === 'showdown') return null;
  }
  const seat = state.toAct;
  if (seat === null) return null;
  const holeCards = seatAt(state, seat).holeCards;
  if (holeCards === null) return null;
  return { seed, seat, holeCards, view: redactFor(state, { viewerSeat: seat }) };
}

function decideAt(spot: Spot, profileIndex: number, difficulty: Difficulty, seed: number): PolicyDecision {
  const profile = PROFILES[profileIndex];
  assert.ok(profile);
  return decide({
    view: spot.view,
    holeCards: spot.holeCards,
    seat: spot.seat,
    traits: expressTraits(profile, difficulty),
    difficulty: DIFFICULTY_SETTINGS[difficulty],
    observations: createOpponentModel(spot.seat),
    random: createDeterministicRandomForTests(seed),
  });
}

const sameAction = (left: Action, right: Action): boolean =>
  left.type === right.type && ('to' in left ? left.to : undefined) === ('to' in right ? right.to : undefined);

/** The first voluntary preflop decision, read off the view the way a tracker counts VPIP. */
function isEntryDecision(view: PlayerView, seat: number): boolean {
  return (
    view.street === 'preflop' &&
    !view.actions.some((logged) => logged.seat === seat && logged.action.type !== 'fold')
  );
}

const SPOT_SEEDS = Array.from({ length: 100 }, (_, index) => index + 1);
const SPOTS = SPOT_SEEDS.map(dealtSpot).filter((spot): spot is Spot => spot !== null);
const DECISIONS = SPOTS.flatMap((spot, index) =>
  DIFFICULTIES.map((difficulty, offset) => {
    const profileIndex = (index * 3 + offset) % PROFILES.length;
    return {
      spot,
      difficulty,
      profileIndex,
      decision: decideAt(spot, profileIndex, difficulty, spot.seed * 7 + offset),
    };
  }),
);

test(`the noise floor is the mixture the policy states, and an implausible fold gets exactly nothing — property-tested (${DECISIONS.length} decisions, seeds 1..${SPOT_SEEDS.length} × 3 difficulties, profiles in rotation)`, (t) => {
  const reached = { mixture: 0, entry: 0, freeCheckFolds: 0, wonHandFolds: 0, floorDominant: 0 };
  for (const { spot, difficulty, profileIndex, decision } of DECISIONS) {
    const label = `seed ${spot.seed}, ${PROFILES[profileIndex]?.naming.id} @ ${difficulty}, ${spot.view.street}`;
    const noise = STATED_NOISE[difficulty];
    assert.equal(DIFFICULTY_SETTINGS[difficulty].noise, noise, `${difficulty}: the stated noise changed`);
    const toCall = spot.view.amountToCall;
    const plausible = decision.distribution.map(
      (entry) => entry.action.type !== 'fold' || (toCall > 0 && decision.strength.equity < WON_HAND_EQUITY),
    );
    const total = decision.distribution.reduce((sum, entry) => sum + entry.probability, 0);
    assert.ok(Math.abs(total - 1) < EPSILON, `${label}: probabilities sum to ${total}`);
    decision.distribution.forEach((entry, index) => {
      assert.ok(entry.probability >= 0, `${label}: negative probability on ${entry.action.type}`);
      if (plausible[index]) return;
      assert.equal(entry.probability, 0, `${label}: a fold the rule rules out got ${entry.probability}`);
      if (toCall === 0) reached.freeCheckFolds += 1;
      else reached.wonHandFolds += 1;
    });
    const live = decision.distribution.filter((_, index) => plausible[index]);
    const k = live.length;
    if (!isEntryDecision(spot.view, spot.seat)) {
      // Every plausible action keeps at least its share of the uniform part.
      const weightTotal = live.reduce((sum, entry) => sum + Math.max(0, entry.weight), 0);
      for (const entry of live) {
        const scoreShare = weightTotal === 0 ? 1 / k : Math.max(0, entry.weight) / weightTotal;
        const expected = (1 - noise) * scoreShare + noise / k;
        assert.ok(
          Math.abs(entry.probability - expected) < EPSILON,
          `${label}: ${entry.action.type} got ${entry.probability}, the stated mixture gives ${expected}`,
        );
        assert.ok(
          entry.probability >= noise / k - EPSILON,
          `${label}: ${entry.action.type} is under the floor`,
        );
        if ((1 - noise) * scoreShare < noise / k) reached.floorDominant += 1;
      }
      reached.mixture += 1;
    } else {
      // On an entry the floor runs inside the entering group, so VPIP survives the noise.
      const entering = live.filter((entry) =>
        toCall === 0
          ? entry.action.type === 'bet' || entry.action.type === 'raise'
          : entry.action.type !== 'check' && entry.action.type !== 'fold',
      );
      const staying = live.filter((entry) => !entering.includes(entry));
      const mass = entering.reduce((sum, entry) => sum + entry.probability, 0);
      for (const entry of entering) {
        assert.ok(
          entry.probability >= (mass * noise) / entering.length - EPSILON,
          `${label}: entering ${entry.action.type} is under its group's floor`,
        );
      }
      for (const entry of staying) {
        assert.ok(
          Math.abs(entry.probability - (1 - mass) / staying.length) < EPSILON,
          `${label}: not entering is not split evenly`,
        );
      }
      reached.entry += 1;
    }
  }
  reach(reached.mixture, 140, 'postflop and later-preflop decisions checked against the mixture');
  reach(reached.entry, 45, 'first voluntary preflop decisions');
  reach(reached.freeCheckFolds, 80, 'free-check folds held at zero');
  reach(reached.floorDominant, 15, 'actions held up more by the floor than by their own score');
  t.diagnostic(JSON.stringify(reached));
});

/** The engine deals one card a seat at a time from the left of the button, then the board; checked below. */
function royalDeck(
  hero: readonly Card[],
  villain: readonly Card[],
  board: readonly Card[],
  heroIsButton: boolean,
): Card[] {
  const [first, second] = heroIsButton ? [villain, hero] : [hero, villain];
  const top = [first[0], second[0], first[1], second[1], ...board] as Card[];
  const rest = Array.from({ length: 52 }, (_, card) => card).filter((card) => !top.includes(card));
  return [...top, ...rest];
}

interface RoyalSpot {
  readonly name: string;
  readonly hero: readonly [Card, Card];
  readonly view: PlayerView;
  readonly seat: number;
}

const SUITS = ['s', 'h', 'd', 'c'] as const;
const STREETS = ['flop', 'turn', 'river'] as const;

/**
 * Heads-up at 5/10 with deep stacks. The hero holds two royal cards and the board the other three, so
 * no hand can beat or tie it. Facing: the hero is the button and the big blind bets into it.
 */
function royalSpot(
  suitIndex: number,
  street: (typeof STREETS)[number],
  facing: boolean,
  variant: number,
): RoyalSpot {
  const suit = SUITS[suitIndex] as string;
  const ranks = ['A', 'K', 'Q', 'J', 'T'];
  const heldAt = [variant % 5, (variant + 1 + (variant % 4)) % 5];
  const heldRanks = [...new Set(heldAt)].length === 2 ? heldAt : [0, 1];
  const hero = parseCards(heldRanks.map((at) => `${ranks[at]}${suit}`).join(' ')) as [Card, Card];
  const royalBoard = ranks.filter((_, at) => !heldRanks.includes(at)).map((rank) => `${rank}${suit}`);
  const off = SUITS[(suitIndex + 1) % 4] as string;
  const blanks = [`2${off}`, `7${SUITS[(suitIndex + 2) % 4]}`];
  const board = parseCards([...royalBoard, ...blanks].join(' '));
  const villain = parseCards(`3${off} 4${SUITS[(suitIndex + 3) % 4]}`);
  const name = `${heldRanks.map((at) => ranks[at]).join('')}${suit} on the ${street}${facing ? ' facing a bet' : ''}`;
  return playedSpot({ name, hero, villain, board, street, facing, variant });
}

/** Heads-up at 5/10, 20,000 deep, played check-down to `street`; facing, the big blind bets into the button. */
function playedSpot(spec: {
  readonly name: string;
  readonly hero: readonly [Card, Card];
  readonly villain: readonly Card[];
  readonly board: readonly Card[];
  readonly street: (typeof STREETS)[number];
  readonly facing: boolean;
  readonly variant: number;
  readonly betFraction?: number;
}): RoyalSpot {
  const { hero, villain, board, street, facing, variant } = spec;
  const heroSeat = facing ? 0 : 1;
  const started = startHand({
    handId: `fixed-${variant}-${street}-${facing}`,
    roomId: 'fixed-property',
    handNumber: 1,
    config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 2, actionTimeoutSeconds: 30 },
    buttonSeat: 0,
    seats: [0, 1].map((seat) => ({ seat, playerId: `p${seat}`, stack: 20_000 })),
    random: createDeterministicRandomForTests(variant + 1),
    fixedDeck: royalDeck(hero, villain, board, facing),
  });
  let state = started.state;
  assert.deepEqual(
    seatAt(state, heroSeat).holeCards,
    hero,
    `${spec.name}: the deck did not deal the hero its cards`,
  );
  const act = (seat: number, action: Action) => {
    state = applyAction(state, seat, action).state;
  };
  act(0, { type: 'call' });
  act(1, { type: 'check' });
  const target = STREETS.indexOf(street);
  for (let passed = 0; passed < target; passed += 1) {
    act(1, { type: 'check' });
    act(0, { type: 'check' });
  }
  if (facing) {
    const bet = legalActions(state, 1).find((entry) => entry.type === 'bet');
    assert.ok(bet?.minTo !== undefined);
    const to =
      spec.betFraction === undefined
        ? bet.minTo * (2 + (variant % 3))
        : Math.round(state.potFromPreviousStreets * spec.betFraction);
    act(1, { type: 'bet', to: Math.max(bet.minTo, to) });
  }
  assert.equal(state.toAct, heroSeat, `${spec.name}: the hero is not to act`);
  assert.deepEqual(state.board, board.slice(0, 3 + target), `${spec.name}: the deck dealt another board`);
  return { name: spec.name, hero, view: redactFor(state, { viewerSeat: heroSeat }), seat: heroSeat };
}

test('no Legend at any difficulty puts weight on folding a royal flush to a bet — proved (exhaustive over 12 profiles × 3 difficulties × 3 streets × 4 suits, one royal holding each)', (t) => {
  let checked = 0;
  for (const [suitIndex] of SUITS.entries()) {
    for (const street of STREETS) {
      const spot = royalSpot(suitIndex, street, true, suitIndex * 3 + STREETS.indexOf(street));
      assert.ok(spot.view.amountToCall > 0, `${spot.name}: nothing to call`);
      for (const [profileIndex] of PROFILES.entries()) {
        for (const difficulty of DIFFICULTIES) {
          const decision = decideAt(
            { seed: checked, seat: spot.seat, holeCards: spot.hero, view: spot.view },
            profileIndex,
            difficulty,
            checked + 1,
          );
          const fold = decision.distribution.find((entry) => entry.action.type === 'fold');
          assert.ok(fold, `${spot.name}: the engine offered no fold, so the clause is not reached`);
          assert.equal(
            fold.probability,
            0,
            `${spot.name}, ${PROFILES[profileIndex]?.naming.id} @ ${difficulty}`,
          );
          assert.notEqual(decision.action.type, 'fold', `${spot.name}: folded the nuts`);
          checked += 1;
        }
      }
    }
  }
  reach(checked, 432, 'royal-flush decisions facing a bet');
  t.diagnostic(`decisions ${checked}`);
});

/** Made hands near the bar: the nut flush 154f59e measured, and weaker flushes and sets below and above it. */
const NEAR_BAR_SPOTS = [
  ['Ah 5h', 'Kh 9h 2h 3c 8d'],
  ['Ah 4h', 'Kh 9h 2h 3c 8d'],
  ['Qh Jh', 'Kh 9h 2h 3c 8d'],
  ['9c 9d', 'Kh 9h 2s 3c 8d'],
  ['Kc Kd', 'Kh 9h 2s 3c 8d'],
  ['8h 7h', 'Kh 9h 2h 3c 8d'],
] as const;

test(`facing a bet, a fold is funded below nine in ten equity and never above it — property-tested (${NEAR_BAR_SPOTS.length} made hands × flop and river × 12 profiles, difficulties in rotation)`, (t) => {
  let above = 0;
  let below = 0;
  for (const [index, [heroText, boardText]] of NEAR_BAR_SPOTS.entries()) {
    for (const street of ['flop', 'river'] as const) {
      const hero = parseCards(heroText) as unknown as [Card, Card];
      const board = parseCards(boardText);
      const used = new Set([...hero, ...board]);
      const villain = Array.from({ length: 52 }, (_, card) => card)
        .filter((card) => !used.has(card))
        .slice(0, 2);
      const spot = playedSpot({
        name: `${heroText} on ${boardText
          .split(' ')
          .slice(0, 3 + STREETS.indexOf(street))
          .join(' ')}`,
        hero,
        villain,
        board,
        street,
        facing: true,
        variant: index,
        betFraction: 0.5,
      });
      for (const [profileIndex] of PROFILES.entries()) {
        for (const difficulty of [DIFFICULTIES[(profileIndex + index) % 3] as Difficulty]) {
          const decision = decideAt(
            { seed: index, seat: spot.seat, holeCards: spot.hero, view: spot.view },
            profileIndex,
            difficulty,
            index * 97 + profileIndex,
          );
          const fold = decision.distribution.find((entry) => entry.action.type === 'fold');
          assert.ok(fold);
          const label = `${spot.name}, ${PROFILES[profileIndex]?.naming.id} @ ${difficulty}, equity ${decision.strength.equity}`;
          if (decision.strength.equity >= WON_HAND_EQUITY) {
            assert.equal(fold.probability, 0, `${label}: a won hand folded`);
            if (decision.strength.equity < 0.99) above += 1;
          } else {
            assert.ok(
              fold.probability >= STATED_NOISE[difficulty] / decision.distribution.length - EPSILON,
              `${label}: the floor was withheld`,
            );
            below += 1;
          }
        }
      }
    }
  }
  reach(above, 40, 'decisions between the bar and certainty, where a fold must be unfunded');
  reach(below, 10, 'decisions under the bar, where the floor must fund a fold');
  t.diagnostic(`above ${above}, below ${below}`);
});

test(`what a decision says is what it did: the named action, its printed share, its traits and its sizes — property-tested (${DECISIONS.length} decisions, the same seeds)`, (t) => {
  const reached = { named: 0, sized: 0, replayed: 0, explained: 0, sampledNonModal: 0 };
  for (const { spot, difficulty, profileIndex, decision } of DECISIONS) {
    const profile = PROFILES[profileIndex];
    assert.ok(profile);
    const label = `seed ${spot.seed}, ${profile.naming.id} @ ${difficulty}`;
    const traits = expressTraits(profile, difficulty);
    const offered = spot.view.legalActions;
    // One entry per legal action, in the engine's order, and every bet inside that action's bounds.
    assert.deepEqual(
      decision.distribution.map((entry) => entry.action.type),
      offered.map((entry) => entry.type),
      `${label}: the distribution is not the legal set`,
    );
    decision.distribution.forEach((entry, index) => {
      const legal = offered[index] as LegalAction;
      if (entry.action.type !== 'bet' && entry.action.type !== 'raise') return;
      const to = entry.action.to;
      assert.ok(Number.isInteger(to), `${label}: ${to} is not a whole number of chips`);
      assert.ok(
        to >= (legal.minTo ?? 0) && to <= (legal.maxTo ?? 0),
        `${label}: ${to} is outside ${legal.minTo}..${legal.maxTo}`,
      );
      reached.sized += 1;
    });
    const chosen = decision.distribution.find((entry) => sameAction(entry.action, decision.action));
    assert.ok(chosen, `${label}: the sampled action is not one it weighed`);
    assert.ok(chosen.probability > 0, `${label}: sampled an action it gave no weight`);
    const top = Math.max(...decision.distribution.map((entry) => entry.probability));
    if (chosen.probability < top) reached.sampledNonModal += 1;

    const said =
      /^This model prefers to (fold|check|call|bet to (\d+)|raise to (\d+)) here, with (\d+\.\d)% of its weight on that action/u.exec(
        decision.modelPreference,
      );
    assert.ok(said, `${label}: the headline does not name an action: ${decision.modelPreference}`);
    const action = said[1] ?? '';
    const named: Action = action.startsWith('bet')
      ? { type: 'bet', to: Number(said[2]) }
      : action.startsWith('raise')
        ? { type: 'raise', to: Number(said[3]) }
        : { type: action as 'fold' | 'check' | 'call' };
    assert.ok(
      sameAction(named, decision.action),
      `${label}: says ${action}, did ${JSON.stringify(decision.action)}`,
    );
    assert.equal(said[4], (chosen.probability * 100).toFixed(1), `${label}: printed a share it did not give`);
    reached.named += 1;

    assert.ok(decision.drivingTraits.length >= 1 && decision.drivingTraits.length <= 3, label);
    assert.equal(
      new Set(decision.drivingTraits.map((entry) => entry.key)).size,
      decision.drivingTraits.length,
      label,
    );
    for (const driving of decision.drivingTraits) {
      assert.equal(
        driving.label,
        TRAIT_LABELS[driving.key],
        `${label}: ${driving.key} reported under another label`,
      );
      assert.equal(
        driving.value,
        traits[driving.key],
        `${label}: ${driving.key} reported a value not in force`,
      );
    }

    const again = decideAt(spot, profileIndex, difficulty, spot.seed * 7 + DIFFICULTIES.indexOf(difficulty));
    assert.deepEqual(again, decision, `${label}: the same seed decided differently`);
    reached.replayed += 1;

    const reasoning = explainModelDecision({
      decision: { ...decision, traits },
      profile,
      disclosure: profileDisclosure(profile.naming, 'attributed'),
      view: spot.view,
    });
    const verb = /^This model prefers to (fold|check|call|bet|raise)\b/u.exec(reasoning.modelPreference)?.[1];
    assert.equal(verb, decision.action.type, `${label}: the explanation names another action`);
    const listed = reasoning.actionProbabilities.map((entry) => entry.probability);
    assert.deepEqual(
      [...listed].sort((left, right) => right - left),
      listed,
      `${label}: the listed probabilities are not in order`,
    );
    assert.deepEqual(
      [...listed].sort((left, right) => left - right),
      decision.distribution.map((entry) => entry.probability).sort((left, right) => left - right),
      `${label}: the explanation lists other probabilities than the decision weighed`,
    );
    for (const driving of reasoning.drivingTraits) {
      assert.equal(
        driving.value,
        traits[driving.key],
        `${label}: explained ${driving.key} at a value not in force`,
      );
    }
    reached.explained += 1;
  }
  reach(reached.named, DECISIONS.length, 'headlines parsed');
  reach(reached.sized, 200, 'bet and raise sizes checked');
  reach(reached.sampledNonModal, 60, 'decisions that sampled an action other than the most likely');
  t.diagnostic(JSON.stringify(reached));
});

const JITTER_SEEDS = Array.from({ length: 20 }, (_, index) => index + 1);

test(`a bet size moves by the sizing jitter and no more: at most ±25% at full variance — property-tested (12 profiles × 2 royal spots × ${JITTER_SEEDS.length} seeds)`, (t) => {
  let spreads = 0;
  let moved = 0;
  for (const [index, profile] of PROFILES.entries()) {
    for (const street of ['flop', 'river'] as const) {
      // The nuts and a fresh read hold every other factor of the size still, so only the jitter moves it.
      const spot = royalSpot(index % 4, street, false, index);
      const added: number[] = [];
      for (const seed of JITTER_SEEDS) {
        const decision = decideAt(
          { seed, seat: spot.seat, holeCards: spot.hero, view: spot.view },
          index,
          'realistic',
          seed * 131 + index,
        );
        const bet = decision.distribution.find((entry) => entry.action.type === 'bet');
        const legal = spot.view.legalActions.find((entry) => entry.type === 'bet');
        assert.ok(
          bet && bet.action.type === 'bet' && legal?.minTo !== undefined && legal.maxTo !== undefined,
        );
        if (bet.action.to <= legal.minTo || bet.action.to >= legal.maxTo) continue;
        added.push(bet.action.to);
      }
      const variance = Math.min(1, Math.max(0, expressTraits(profile, 'realistic').sizingVariance));
      const low = Math.min(...added);
      const high = Math.max(...added);
      const label = `${profile.naming.id}, ${spot.name}, sizing variance ${variance}`;
      assert.ok(
        added.length >= JITTER_SEEDS.length / 2,
        `${label}: too many sizes clamped to see the jitter`,
      );
      // Rounding to a whole chip moves each end by at most half a chip.
      const bound = (1 + 0.25 * variance) / (1 - 0.25 * variance);
      assert.ok(
        (high - 0.5) / (low + 0.5) <= bound + EPSILON,
        `${label}: sizes ${low}..${high} spread past ×${bound.toFixed(3)}`,
      );
      if (high > low) moved += 1;
      spreads += 1;
    }
  }
  reach(spreads, 24, 'royal spots measured');
  reach(moved, 20, 'spots where the jitter visibly moved the size');
  t.diagnostic(`spots ${spreads}, moved ${moved}`);
});
