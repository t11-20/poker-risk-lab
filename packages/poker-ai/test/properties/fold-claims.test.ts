/**
 * Property P19: a Legend's prose that says it never folds, or that a bluff against it has no fold equity,
 * is held to the fold probability its own policy puts on postflop spots facing a bet, at each of four bet
 * sizes. Spots are dealt by the engine and played by legal actions; the oracle reads only the policy's
 * distribution.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyAction,
  createDeterministicRandomForTests,
  type HandState,
  legalActions,
  type PlayerView,
  redactFor,
  seatAt,
  startHand,
} from '@prl/poker-engine';
import { createOpponentModel } from '../../src/opponent-model.ts';
import { decide } from '../../src/policy.ts';
import { DIFFICULTY_SETTINGS, expressTraits, PROFILES, type StrategyProfile } from '../../src/profiles.ts';

/**
 * "Almost none" read generously: under one fold in a hundred at every bet size. "Never" would be zero. No
 * shipped profile is near it (the least, calling-station against a minimum bet, folds 23% on 2026-12-04),
 * so the bar decides only a profile written to the claim.
 */
const ALMOST_NEVER = 0.01;

/** A claim that the profile does not fold to a bet, in the words the shipped copy has used. */
const NEVER_FOLDS =
  /\bnever folds\b|\bno fold equity\b|\bfold equity\b[^.]*\b(?:almost none|none at all)\b|\b(?:almost|virtually) no fold equity\b/iu;
const NEGATED = /\b(?:not|isn't|is not|does not|doesn't) (?:true )?(?:that )?(?:it )?never folds\b/iu;

function stream(seed: number): () => number {
  let word = (seed * 2654435761) >>> 0 || 1;
  return () => {
    word ^= word << 13;
    word ^= word >>> 17;
    word ^= word << 5;
    return (word >>> 0) / 4294967296;
  };
}

/** Bet sizes as a fraction of the pot the bettor faced, disjoint so a spot counts in one class only. */
const SIZES = [
  { name: 'min bet', target: (_pot: number, minTo: number) => minTo, low: 0, high: 0.34 },
  { name: 'half pot', target: (pot: number) => Math.round(pot / 2), low: 0.45, high: 0.55 },
  { name: 'pot', target: (pot: number) => pot, low: 0.95, high: 1.05 },
  { name: 'overbet', target: (pot: number) => Math.round(pot * 1.75), low: 1.5, high: 2 },
] as const;
type Size = (typeof SIZES)[number]['name'];
const PER_SIZE = 25;

interface Spot {
  readonly seed: number;
  readonly size: Size;
  readonly seat: number;
  readonly view: PlayerView;
  readonly holeCards: NonNullable<ReturnType<typeof seatAt>['holeCards']>;
}

/**
 * Deals checked or called to a random postflop street, where the seat that can open bets one of the sizes
 * and the next seat to act is the spot. The size is classed by the bet actually made, after the engine's
 * limits.
 */
const SPOTS: readonly Spot[] = (() => {
  const found: Spot[] = [];
  const count = (size: Size) => found.filter((spot) => spot.size === size).length;
  for (let seed = 61001; SIZES.some(({ name }) => count(name) < PER_SIZE) && seed < 66001; seed += 1) {
    const draw = stream(seed);
    const players = 2 + Math.floor(draw() * 5);
    let state: HandState = startHand({
      handId: `fold-claims-${seed}`,
      roomId: 'fold-claims',
      handNumber: seed,
      config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
      buttonSeat: Math.floor(draw() * players),
      seats: Array.from({ length: players }, (_, seat) => ({
        seat,
        playerId: `p${seat}`,
        stack: 300 + Math.floor(draw() * 2000),
      })),
      random: createDeterministicRandomForTests(seed),
    }).state;
    const street = (['flop', 'turn', 'river'] as const)[Math.floor(draw() * 3)];
    const size = SIZES[seed % SIZES.length];
    if (size === undefined) continue;
    while (state.toAct !== null && (state.street === 'preflop' || state.street !== street)) {
      if (state.street === 'complete') break;
      const legal = legalActions(state, state.toAct);
      const passive = legal.find((entry) => entry.type === 'check' || entry.type === 'call');
      if (passive === undefined) break;
      state = applyAction(
        state,
        state.toAct,
        passive.type === 'check' ? { type: 'check' } : { type: 'call' },
      ).state;
    }
    const bettor = state.toAct;
    if (bettor === null || state.street !== street) continue;
    const open = legalActions(state, bettor).find((entry) => entry.type === 'bet');
    if (open === undefined) continue;
    const pot = redactFor(state, { viewerSeat: bettor }).potTotal;
    const to = Math.min(Math.max(size.target(pot, open.minTo ?? 0), open.minTo ?? 0), open.maxTo ?? 0);
    const realised = SIZES.find((one) => to / pot >= one.low && to / pot <= one.high);
    if (realised === undefined || count(realised.name) >= PER_SIZE) continue;
    state = applyAction(state, bettor, { type: 'bet', to }).state;
    const seat = state.toAct;
    if (seat === null) continue;
    const holeCards = seatAt(state, seat).holeCards;
    if (holeCards === null) continue;
    const view = redactFor(state, { viewerSeat: seat });
    found.push({ seed, size: realised.name, seat, holeCards, view });
  }
  return found;
})();

type Decide = typeof decide;

/** The mean fold probability the policy puts on the spots of each bet size. */
function foldRates(profile: StrategyProfile, policy: Decide = decide): Map<Size, number> {
  const totals = new Map<Size, number>();
  for (const spot of SPOTS) {
    const decision = policy({
      view: spot.view,
      holeCards: spot.holeCards,
      seat: spot.seat,
      traits: expressTraits(profile, 'realistic'),
      difficulty: DIFFICULTY_SETTINGS.realistic,
      observations: createOpponentModel(spot.seat),
      random: createDeterministicRandomForTests(spot.seed),
    });
    const fold = decision.distribution
      .filter((entry) => entry.action.type === 'fold')
      .reduce((sum, entry) => sum + entry.probability, 0);
    totals.set(spot.size, (totals.get(spot.size) ?? 0) + fold);
  }
  return new Map(SIZES.map(({ name }) => [name, (totals.get(name) ?? 0) / PER_SIZE]));
}

function proseOf(profile: StrategyProfile): string[] {
  return [
    profile.naming.archetypeTagline,
    ...profile.learnFrom,
    ...profile.styleNotes,
    ...profile.counterStrategy,
  ].flatMap((text) => text.split(/(?<=[.!?])\s+/u));
}

function claimProblems(
  profiles: readonly StrategyProfile[],
  policy: Decide = decide,
): { problems: string[]; sentences: number } {
  const problems: string[] = [];
  let sentences = 0;
  for (const profile of profiles) {
    const claims = proseOf(profile).filter(
      (sentence) => NEVER_FOLDS.test(sentence) && !NEGATED.test(sentence),
    );
    sentences += proseOf(profile).length;
    if (claims.length === 0) continue;
    for (const [size, rate] of foldRates(profile, policy)) {
      // A mean of 25 floats lands either side of 0.01 for a policy folding exactly 1%; 1% is a fold.
      if (rate >= ALMOST_NEVER - 1e-12) {
        problems.push(
          `${profile.naming.id} folds ${(rate * 100).toFixed(2)}% facing a ${size}, yet says: "${claims[0]}"`,
        );
      }
    }
  }
  return { problems, sentences };
}

/** The policy with its fold probability set to `rate` wherever `when` holds, and the rest scaled to fit. */
function foldingAt(rate: number, when: (view: PlayerView) => boolean): Decide {
  return (input) => {
    const decision = decide(input);
    const target = when(input.view) ? rate : 0;
    const rest = decision.distribution.filter((entry) => entry.action.type !== 'fold');
    const restTotal = rest.reduce((sum, entry) => sum + entry.probability, 0);
    const distribution = [
      ...rest.map((entry) => ({ ...entry, probability: (entry.probability / restTotal) * (1 - target) })),
      ...(target > 0
        ? [{ action: { type: 'fold' as const }, weight: 0, probability: target, rationale: 'control' }]
        : []),
    ];
    return { ...decision, distribution };
  };
}

test(`P19: a Legend said never to fold, or to leave no fold equity, folds under ${ALMOST_NEVER * 100}% at each postflop bet size it faces (property-tested, ${PER_SIZE} dealt spots per size (${SIZES.map(({ name }) => name).join(', ')}) from seed 61001, realistic difficulty, every claiming profile)`, () => {
  for (const { name } of SIZES) {
    const spots = SPOTS.filter((spot) => spot.size === name);
    assert.equal(spots.length, PER_SIZE, `dealt spots facing a ${name}`);
    for (const spot of spots) assert.ok(spot.view.amountToCall > 0, `seed ${spot.seed} faces no bet`);
  }
  const { problems, sentences } = claimProblems(PROFILES);
  assert.deepEqual(problems, []);
  assert.ok(sentences >= 12 * 6, `profile sentences read: ${sentences}, floor 72`);

  const station = PROFILES.find((profile) => profile.naming.id === 'calling-station');
  assert.ok(station);
  const withSaid = (profile: StrategyProfile, sentence: string): StrategyProfile => ({
    ...profile,
    counterStrategy: [...profile.counterStrategy, sentence],
  });
  const claiming = withSaid(station, 'It never folds.');
  const facingBet = (view: PlayerView) => view.amountToCall > 0;
  const potOrMore = (view: PlayerView) => view.amountToCall * 2 >= view.potTotal;
  const controls: [string, StrategyProfile, Decide, boolean][] = [
    [
      'a4dde31fd31d: no fold equity, a bluff is a donation',
      withSaid(station, 'Stop bluffing. With no fold equity, a bluff is a donation.'),
      decide,
      true,
    ],
    [
      'a4dde31fd31d: against this profile you have almost none',
      withSaid(
        station,
        'Why fold equity is worth naming as a separate concept: against this profile you have almost none, and every bluff calculation changes.',
      ),
      decide,
      true,
    ],
    ['the claim negated', withSaid(station, 'It is not true that it never folds.'), decide, false],
    ['folds 1.0% to every bet', claiming, foldingAt(0.01, facingBet), true],
    ['folds 1.2% to every bet', claiming, foldingAt(0.012, facingBet), true],
    ['folds 1.2% only to a pot-sized bet or more', claiming, foldingAt(0.012, potOrMore), true],
    ['control that must pass: folds 0.5% to every bet', claiming, foldingAt(0.005, facingBet), false],
  ];
  for (const [label, profile, policy, flagged] of controls) {
    const found = claimProblems([profile], policy).problems;
    assert.equal(found.length > 0, flagged, `${label}: ${JSON.stringify(found)}`);
  }
});
