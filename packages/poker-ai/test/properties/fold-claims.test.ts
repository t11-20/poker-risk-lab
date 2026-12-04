/**
 * Property P19: a Legend's prose that says it never folds, or that a bluff against it has no fold equity,
 * is held to the fold probability its own policy puts on postflop spots facing a bet. Spots are dealt by
 * the engine and played to a bet by seeded legal actions; the oracle reads only the policy's distribution.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Action,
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

/** "Almost none" read generously: under one fold in a hundred. "Never" would be zero. */
const ALMOST_NEVER = 0.01;
const SPOT_COUNT = 40;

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

interface Spot {
  readonly seed: number;
  readonly seat: number;
  readonly view: PlayerView;
  readonly holeCards: NonNullable<ReturnType<typeof seatAt>['holeCards']>;
}

/** The first `SPOT_COUNT` deals that reach a postflop decision facing a bet. */
const SPOTS: readonly Spot[] = (() => {
  const found: Spot[] = [];
  for (let seed = 61001; found.length < SPOT_COUNT && seed < 64001; seed += 1) {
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
    const steps = Math.floor(draw() * 12);
    for (let step = 0; step < steps && state.toAct !== null; step += 1) {
      const legal = legalActions(state, state.toAct);
      const pick =
        draw() < 0.4
          ? legal.find((entry) => entry.type === 'bet' || entry.type === 'raise')
          : legal.find((entry) => entry.type === 'check' || entry.type === 'call');
      const chosen = pick ?? legal.find((entry) => entry.type !== 'fold');
      if (chosen === undefined) break;
      const action: Action =
        chosen.type === 'bet' || chosen.type === 'raise'
          ? { type: chosen.type, to: chosen.minTo ?? 0 }
          : { type: chosen.type };
      state = applyAction(state, state.toAct, action).state;
    }
    const seat = state.toAct;
    if (seat === null || state.street === 'preflop' || state.street === 'complete') continue;
    if (!legalActions(state, seat).some((entry) => entry.type === 'fold')) continue;
    const holeCards = seatAt(state, seat).holeCards;
    if (holeCards === null) continue;
    found.push({ seed, seat, holeCards, view: redactFor(state, { viewerSeat: seat }) });
  }
  return found;
})();

function foldRate(profile: StrategyProfile): number {
  let total = 0;
  for (const spot of SPOTS) {
    const decision = decide({
      view: spot.view,
      holeCards: spot.holeCards,
      seat: spot.seat,
      traits: expressTraits(profile, 'realistic'),
      difficulty: DIFFICULTY_SETTINGS.realistic,
      observations: createOpponentModel(spot.seat),
      random: createDeterministicRandomForTests(spot.seed),
    });
    total += decision.distribution
      .filter((entry) => entry.action.type === 'fold')
      .reduce((sum, entry) => sum + entry.probability, 0);
  }
  return total / SPOTS.length;
}

function proseOf(profile: StrategyProfile): string[] {
  return [
    profile.naming.archetypeTagline,
    ...profile.learnFrom,
    ...profile.styleNotes,
    ...profile.counterStrategy,
  ].flatMap((text) => text.split(/(?<=[.!?])\s+/u));
}

function claimProblems(profiles: readonly StrategyProfile[]): { problems: string[]; sentences: number } {
  const problems: string[] = [];
  let sentences = 0;
  for (const profile of profiles) {
    const claims = proseOf(profile).filter(
      (sentence) => NEVER_FOLDS.test(sentence) && !NEGATED.test(sentence),
    );
    sentences += proseOf(profile).length;
    if (claims.length === 0) continue;
    const rate = foldRate(profile);
    if (rate >= ALMOST_NEVER) {
      problems.push(
        `${profile.naming.id} folds ${(rate * 100).toFixed(1)}% facing a postflop bet, yet says: "${claims[0]}"`,
      );
    }
  }
  return { problems, sentences };
}

test(`P19: a Legend said never to fold, or to leave no fold equity, folds under ${ALMOST_NEVER * 100}% facing a postflop bet (property-tested, ${SPOT_COUNT} dealt spots from seed 61001, realistic difficulty, every claiming profile)`, () => {
  assert.equal(SPOTS.length, SPOT_COUNT, 'dealt spots facing a postflop bet');
  const { problems, sentences } = claimProblems(PROFILES);
  assert.deepEqual(problems, []);
  assert.ok(sentences >= 12 * 6, `profile sentences read: ${sentences}, floor 72`);

  const station = PROFILES.find((profile) => profile.naming.id === 'calling-station');
  assert.ok(station);
  const withSaid = (profile: StrategyProfile, sentence: string): StrategyProfile => ({
    ...profile,
    counterStrategy: [...profile.counterStrategy, sentence],
  });
  const controls: [string, StrategyProfile, boolean][] = [
    [
      'a4dde31fd31d: no fold equity, a bluff is a donation',
      withSaid(station, 'Stop bluffing. With no fold equity, a bluff is a donation.'),
      true,
    ],
    [
      'a4dde31fd31d: against this profile you have almost none',
      withSaid(
        station,
        'Why fold equity is worth naming as a separate concept: against this profile you have almost none, and every bluff calculation changes.',
      ),
      true,
    ],
    ['the claim negated', withSaid(station, 'It is not true that it never folds.'), false],
  ];
  for (const [label, profile, flagged] of controls) {
    const found = claimProblems([profile]).problems;
    assert.equal(found.length > 0, flagged, `${label}: ${JSON.stringify(found)}`);
  }
});
