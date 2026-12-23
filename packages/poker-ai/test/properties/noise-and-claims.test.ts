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
import { preferredPotFraction, TRAIT_LABELS, type Traits } from '../../src/traits.ts';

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

function decideAt(
  spot: Spot,
  profileIndex: number,
  difficulty: Difficulty,
  seed: number,
  override: { readonly noise?: number; readonly traits?: Partial<Traits> } = {},
): PolicyDecision {
  const profile = PROFILES[profileIndex];
  assert.ok(profile);
  return decide({
    view: spot.view,
    holeCards: spot.holeCards,
    seat: spot.seat,
    traits: { ...expressTraits(profile, difficulty), ...override.traits },
    difficulty: {
      ...DIFFICULTY_SETTINGS[difficulty],
      ...(override.noise === undefined ? {} : { noise: override.noise }),
    },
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
    const seed = spot.seed * 7 + offset;
    return { spot, difficulty, profileIndex, seed, decision: decideAt(spot, profileIndex, difficulty, seed) };
  }),
);

/** Won hands facing a bet, where a fold must get nothing; the dealt spots almost never reach one. */
function wonHandDecisions(): typeof DECISIONS {
  return SUITS.flatMap((_, suitIndex) =>
    STREETS.flatMap((street, streetIndex) => {
      const royal = royalSpot(suitIndex, street, true, suitIndex * 3 + streetIndex);
      const spot: Spot = {
        seed: 1000 + suitIndex * 3 + streetIndex,
        seat: royal.seat,
        holeCards: royal.hero,
        view: royal.view,
      };
      return DIFFICULTIES.map((difficulty, offset) => {
        const profileIndex = (suitIndex * 3 + streetIndex + offset * 4) % PROFILES.length;
        const seed = spot.seed * 7 + offset;
        return {
          spot,
          difficulty,
          profileIndex,
          seed,
          decision: decideAt(spot, profileIndex, difficulty, seed),
        };
      });
    }),
  );
}
const WON_HAND_COUNT = 4 * 3 * DIFFICULTIES.length;

test(`the noise floor is the mixture the policy states, it moves no weight across the entry line, and an implausible fold gets exactly nothing — property-tested (${DECISIONS.length + WON_HAND_COUNT} decisions: seeds 1..${SPOT_SEEDS.length} × 3 difficulties with profiles in rotation, plus ${WON_HAND_COUNT} royal flushes facing a bet)`, (t) => {
  const reached = {
    mixture: 0,
    entry: 0,
    entryMassMovable: 0,
    raiseSplit: 0,
    freeCheckFolds: 0,
    wonHandFolds: 0,
    floorDominant: 0,
  };
  const all = [...DECISIONS, ...wonHandDecisions()];
  assert.equal(all.length, DECISIONS.length + WON_HAND_COUNT);
  for (const { spot, difficulty, profileIndex, seed, decision } of all) {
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
      const enteringMass = (entries: readonly { action: Action; probability: number }[]) =>
        entries
          .filter((entry) => entering.some((other) => sameAction(other.action, entry.action)))
          .reduce((sum, entry) => sum + entry.probability, 0);
      const mass = enteringMass(decision.distribution);
      // VPIP is how often a hand enters, so the same spot and seed with no noise must enter as often.
      const quiet = enteringMass(decideAt(spot, profileIndex, difficulty, seed, { noise: 0 }).distribution);
      assert.ok(
        Math.abs(mass - quiet) < EPSILON,
        `${label}: noise moved the entering mass from ${quiet} to ${mass}`,
      );
      // A floor mixed across the whole entry would move it whenever the quiet mass is not k_enter / k.
      if (Math.abs(quiet - entering.length / k) > 0.01) reached.entryMassMovable += 1;
      // Unraised with a call and a raise to choose from, raises are the declared share of entries.
      const aggressive = entering.filter((entry) => entry.action.type === 'raise');
      const declared = expressTraits(
        PROFILES[profileIndex] as (typeof PROFILES)[number],
        difficulty,
      ).pfrShareOfVpip;
      const unraised = !spot.view.actions.some(
        (logged) =>
          logged.street === 'preflop' && (logged.action.type === 'bet' || logged.action.type === 'raise'),
      );
      if (
        toCall > 0 &&
        unraised &&
        aggressive.length === 1 &&
        entering.length === 2 &&
        declared >= noise / 2 &&
        declared <= 1 - noise / 2 &&
        mass > 0.01
      ) {
        const share = (aggressive[0]?.probability ?? 0) / mass;
        assert.ok(
          Math.abs(share - declared) < 1e-9,
          `${label}: raises are ${share} of entries, the profile declares ${declared}`,
        );
        reached.raiseSplit += 1;
      }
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
  reach(reached.entryMassMovable, 30, 'entries a floor mixed across the entry line would have moved');
  reach(reached.raiseSplit, 10, 'unraised entries whose raise share was checked against the profile');
  reach(reached.freeCheckFolds, 80, 'free-check folds held at zero');
  reach(reached.wonHandFolds, WON_HAND_COUNT, 'folds of a won hand facing a bet held at zero');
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
  preflopTo?: number,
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
  return playedSpot({
    name,
    hero,
    villain,
    board,
    street,
    facing,
    variant,
    ...(preflopTo === undefined ? {} : { preflopTo }),
  });
}

/**
 * Heads-up at 5/10, 20,000 deep, played check-down to `street`; facing, the big blind bets into the button.
 * `preflopTo`: the button raises to it and the big blind calls, so later sizes are large in chips.
 */
function playedSpot(spec: {
  readonly name: string;
  readonly hero: readonly [Card, Card];
  readonly villain: readonly Card[];
  readonly board: readonly Card[];
  readonly street: (typeof STREETS)[number];
  readonly facing: boolean;
  readonly variant: number;
  readonly betFraction?: number;
  readonly preflopTo?: number;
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
  if (spec.preflopTo === undefined) {
    act(0, { type: 'call' });
    act(1, { type: 'check' });
  } else {
    act(0, { type: 'raise', to: spec.preflopTo });
    act(1, { type: 'call' });
  }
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

/** Made hands whose sampled equity lands within a few thousandths of the bar, measured by a scan. */
const BAR_EDGE_SPOTS = [
  ['Th Jh', 'Kh 9h 2h 3c 8d', 'flop'],
  ['Kd Ah', 'Kh 9h 2h 3c 8d', 'flop'],
  ['2c Tc', 'Td 7d 3c Kh 2s', 'river'],
] as const;
/** How close to the bar a decision must land to locate it; one equity sample at 12,000 is 0.00008. */
const BAR_BAND = 0.003;

function barEdgeSpot(index: number): RoyalSpot {
  const [heroText, boardText, street] = BAR_EDGE_SPOTS[index] as (typeof BAR_EDGE_SPOTS)[number];
  const hero = parseCards(heroText) as unknown as [Card, Card];
  const board = parseCards(boardText);
  const used = new Set([...hero, ...board]);
  const villain = Array.from({ length: 52 }, (_, card) => card)
    .filter((card) => !used.has(card))
    .slice(0, 2);
  return playedSpot({
    name: `${heroText} on ${boardText}, ${street}`,
    hero,
    villain,
    board,
    street,
    facing: true,
    variant: 100 + index,
    betFraction: 0.5,
  });
}

test(`facing a bet, the fold bar is nine in ten to within ±${BAR_BAND}: funded just under it, unfunded from it up — property-tested (${BAR_EDGE_SPOTS.length} made hands × 12 profiles × 3 difficulties, seeds 1..36)`, (t) => {
  let justBelow = 0;
  let justAbove = 0;
  let closestBelow = 0;
  let closestAbove = 1;
  for (const index of BAR_EDGE_SPOTS.keys()) {
    const spot = barEdgeSpot(index);
    for (const [profileIndex] of PROFILES.entries()) {
      for (const [offset, difficulty] of DIFFICULTIES.entries()) {
        const decision = decideAt(
          { seed: index, seat: spot.seat, holeCards: spot.hero, view: spot.view },
          profileIndex,
          difficulty,
          profileIndex * 3 + offset + 1,
        );
        const fold = decision.distribution.find((entry) => entry.action.type === 'fold');
        assert.ok(fold);
        const equity = decision.strength.equity;
        const label = `${spot.name}, ${PROFILES[profileIndex]?.naming.id} @ ${difficulty}, equity ${equity}`;
        if (equity >= WON_HAND_EQUITY) {
          assert.equal(fold.probability, 0, `${label}: a fold at or above the bar was funded`);
          if (equity < WON_HAND_EQUITY + BAR_BAND) justAbove += 1;
          closestAbove = Math.min(closestAbove, equity);
        } else {
          assert.ok(
            fold.probability >= STATED_NOISE[difficulty] / decision.distribution.length - EPSILON,
            `${label}: the floor was withheld under the bar`,
          );
          if (equity >= WON_HAND_EQUITY - BAR_BAND) justBelow += 1;
          closestBelow = Math.max(closestBelow, equity);
        }
      }
    }
  }
  reach(
    justBelow,
    20,
    `decisions in [${WON_HAND_EQUITY - BAR_BAND}, ${WON_HAND_EQUITY}), where a fold is funded`,
  );
  reach(justAbove, 20, `decisions in [${WON_HAND_EQUITY}, ${WON_HAND_EQUITY + BAR_BAND}), where it is not`);
  t.diagnostic(
    `just below ${justBelow}, just above ${justAbove}, closest ${closestBelow} and ${closestAbove}`,
  );
});

/**
 * Seeds at which the sampled equity is exactly 0.9 (3,600/4,000, 7,200/8,000 or 10,800/12,000 trials won),
 * found by a scan of seeds 1..40. The opponent range does not vary by profile, so every profile lands there.
 */
const AT_THE_BAR: readonly (readonly [number, Difficulty, number])[] = [
  [0, 'educational', 14],
  [0, 'realistic', 12],
  [0, 'realistic', 19],
  [2, 'realistic', 19],
  [2, 'realistic', 21],
  [2, 'expert', 26],
];

test(`facing a bet at exactly nine in ten equity, a fold gets nothing — examples (${AT_THE_BAR.length} seeded spots × 12 profiles, equity exactly ${WON_HAND_EQUITY})`, (t) => {
  let atBar = 0;
  for (const [index, difficulty, seed] of AT_THE_BAR) {
    const spot = barEdgeSpot(index);
    for (const [profileIndex] of PROFILES.entries()) {
      const decision = decideAt(
        { seed: index, seat: spot.seat, holeCards: spot.hero, view: spot.view },
        profileIndex,
        difficulty,
        seed,
      );
      const label = `${spot.name}, ${PROFILES[profileIndex]?.naming.id} @ ${difficulty}, seed ${seed}`;
      assert.equal(
        decision.strength.equity,
        WON_HAND_EQUITY,
        `${label}: the spot no longer lands on the bar`,
      );
      const fold = decision.distribution.find((entry) => entry.action.type === 'fold');
      assert.ok(fold, `${label}: the engine offered no fold`);
      assert.equal(fold.probability, 0, `${label}: a fold at the bar was funded`);
      atBar += 1;
    }
  }
  reach(atBar, AT_THE_BAR.length * 12, `decisions at equity exactly ${WON_HAND_EQUITY}`);
  t.diagnostic(`at the bar ${atBar}`);
});

test(`what a decision says is what it did: the named action, its printed share, its traits and its sizes — property-tested (${DECISIONS.length} decisions, the same seeds)`, (t) => {
  const reached = { named: 0, sized: 0, replayed: 0, explained: 0, sampledNonModal: 0, rivalNamed: 0 };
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

    // "Prefers" only for the action with the most weight; a sample that landed elsewhere says it was sampled.
    const others = decision.distribution
      .filter((entry) => entry !== chosen)
      .map((entry) => entry.probability);
    const prefers = chosen.probability > Math.max(0, ...others);
    const said = (
      prefers
        ? /^This model prefers to (fold|check|call|bet to ([\d,]+)|raise to ([\d,]+)) here\. Its settings give that a (\d+\.\d)% chance each time\. It rates/u
        : /^This model chose to (fold|check|call|bet to ([\d,]+)|raise to ([\d,]+)) here\. Its settings give that (?:a (\d+\.\d)% chance each time, and give (fold|check|call|bet to [\d,]+|raise to [\d,]+) a higher one, (\d+\.\d)%\. It picks at random, so the likelier action does not always come up|and (fold|check|call|bet to [\d,]+|raise to [\d,]+) the same chance, (\d+\.\d)%, and it picks at random)\. It rates/u
    ).exec(decision.modelPreference);
    assert.ok(said, `${label}: the headline does not name an action: ${decision.modelPreference}`);
    const action = said[1] ?? '';
    const named: Action = action.startsWith('bet')
      ? { type: 'bet', to: Number(said[2]?.replaceAll(',', '')) }
      : action.startsWith('raise')
        ? { type: 'raise', to: Number(said[3]?.replaceAll(',', '')) }
        : { type: action as 'fold' | 'check' | 'call' };
    assert.ok(
      sameAction(named, decision.action),
      `${label}: says ${action}, did ${JSON.stringify(decision.action)}`,
    );
    const tied = !prefers && top === chosen.probability;
    const share = tied ? said[8] : said[4];
    assert.equal(share, (chosen.probability * 100).toFixed(1), `${label}: printed a share it did not give`);
    if (!prefers) {
      // "Another action carried more weight" named nothing, and read as the sentence denying itself.
      const likelier = tied ? said[7] : said[5];
      const rival = decision.distribution.find(
        (entry) => entry !== chosen && entry.action.type === likelier?.split(' ')[0],
      );
      assert.equal(rival?.probability, top, `${label}: "${likelier}" is not the likelier action`);
      if (!tied) {
        assert.equal(said[6], (top * 100).toFixed(1), `${label}: printed a share the rival did not have`);
      }
      reached.rivalNamed += 1;
    }
    // Preflop the figure is the hand's rank inside its declared playing range, not a share of the opponent's.
    const standing = `${(decision.strength.relativeStrength * 100).toFixed(1)}% of the hands it`;
    const standingSentence =
      decision.strength.method !== 'preflop-table'
        ? `It beats ${standing} assumes the opponent holds.`
        : decision.strength.relativeStrength > 0
          ? `This hand ranks above ${standing} plays before adjusting for seat and price.`
          : 'This hand is outside the range it plays before adjusting for seat and price.';
    assert.ok(
      decision.modelPreference.includes(standingSentence),
      `${label}: the headline misstates what its strength figure measures: ${decision.modelPreference}`,
    );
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
    const verb = /^This model(?: prefers|’s sampled action was) to (fold|check|call|bet|raise)\b/u.exec(
      reasoning.modelPreference,
    )?.[1];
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
  reach(reached.rivalNamed, 60, 'headlines that named the likelier action');
  t.diagnostic(JSON.stringify(reached));
});

const JITTER_SEEDS = Array.from({ length: 20 }, (_, index) => index + 1);
/** Raised preflop to 500 and called, so a size is hundreds of chips and a half-chip rounding is noise. */
const JITTER_PREFLOP_TO = 500;
/** Unbet holdings the hero opens on: king high, an underpair, top pair (relative strength 0, 0.36, 0.62). */
const WEAKER_SIZING_SPOTS = [
  ['Qc Td', 'Kh 9h 2s 3c 8d', 'river'],
  ['5c 5d', 'Kh 9h 2s 3c 8d', 'flop'],
  ['Kc Qd', 'Kh 9h 2s 3c 8d', 'river'],
] as const;

function weakerSizingSpot(index: number): RoyalSpot {
  const [heroText, boardText, street] = WEAKER_SIZING_SPOTS[index] as (typeof WEAKER_SIZING_SPOTS)[number];
  const hero = parseCards(heroText) as unknown as [Card, Card];
  const board = parseCards(boardText);
  const used = new Set([...hero, ...board]);
  const villain = Array.from({ length: 52 }, (_, card) => card)
    .filter((card) => !used.has(card))
    .slice(0, 2);
  return playedSpot({
    name: `${heroText} on ${boardText}, ${street}`,
    hero,
    villain,
    board,
    street,
    facing: false,
    variant: 200 + index,
    preflopTo: JITTER_PREFLOP_TO,
  });
}

test(`a bet size moves by the sizing jitter and no more: high over low within (1 + 25% × variance) / (1 - 25% × variance), and within ±25% × variance of a centre whose strength factor is copied from the policy, on both sides of it — property-tested (12 profiles × (2 royal + ${WEAKER_SIZING_SPOTS.length} weaker holdings) × ${JITTER_SEEDS.length} seeds)`, (t) => {
  const weaker = WEAKER_SIZING_SPOTS.map((_, index) => weakerSizingSpot(index));
  let spreads = 0;
  let below = 0;
  let above = 0;
  let underNuts = 0;
  const strengths = new Set<number>();
  for (const [index, profile] of PROFILES.entries()) {
    // The royals hold every other factor of the size still; the weaker hands move the strength factor.
    const spots = [
      royalSpot(index % 4, 'flop', false, index, JITTER_PREFLOP_TO),
      royalSpot(index % 4, 'river', false, index, JITTER_PREFLOP_TO),
      ...weaker,
    ];
    for (const measured of spots) {
      const spot: Spot = { seed: index, seat: measured.seat, holeCards: measured.hero, view: measured.view };
      const legal = spot.view.legalActions.find((entry) => entry.type === 'bet');
      assert.ok(legal?.minTo !== undefined && legal.maxTo !== undefined);
      const betOf = (decision: PolicyDecision): number => {
        const bet = decision.distribution.find((entry) => entry.action.type === 'bet');
        assert.ok(bet && bet.action.type === 'bet');
        return bet.action.to;
      };
      // With no variance there is no jitter and no strength scaling: the size the rest of the policy picks.
      const plain = JITTER_SEEDS.slice(0, 3).map((seed) =>
        betOf(decideAt(spot, index, 'realistic', seed, { traits: { sizingVariance: 0 } })),
      );
      assert.equal(
        new Set(plain).size,
        1,
        `${profile.naming.id}, ${measured.name}: sizes moved with no variance`,
      );
      const plainSize = plain[0] as number;
      // The absolute anchor: no variance and neutral pressure leave the profile's declared share of the pot.
      const declared = betOf(
        decideAt(spot, index, 'realistic', 1, { traits: { sizingVariance: 0, pressureTendency: 0.5 } }),
      );
      const fraction = preferredPotFraction(expressTraits(profile, 'realistic'));
      assert.ok(
        Math.abs(declared - spot.view.potTotal * fraction) <= 0.5,
        `${profile.naming.id}, ${measured.name}: bet ${declared} into ${spot.view.potTotal}, declared ${fraction}`,
      );
      const variance = Math.min(1, Math.max(0, expressTraits(profile, 'realistic').sizingVariance));
      const label = `${profile.naming.id}, ${measured.name}, sizing variance ${variance}`;
      let sideBelow = 0;
      let sideAbove = 0;
      let high = 0;
      let low = Number.POSITIVE_INFINITY;
      const seen = new Set<number>();
      for (const seed of JITTER_SEEDS) {
        const decision = decideAt(spot, index, 'realistic', seed * 131 + index);
        seen.add(decision.strength.relativeStrength);
        // Copied from the policy: variance scales the size by 0.5 × (relativeStrength - 0.5) × variance.
        const strength = 1 + 0.5 * (decision.strength.relativeStrength - 0.5) * variance;
        const centre = plainSize * strength;
        const size = betOf(decision);
        assert.ok(size > legal.minTo && size < legal.maxTo, `${label}: ${size} was clamped`);
        // One chip covers the rounding of the plain size, scaled, and of this one.
        assert.ok(
          size >= centre * (1 - 0.25 * variance) - 1 && size <= centre * (1 + 0.25 * variance) + 1,
          `${label}: ${size} is outside ${centre.toFixed(1)} × (1 ± ${(0.25 * variance).toFixed(3)})`,
        );
        if (size < centre * (1 - 0.1 * variance) - 1) sideBelow += 1;
        if (size > centre * (1 + 0.1 * variance) + 1) sideAbove += 1;
        high = Math.max(high, size);
        low = Math.min(low, size);
      }
      // A spot's strength is fixed, so the jitter alone spreads its sizes; this bound copies no factor.
      assert.equal(seen.size, 1, `${label}: relative strength moved between seeds`);
      assert.ok(
        (high - 0.5) / (low + 0.5) <= (1 + 0.25 * variance) / (1 - 0.25 * variance),
        `${label}: sizes ${low}..${high} spread wider than ±${(0.25 * variance).toFixed(3)}`,
      );
      if (variance >= 0.1) {
        assert.ok(
          sideBelow > 0 && sideAbove > 0,
          `${label}: sizes on one side only (${sideBelow}, ${sideAbove})`,
        );
      }
      const relative = [...seen][0] as number;
      strengths.add(relative);
      if (relative <= 0.75) underNuts += 1;
      below += sideBelow;
      above += sideAbove;
      spreads += 1;
    }
  }
  reach(spreads, 12 * (2 + WEAKER_SIZING_SPOTS.length), 'spots measured');
  reach(underNuts, 12 * 2, 'spots measured at a relative strength of 0.75 or less');
  reach(strengths.size, 4, 'distinct relative strengths measured');
  reach(below, 200, 'sizes clearly under their centre');
  reach(above, 200, 'sizes clearly over their centre');
  t.diagnostic(
    `spots ${spreads}, under the nuts ${underNuts}, strengths ${[...strengths].map((value) => value.toFixed(3)).join(' ')}, below ${below}, above ${above}`,
  );
});
