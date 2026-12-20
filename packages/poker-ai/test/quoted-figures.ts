/**
 * Every number or comparison the profile copy quotes, bound to the sentence that quotes it. A `code`
 * figure is checked against the source by `quoted-figures.test.ts`. A `measured` figure is recomputed
 * from the app's stored run by `simulation/quoted-figures.test.ts`, because that run takes a minute.
 * `quoted-figures.test.ts` also fails on any sentence with a number that no entry claims.
 */

import assert from 'node:assert/strict';
import { INDICATIVE_MINIMUM_HANDS } from '../src/opponent-model.ts';
import {
  DIFFICULTIES,
  DIFFICULTY_SETTINGS,
  expressTraits,
  PROFILES,
  requireProfile,
} from '../src/profiles.ts';
import type { SeatSimulationStats } from '../src/stats.ts';
import {
  positionalVpipMultiplier,
  preferredPotFraction,
  stackDepthCommitmentMultiplier,
  type TraitKey,
} from '../src/traits.ts';

/** Seat 0's play in the stored run: 4,000 hands heads-up at `realistic`, as `STORED_RUNS` was made. */
export interface MeasuredProfile {
  readonly stats: SeatSimulationStats;
  /** Postflop turns facing a bet. */
  readonly facing: Rates;
  readonly facingPairOrBetter: Rates;
  readonly facingNoPair: Rates;
  /** Turn and river only. */
  readonly facingLater: Rates;
  /** Facing a raise of a bet it made on the same street. */
  readonly facingRaiseOfOwnBet: Rates;
  /** Postflop bets and raises that held no pair or better (`holdingIsAir`). */
  readonly noPairShareOfAggression: number;
  /** Bet rate when checked to postflop. */
  readonly betRateWhenFree: number;
  /** Opening bets as fractions of the pot. */
  readonly openingBetMean: number;
  /** Assessed relative strength above 0.55 and below 0.45, the policy's value and bluff edges. */
  readonly strongOpeningBetMean: number;
  readonly weakOpeningBetMean: number;
  /** Share of opening bets above the median size that it assessed as strong. */
  readonly strongShareOfBiggerBets: number;
  /** Entry rate on the button, which acts last after the flop, and in the big blind. */
  readonly entryActingLast: number;
  readonly entryActingFirst: number;
  readonly allInHandsPer100: number;
}

export interface Rates {
  readonly n: number;
  readonly fold: number;
  readonly call: number;
  readonly raise: number;
}

export interface MeasuredRun {
  readonly byProfile: ReadonlyMap<string, MeasuredProfile>;
  /** The reference's mean opening bet, the size every fold rate above was measured against. */
  readonly referenceOpeningBetMean: number;
}

export interface QuotedFigure {
  /** A profile id, or `shared` for trait captions and setting descriptions. */
  readonly scope: string;
  readonly pattern: RegExp;
  readonly kind: 'code' | 'measured' | 'instruction';
  readonly check: (run: MeasuredRun) => void;
}

/** Rounded to the nearest tenth, or the stated fraction, means within this of the measured value. */
export const ROUNDING_TOLERANCE = 0.05;

export function about(actual: number, claimed: number, what: string, tolerance = ROUNDING_TOLERANCE): void {
  assert.ok(
    Math.abs(actual - claimed) <= tolerance,
    `${what}: the text says about ${claimed}, the run measured ${actual.toFixed(3)} (tolerance ${tolerance})`,
  );
}

function measuredOf(run: MeasuredRun, id: string): MeasuredProfile {
  const found = run.byProfile.get(id);
  if (found === undefined) throw new Error(`the run has no profile "${id}"`);
  return found;
}

/** How many of the other profiles score strictly above and strictly below this one. */
function standing(
  run: MeasuredRun,
  id: string,
  read: (profile: MeasuredProfile) => number,
): { readonly above: number; readonly below: number; readonly value: number } {
  const value = read(measuredOf(run, id));
  let above = 0;
  let below = 0;
  for (const [other, profile] of run.byProfile) {
    if (other === id) continue;
    if (read(profile) > value) above += 1;
    if (read(profile) < value) below += 1;
  }
  return { above, below, value };
}

/** "More than most styles here": above at least half of the other eleven. */
function moreThanMost(run: MeasuredRun, id: string, read: (p: MeasuredProfile) => number, what: string) {
  const { below, value } = standing(run, id, read);
  const others = run.byProfile.size - 1;
  assert.ok(below >= others / 2, `${what}: ${id} at ${value.toFixed(3)} is above only ${below} of ${others}`);
}

function lessThanMost(run: MeasuredRun, id: string, read: (p: MeasuredProfile) => number, what: string) {
  const { above, value } = standing(run, id, read);
  const others = run.byProfile.size - 1;
  assert.ok(above >= others / 2, `${what}: ${id} at ${value.toFixed(3)} is below only ${above} of ${others}`);
}

/** "More than any style here": strictly above every other, because a tie is not a lead. */
function mostOfAll(run: MeasuredRun, id: string, read: (p: MeasuredProfile) => number, what: string) {
  const { below, value } = standing(run, id, read);
  const others = run.byProfile.size - 1;
  assert.equal(below, others, `${what}: ${id} at ${value.toFixed(3)} is not the highest`);
}

function fewestOfAll(run: MeasuredRun, id: string, read: (p: MeasuredProfile) => number, what: string) {
  const { above, value } = standing(run, id, read);
  const others = run.byProfile.size - 1;
  assert.equal(above, others, `${what}: ${id} at ${value.toFixed(3)} is not the fewest`);
}

function traitStanding(id: string, key: TraitKey): { readonly above: number; readonly below: number } {
  const value = requireProfile(id).traits[key];
  const others = PROFILES.filter((profile) => profile.naming.id !== id);
  return {
    above: others.filter((profile) => profile.traits[key] > value).length,
    below: others.filter((profile) => profile.traits[key] < value).length,
  };
}

/** "A pot-sized bet": the reference's opening bets, which every quoted fold rate faced. */
function potSized(run: MeasuredRun): void {
  about(run.referenceOpeningBetMean, 1, 'the reference bet that "pot-sized" describes', 0.15);
}

const strong = (profile: MeasuredProfile) => profile.strongShareOfBiggerBets;
const positionalRatio = (profile: MeasuredProfile) => profile.entryActingLast / profile.entryActingFirst;

/** Strong-hand over weak-hand mean bet. Every profile is above 1, so "bigger" needs a material gap. */
const sizeGap = (profile: MeasuredProfile) => profile.strongOpeningBetMean / profile.weakOpeningBetMean;
const MATERIAL_SIZE_GAP = 1.2;
const ONE_SIZE_GAP = 1.15;

/** Its bets above the median size were mostly strong hands, however small the gap in size. */
function biggerUsuallyStronger(run: MeasuredRun, id: string): void {
  const profile = measuredOf(run, id);
  assert.ok(strong(profile) > 0.5, `${id}: only ${strong(profile)} of its bigger bets were strong`);
}

function biggerMeansStronger(run: MeasuredRun, id: string): void {
  biggerUsuallyStronger(run, id);
  const profile = measuredOf(run, id);
  assert.ok(sizeGap(profile) >= MATERIAL_SIZE_GAP, `${id}: strong hands bet ${sizeGap(profile)} times more`);
}

function oneSize(run: MeasuredRun, id: string): void {
  const gap = sizeGap(measuredOf(run, id));
  assert.ok(gap <= ONE_SIZE_GAP, `${id}: strong hands bet ${gap.toFixed(3)} times what weak ones do`);
}

const noRun = (_run: MeasuredRun): void => undefined;

export const QUOTED_FIGURES: readonly QuotedFigure[] = [
  {
    scope: 'shared',
    pattern: /from a quarter pot to 1\.5 pots/,
    kind: 'code',
    check: () => {
      const traits = requireProfile('calling-station').traits;
      assert.equal(preferredPotFraction({ ...traits, betSizingPreference: 0 }), 0.25);
      assert.equal(preferredPotFraction({ ...traits, betSizingPreference: 1 }), 1.5);
    },
  },
  {
    scope: 'shared',
    pattern: /about 1 random move in 10\./,
    kind: 'code',
    check: () => assert.equal(DIFFICULTY_SETTINGS.realistic.noise, 1 / 10),
  },
  {
    scope: 'shared',
    pattern: /After 40 of your hands, it adapts to you as its traits allow\./,
    kind: 'code',
    check: () => {
      assert.equal(INDICATIVE_MINIMUM_HANDS, 40);
      assert.ok(DIFFICULTY_SETTINGS.realistic.adaptationEnabled);
    },
  },
  {
    scope: 'shared',
    pattern: /about 1 random move in 20 /,
    kind: 'code',
    check: () => assert.equal(DIFFICULTY_SETTINGS.expert.noise, 1 / 20),
  },
  {
    scope: 'vocal-aggressor',
    pattern:
      /Seldom folds a pair or better: in the lab’s test run, about 1 time in 10 facing a pot-sized bet\./,
    kind: 'measured',
    check: (run) => {
      about(measuredOf(run, 'vocal-aggressor').facingPairOrBetter.fold, 0.1, 'vocal-aggressor pair fold');
      potSized(run);
    },
  },
  {
    scope: 'vocal-aggressor',
    pattern: /it raised a bet more often than it called or folded\./,
    kind: 'measured',
    check: (run) => {
      const { raise, call, fold } = measuredOf(run, 'vocal-aggressor').facing;
      assert.ok(raise > call && raise > fold, `raise ${raise} call ${call} fold ${fold}`);
    },
  },
  {
    scope: 'adaptive-exploiter',
    pattern: /this style bets bigger with stronger hands\./,
    kind: 'measured',
    check: (run) => biggerMeansStronger(run, 'adaptive-exploiter'),
  },
  {
    scope: 'adaptive-exploiter',
    pattern: /a bigger bet usually means a stronger hand\./,
    kind: 'measured',
    check: (run) => biggerMeansStronger(run, 'adaptive-exploiter'),
  },
  {
    scope: 'adaptive-exploiter',
    pattern: /hands it rated strong bet about a pot; weak ones about three quarters\./,
    kind: 'measured',
    check: (run) => {
      const profile = measuredOf(run, 'adaptive-exploiter');
      about(profile.strongOpeningBetMean, 1, 'adaptive-exploiter strong-hand bet size');
      about(profile.weakOpeningBetMean, 0.75, 'adaptive-exploiter weak-hand bet size');
    },
  },
  {
    scope: 'patient-technician',
    pattern: /It plays over twice as many hands acting last as acting first\./,
    kind: 'measured',
    check: (run) => {
      for (const difficulty of DIFFICULTIES) {
        const traits = expressTraits(requireProfile('patient-technician'), difficulty);
        const ratio = positionalVpipMultiplier(traits, 1) / positionalVpipMultiplier(traits, 0);
        assert.ok(ratio > 2, `the entry multiplier ratio at ${difficulty} is ${ratio}`);
      }
      const ratio = positionalRatio(measuredOf(run, 'patient-technician'));
      assert.ok(ratio > 2, `patient-technician entered ${ratio.toFixed(2)} times as often acting last`);
    },
  },
  {
    scope: 'patient-technician',
    pattern: /Folds to bets more readily than most styles\./,
    kind: 'measured',
    check: (run) => {
      moreThanMost(run, 'patient-technician', (p) => p.facing.fold, 'postflop fold rate');
      assert.ok(traitStanding('patient-technician', 'foldToPressure').below >= 6, 'trait rank');
    },
  },
  {
    scope: 'patient-technician',
    pattern: /it folded to about 1 in 3 pot-sized bets there\.$/,
    kind: 'measured',
    check: (run) => {
      about(measuredOf(run, 'patient-technician').facingLater.fold, 1 / 3, 'patient-technician later fold');
      potSized(run);
    },
  },
  {
    scope: 'reading-pressure-specialist',
    pattern: /Do not bluff this way\./,
    kind: 'measured',
    check: (run) => {
      const raised = measuredOf(run, 'reading-pressure-specialist').facingRaiseOfOwnBet;
      assert.ok(raised.n >= 200, `only ${raised.n} raises of its own bets`);
      assert.ok(raised.fold < 0.25, `it folded ${raised.fold} when raised, so a bluff-raise could work`);
    },
  },
  {
    scope: 'mixed-game-generalist',
    pattern: /Watch it play the same cards at 12 and at 40 big blinds\./,
    kind: 'code',
    check: () => {
      const traits = requireProfile('mixed-game-generalist').traits;
      assert.equal(stackDepthCommitmentMultiplier(traits, 40), 1);
      assert.ok(stackDepthCommitmentMultiplier(traits, 12) > 1.5);
    },
  },
  {
    scope: 'mixed-game-generalist',
    pattern: /As stacks shrink below 40 big blinds, it commits faster\./,
    kind: 'code',
    check: () => {
      const traits = requireProfile('mixed-game-generalist').traits;
      assert.equal(stackDepthCommitmentMultiplier(traits, 40), 1);
      assert.ok(stackDepthCommitmentMultiplier(traits, 39) > 1);
    },
  },
  {
    scope: 'mixed-game-generalist',
    pattern: /and bets bigger with its stronger hands\./,
    kind: 'measured',
    check: (run) => biggerMeansStronger(run, 'mixed-game-generalist'),
  },
  {
    scope: 'mixed-game-generalist',
    pattern: /a bigger bet from it usually means a stronger hand\./,
    kind: 'measured',
    check: (run) => biggerMeansStronger(run, 'mixed-game-generalist'),
  },
  {
    scope: 'volume-grinder',
    pattern: /Compare its results over 200 hands and over 5,000\./,
    kind: 'instruction',
    check: noRun,
  },
  {
    scope: 'volume-grinder',
    pattern: /it re-raises about 9 times in 10 in the lab’s test run\./,
    kind: 'measured',
    check: (run) => {
      about(measuredOf(run, 'volume-grinder').stats.threeBetShareOfEntries, 0.9, 'grinder re-raise share');
    },
  },
  {
    scope: 'volume-grinder',
    pattern: /Styles that play more hands can still re-raise more often overall\./,
    kind: 'measured',
    check: (run) => {
      const grinder = measuredOf(run, 'volume-grinder').stats;
      const looser = [...run.byProfile.values()].filter(
        (profile) =>
          profile.stats.vpip > grinder.vpip && profile.stats.threeBetFrequency > grinder.threeBetFrequency,
      );
      assert.ok(looser.length > 0, 'no looser style re-raised more often overall');
    },
  },
  {
    scope: 'volume-grinder',
    pattern: /Gets all-in more often than most styles here\./,
    kind: 'measured',
    check: (run) => moreThanMost(run, 'volume-grinder', (p) => p.allInHandsPer100, 'all-in hands'),
  },
  {
    scope: 'foundational-reader',
    pattern: /seat less than most/,
    kind: 'measured',
    check: (run) => {
      lessThanMost(run, 'foundational-reader', positionalRatio, 'entry acting last over acting first');
      assert.ok(traitStanding('foundational-reader', 'positionSensitivity').above >= 6, 'trait rank');
    },
  },
  {
    scope: 'range-narrator',
    pattern: /Plays many hands, far more when it acts last after the flop\./,
    kind: 'measured',
    check: (run) => {
      const ratio = positionalRatio(measuredOf(run, 'range-narrator'));
      assert.ok(ratio >= 2, `range-narrator entered ${ratio.toFixed(2)} times as often acting last`);
    },
  },
  {
    scope: 'range-narrator',
    pattern: /Its bets and raises after the flop are among the smallest here, about 0\.8 of the pot\./,
    kind: 'measured',
    check: (run) => {
      // The figure the profile page prints, so the note and the table cannot quote two sizes.
      const average = (p: MeasuredProfile) => p.stats.averageBetSizeAsPotFraction;
      about(average(measuredOf(run, 'range-narrator')), 0.8, 'range-narrator bets and raises');
      const { below } = standing(run, 'range-narrator', average);
      assert.ok(below <= 3, `${below} styles bet smaller, so it is not among the smallest`);
    },
  },
  {
    scope: 'range-narrator',
    pattern: /a call still needs to win about 3 times in 10\./,
    kind: 'measured',
    check: (run) => {
      const { openingBetMean, stats } = measuredOf(run, 'range-narrator');
      for (const bet of [openingBetMean, stats.averageBetSizeAsPotFraction]) {
        about(bet / (1 + 2 * bet), 0.3, 'the share a call of its mean bet needs');
      }
    },
  },
  {
    scope: 'range-narrator',
    pattern: /it folded to about 3 in 10 pot-sized bets there, and raised about as often\./,
    kind: 'measured',
    check: (run) => {
      const later = measuredOf(run, 'range-narrator').facingLater;
      about(later.fold, 0.3, 'range-narrator turn and river fold');
      about(later.raise, later.fold, 'range-narrator raises "about as often" as it folds');
      potSized(run);
    },
  },
  {
    scope: 'fundamentals-coach',
    pattern: /Barely adapts to you: 0\.30 on that trait/,
    kind: 'code',
    check: () => assert.equal(requireProfile('fundamentals-coach').traits.exploitativeAdaptation, 0.3),
  },
  {
    scope: 'calling-station',
    pattern: /Calls about 6 bets in 10 after the flop, more than any style here, and rarely raises\./,
    kind: 'measured',
    check: (run) => {
      const facing = measuredOf(run, 'calling-station').facing;
      about(facing.call, 0.6, 'calling-station postflop call rate');
      mostOfAll(run, 'calling-station', (p) => p.facing.call, 'postflop call rate');
      assert.ok(facing.raise < 0.1, `it raised ${facing.raise} of bets, which is not rarely`);
    },
  },
  {
    scope: 'calling-station',
    pattern: /Its rare bets are not always strong: about 1 in 3 had no pair in the lab’s test run\./,
    kind: 'measured',
    check: (run) => {
      about(measuredOf(run, 'calling-station').noPairShareOfAggression, 1 / 3, 'no-pair share of its bets');
      lessThanMost(run, 'calling-station', (p) => p.betRateWhenFree, 'bet rate when checked to');
      assert.equal(standing(run, 'calling-station', (p) => p.betRateWhenFree).below, 0, 'not the rarest');
    },
  },
  {
    scope: 'calling-station',
    pattern: /In the lab’s test run it folded to about 3 in 10 pot-sized bets after the flop\./,
    kind: 'measured',
    check: (run) => {
      about(measuredOf(run, 'calling-station').facing.fold, 0.3, 'calling-station postflop fold');
      potSized(run);
    },
  },
  {
    scope: 'vocal-aggressor',
    pattern:
      /Bets modest sizes that barely change, but a slightly bigger bet usually means a stronger hand\./,
    kind: 'measured',
    check: (run) => {
      oneSize(run, 'vocal-aggressor');
      biggerUsuallyStronger(run, 'vocal-aggressor');
      assert.ok(measuredOf(run, 'vocal-aggressor').openingBetMean < 0.8, 'its bets are not modest');
    },
  },
  {
    scope: 'old-school-pressure',
    pattern: /Bets big, and nearly always the same share of the pot\./,
    kind: 'measured',
    check: (run) => {
      mostOfAll(run, 'old-school-pressure', (p) => p.openingBetMean, 'opening bet size');
      oneSize(run, 'old-school-pressure');
    },
  },
  {
    scope: 'old-school-pressure',
    pattern:
      /Its bet size barely changes, so look for small differences: a slightly bigger bet usually means/,
    kind: 'measured',
    check: (run) => {
      oneSize(run, 'old-school-pressure');
      biggerUsuallyStronger(run, 'old-school-pressure');
    },
  },
  {
    scope: 'old-school-pressure',
    pattern: /Adjusts to you less than most styles here\./,
    kind: 'code',
    check: () => assert.ok(traitStanding('old-school-pressure', 'exploitativeAdaptation').above >= 6),
  },
  {
    scope: 'old-school-pressure',
    pattern: /It folds less than most, so bet your good hands more and bluff less\./,
    kind: 'measured',
    check: (run) => {
      lessThanMost(run, 'old-school-pressure', (p) => p.facing.fold, 'postflop fold rate');
      assert.ok(traitStanding('old-school-pressure', 'foldToPressure').above >= 6, 'trait rank');
    },
  },
  {
    scope: 'mixed-game-generalist',
    pattern: /Its play changes sharply as stacks get shorter, more than any other style here\./,
    kind: 'code',
    check: () => {
      const { below } = traitStanding('mixed-game-generalist', 'stackDepthAdjustment');
      assert.equal(below, PROFILES.length - 1, 'another style adjusts as much or more');
    },
  },
  {
    scope: 'disciplined-specialist',
    pattern: /Plays the fewest hands of any style here, and raises almost all of them\./,
    kind: 'measured',
    check: (run) => {
      const { stats } = measuredOf(run, 'disciplined-specialist');
      fewestOfAll(run, 'disciplined-specialist', (p) => p.stats.vpip, 'hands played');
      assert.ok(stats.pfr / stats.vpip >= 0.85, `it raised ${stats.pfr / stats.vpip} of the hands it played`);
    },
  },
  {
    scope: 'disciplined-specialist',
    pattern: /Bets mostly with strong hands, so a big bet usually means a big hand\./,
    kind: 'measured',
    check: (run) => biggerMeansStronger(run, 'disciplined-specialist'),
  },
  {
    scope: 'foundational-reader',
    pattern:
      /Uses one bet size for almost everything, though a slightly bigger bet usually means a stronger hand\./,
    kind: 'measured',
    check: (run) => {
      oneSize(run, 'foundational-reader');
      biggerUsuallyStronger(run, 'foundational-reader');
    },
  },
  {
    scope: 'fundamentals-coach',
    pattern: /Bets one size almost always, but a slightly bigger bet usually means a stronger hand\./,
    kind: 'measured',
    check: (run) => {
      oneSize(run, 'fundamentals-coach');
      biggerUsuallyStronger(run, 'fundamentals-coach');
    },
  },
  {
    scope: 'calling-station',
    pattern: /A pot-sized bluff needs it to fold 5 times in 10\./,
    kind: 'code',
    check: () => {
      const pot = 1;
      const bet = 1;
      assert.equal(bet / (pot + bet), 5 / 10);
    },
  },
];

/** A digit, or a fraction word, marks a sentence that quotes a figure. */
export const NUMBER_IN_SENTENCE = /\d|\b(?:half|thirds?|quarters?|twice)\b/i;

/** A comparison with the other styles is a rank, and needs a figure as much as a number does. */
export const RANK_IN_SENTENCE =
  /\bthan (?:most|any|all|the rest|others?)\b|\bfewest\b|\bamong the\b|\bthe (?:most|least|smallest|largest|biggest)\b|\bany other\b/i;

export function quotesAFigure(sentence: string): boolean {
  return NUMBER_IN_SENTENCE.test(sentence) || RANK_IN_SENTENCE.test(sentence);
}

export function sentencesOf(text: string): readonly string[] {
  return text.split(/(?<=[.!?])\s+/u).filter((sentence) => sentence.length > 0);
}
