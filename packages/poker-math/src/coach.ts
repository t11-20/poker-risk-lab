/**
 * The Coach assembles everything shown at a decision point from the pure maths, so a learner sees why.
 * Invariants it enforces:
 * 1. `assumptions` is never empty. `buildCoachReport` throws instead.
 * 2. `uncertainty` always states the method. Exact enumeration reports `confidenceInterval: null`,
 *    because "no sampling error" and "zero error" are different claims.
 * 3. `CoachSuggestion` has no field that can express "correct", so the UI cannot render one.
 * 4. Every size it emits is one the table would accept.
 * 5. Every action it emits is one the engine offers. Absent `legalActions` falls back to
 *    `deriveLegalActions`, never to "everything is permitted".
 * 5a. No candidate costs more than `heroStack`. `assertAffordable` throws a `CoachError` on a violation.
 * 6. A free check never ranks below a fold. `evOfCheck` is `equity x pot`, and ties go against folding.
 * Every probability that leaves this file is a fraction in 0..1. Percentage points appear only in fields
 * named for them (`errorPoints`, `confidenceHalfWidthPoints`).
 * It does not solve the spot. It evaluates the available actions against one stated range assumption.
 * Before the flop the live Coach may name an action from the starting guide instead (`starting-guide.ts`).
 */

import type {
  ActionCandidate,
  CoachReport,
  CoachSuggestion,
  EquitySummary,
  OutsBreakdown,
  PotOddsSummary,
  StackContext,
  UncertaintyNote,
} from '@prl/contracts';
import { buildPotLayers, type Card, type PotContributor, type SeatIndex } from '@prl/poker-engine';
import { continuingRange, rankAgainstBoard } from './calling-range.ts';
import { restsOnAssumedFoldEquity } from './consistency.ts';
import { type EquityResult, type EquitySpec, equity, exactEquity } from './equity.ts';
import {
  breakEvenFoldRate,
  evOfBet,
  evOfCall,
  evOfCheck,
  evOfFold,
  evOfRaise,
  foldRateReaching,
} from './ev.ts';
import { capitalised, chips, chipsToOne, frac, percent, signedChips } from './format.ts';
import {
  maximumOutsForRuleOf24,
  potOdds,
  priceLaidByBet,
  probabilityOfHitting,
  ruleOf24Accuracy,
} from './odds.ts';
import { computeOuts, type OutsResult, standingPhraseOf } from './outs.ts';
import { type PlainCase, plainAction, plainLineFor } from './plain-line.ts';
import { exactRange, type ParsedRange } from './ranges.ts';
import { sprBandFor, sprPlaces } from './spr-band.ts';
import { effectiveStack, type SizingOption, sizingOptionAt, stackToPotRatio } from './stacks.ts';
import {
  GUIDE_PRICE_NOTE,
  guideAssumptions,
  guidePlaysPercent,
  guideSuggestion,
  type StartingGuide,
  startingGuideFor,
  startingHandPercent,
} from './starting-guide.ts';
import {
  type OfferedSize,
  offeredSizes,
  presetTo,
  type SizingContext,
  TABLE_SIZING_PRESETS,
} from './table-sizing.ts';

export class CoachError extends Error {
  override readonly name = 'CoachError';
}

export type Street = 'preflop' | 'flop' | 'turn' | 'river';

/** The five things a seat can do. Identical to `ActionCandidate['action']` by design. */
export type CoachAction = ActionCandidate['action'];

/** One opponent still in the hand, on the same reading as hero's `heroStack` and commitment. */
export interface OpponentStack {
  /** Chips BEHIND, not counting `committedThisStreet`. 0 when all in. */
  readonly behind: number;
  /** Chips ALREADY put out on this street, which may be less than the bet level. */
  readonly committedThisStreet: number;
  /**
   * Chips of the pot, before hero acts, this seat can win at showdown. The whole pot for a seat with
   * chips behind. Less for a seat all in for less than others put in. Seat-state callers use
   * `opponentStackAt`. Absent, it is the pot less every other seat's chips this street above this one's,
   * which is exact for an all-in made this street with no folded seat above it.
   */
  readonly winnable?: number;
}

/** The part of a spot that fixes which action kinds are legal. `CoachInput` satisfies it structurally. */
export interface DescribedSpot {
  /** What hero must add to continue. 0 when hero can check. */
  readonly toCall: number;
  /** Chips hero has ALREADY put out on this street. */
  readonly heroCommittedThisStreet: number;
  /** Chips hero has BEHIND, not counting anything already committed. */
  readonly heroStack: number;
  /** One entry per opponent still in the hand. */
  readonly opponentStacks: readonly OpponentStack[];
}

/** A described spot plus what fixes a legal size, kept apart so `deriveLegalActions` reads only its four. */
export interface SizedSpot extends DescribedSpot {
  readonly bigBlind: number;
  /** The engine's own `minTo` when there is a `HandState` to read it from. See `CoachInput`. */
  readonly minimumRaiseTo?: number;
}

/**
 * The actions the betting rules allow in a described spot. The engine's `legalActions` is the authority
 * wherever a `HandState` exists. This serves the calculator, Scenario Lab, hand review and profile
 * comparison, which have none.
 * - `fold` always. `check` when `toCall === 0`, else `call`.
 * - `bet`/`raise` only when some opponent has chips behind, or fold equity would be charged against an
 *   opponent who cannot fold.
 * - `bet` when the bet level is 0, else `raise`. A big blind in a limped pot cannot bet.
 * - Only when `maxTo > betLevel`, so a short stack may still shove below the minimum.
 * `mayRaise` (a short all-in does not reopen the action) cannot be derived, so this can be too generous
 * in that one case. It is never stricter than the engine.
 */
export function deriveLegalActions(spot: DescribedSpot): readonly CoachAction[] {
  const actions: CoachAction[] = ['fold'];
  actions.push(spot.toCall === 0 ? 'check' : 'call');

  const someOpponentCanAnswer = spot.opponentStacks.some((opponent) => opponent.behind > 0);
  if (someOpponentCanAnswer && maximumTo(spot) > betLevelOf(spot)) {
    actions.push(betLevelOf(spot) === 0 ? 'bet' : 'raise');
  }
  return actions;
}

/** A described spot plus the pot, kept apart from `DescribedSpot` for the same reason as `SizedSpot`. */
export interface PricedSpot extends DescribedSpot {
  /** Chips in the middle, excluding hero's pending call. */
  readonly pot: number;
}

/**
 * The pot hero can win in a described spot. `contestablePotFor` in `@prl/poker-engine` is the authority
 * wherever seat states exist.
 * It removes `toCall - heroStack`, the part of the bet hero's stack cannot cover. Exact heads-up.
 * Multiway it can leave a second opponent's excess in the pot, but it never subtracts chips within
 * hero's reach.
 */
export function deriveContestablePot(spot: PricedSpot): number {
  const beyondReach = Math.max(0, spot.toCall - spot.heroStack);
  return Math.max(0, spot.pot - beyondReach);
}

/** The street level after calling. Named once because it reads like `maximumTo` at a glance. */
function betLevelOf(spot: Pick<DescribedSpot, 'toCall' | 'heroCommittedThisStreet'>): number {
  return spot.heroCommittedThisStreet + spot.toCall;
}

/**
 * For a described spot with no per-seat record of the street: each opponent has put in the bet hero
 * faces. Exact heads-up, where the one opponent made or matched it. Multiway it is an assumption.
 */
export function opponentsAtBetLevel(
  spot: Pick<DescribedSpot, 'toCall' | 'heroCommittedThisStreet'>,
  behind: readonly number[],
): readonly OpponentStack[] {
  const committedThisStreet = betLevelOf(spot);
  return behind.map((chips) => ({ behind: chips, committedThisStreet }));
}

/**
 * One seat of a real table as an `OpponentStack`. An all-in seat's `winnable` is the engine's own
 * layering, folded seats included. A seat with chips behind is left to the default, because mid-street
 * the layers cut it out of chips it can still call for.
 */
export function opponentStackAt(
  seats: readonly (PotContributor & { readonly stack: number; readonly committedThisStreet: number })[],
  seat: SeatIndex,
): OpponentStack {
  const entry = seats.find((candidate) => candidate.seat === seat);
  if (entry === undefined) throw new CoachError(`seat ${seat} is not at the table`);
  const stack = { behind: entry.stack, committedThisStreet: entry.committedThisStreet };
  if (entry.stack > 0) return stack;
  let winnable = 0;
  for (const pot of buildPotLayers(seats).pots) if (pot.eligibleSeats.includes(seat)) winnable += pot.amount;
  return { ...stack, winnable };
}

/**
 * The engine's `maxTo`, which every published size is clamped to. Exported so code that accepts a size
 * from a learner holds it to the same figure. `heroStack` is chips behind, so this is a total.
 */
export function maximumTo(spot: DescribedSpot): number {
  return spot.heroCommittedThisStreet + spot.heroStack;
}

export interface CoachInput {
  readonly heroCards: readonly Card[];
  readonly board: readonly Card[];
  readonly street: Street;
  /**
   * One entry per opponent still in the hand. `rangeName` says what the range is when it has a short
   * name, such as "the strongest 40%", so the assumptions need not list every hand in it. The Lab sets it
   * to the label, which describes the range, so the assumption names "the opponent" instead.
   */
  readonly opponents: readonly {
    readonly label: string;
    readonly range: ParsedRange;
    readonly rangeName?: string;
  }[];
  /** Chips in the middle, excluding hero's pending call. Every chip, contestable or not. */
  readonly pot: number;
  /**
   * The part of `pot` hero could win. It differs from `pot` when hero is all-in for less than the bet,
   * because hero cannot win the uncovered part. Heads-up at 5/10, hero calling 40 into a
   * 310 shove was priced at +82.8 chips. The truth is 30 into 80, 37.5%, -4.2. `invariants.test.ts` in
   * the engine finds 5,650 such spots in 4,000 random hands.
   * Required, because a default of `pot` is the defect. Seat-state callers use `contestablePotFor`, and
   * described spots use `deriveContestablePot`. `validate` refuses a value above `pot`, and any
   * subtraction while `toCall < heroStack`.
   */
  readonly contestablePot: number;
  /** What hero must add to continue. 0 when hero can check. */
  readonly toCall: number;
  /**
   * Chips hero has ALREADY put out on this street (a blind, a raised bet, a limp). Required, because the
   * engine's `to` is a total, `heroCommittedThisStreet + toCall + raiseBy`. 0 in the usual postflop case.
   */
  readonly heroCommittedThisStreet: number;
  /**
   * Chips hero has BEHIND, not counting `heroCommittedThisStreet` or earlier streets. Hero's street total
   * is `heroCommittedThisStreet + heroStack`, and no candidate may cost more than `heroStack`.
   */
  readonly heroStack: number;
  /** Each opponent still in the hand, on the same reading. */
  readonly opponentStacks: readonly OpponentStack[];
  readonly bigBlind: number;
  /**
   * The engine's `minTo` for a bet or raise here. Absent for callers with no hand state, and the Coach
   * then derives a floor never below the engine's (`minimumAggressiveTo`). Present, it is the authority.
   */
  readonly minimumRaiseTo?: number;
  /**
   * The action kinds the engine offers here, `legalActions(state, seat).map(entry => entry.type)`.
   * Nothing outside it is published. The engine also withholds a raise after a short all-in
   * (`mayRaise`) and offers nothing once betting closes, which a described spot cannot show.
   * Absent means there is no engine to ask, and `deriveLegalActions` answers. It never means everything
   * is permitted (ADR 0003).
   * Optional so a direct caller still gets the conservative derivation. An empty array is rejected.
   */
  readonly legalActions?: readonly CoachAction[];
  /**
   * How often a bet or raise is assumed to win uncontested. An input, so it is reported as an assumption.
   * Stated, it is the one rate for every size. Absent, a bet or raise after the flop against one opponent
   * with chips behind is priced against the hands that continue against its size (`continuingFor`).
   */
  readonly assumedFoldEquity?: number;
  /**
   * The stated range is already what continues against a bet of any size, as when a scenario says the
   * opponent does not fold. No row is then priced against part of it, and every row assumes no folds.
   */
  readonly wholeRangeContinues?: boolean;
  /**
   * Read a paid preflop decision from the starting guide, wherever `startingGuideFor` says it applies.
   * Only the live Coach asks: a Lab scenario teaches the units table, so its reading stays that table's.
   */
  readonly preflopGuide?: boolean;
  /** Caps Monte Carlo work when the exact path does not fit. */
  readonly samples?: number;
  readonly seed?: number;
}

const DEFAULT_ASSUMED_FOLD_EQUITY = 0.35;

function validate(input: CoachInput): void {
  if (input.heroCards.length !== 2) {
    throw new CoachError(`hero must hold exactly 2 cards, received ${input.heroCards.length}`);
  }
  const expectedBoard = { preflop: 0, flop: 3, turn: 4, river: 5 }[input.street];
  if (input.board.length !== expectedBoard) {
    throw new CoachError(
      `street "${input.street}" needs ${expectedBoard} board cards, received ${input.board.length}`,
    );
  }
  if (input.opponents.length < 1 || input.opponents.length > 5) {
    throw new CoachError(`the Coach handles 1 to 5 opponents, received ${input.opponents.length}`);
  }
  for (const value of [
    input.pot,
    input.contestablePot,
    input.toCall,
    input.heroStack,
    input.bigBlind,
    input.heroCommittedThisStreet,
    ...input.opponentStacks.flatMap((opponent) => [opponent.behind, opponent.committedThisStreet]),
  ]) {
    if (!Number.isInteger(value) || value < 0) {
      throw new CoachError(
        'pot, contestablePot, toCall, heroStack, bigBlind, heroCommittedThisStreet and every ' +
          "opponent's chips must be non-negative integers",
      );
    }
  }
  if (input.bigBlind === 0) throw new CoachError('bigBlind must be positive');
  // A seat with nothing behind is all in and is never asked to act, so a call it cannot make has no price.
  if (input.heroStack === 0 && input.toCall > 0) {
    throw new CoachError(
      `heroStack is 0 while toCall is ${input.toCall}: a hero with no chips behind is all in and has no ` +
        'decision to analyse',
    );
  }
  // Checked both ways, because a wrong caller publishes a wrong price rather than an error.
  if (input.contestablePot > input.pot) {
    throw new CoachError(
      `contestablePot ${input.contestablePot} is above the ${input.pot} in the middle — it is the ` +
        'part of the pot hero can win, never a pot of its own',
    );
  }
  // Hero is shut out of chips only by failing to cover the bet. A subtraction here means a caller
  // priced this spot with another spot's side pot.
  if (input.toCall < input.heroStack && input.contestablePot !== input.pot) {
    throw new CoachError(
      `contestablePot ${input.contestablePot} is below the ${input.pot} in the middle while hero can ` +
        `cover the ${input.toCall} owed out of ${input.heroStack} behind. A hero who is not all-in ` +
        'for less leaves nothing above their reach, so there is no side pot to subtract.',
    );
  }
  // A minimum at or below the bet level is most likely an increment passed where a total was wanted.
  const betLevel = betLevelOf(input);
  const minimum = input.minimumRaiseTo;
  if (minimum !== undefined) {
    if (!Number.isInteger(minimum) || minimum <= betLevel) {
      throw new CoachError(
        `minimumRaiseTo must be a whole number of chips above the current bet level of ${betLevel}, ` +
          `received ${minimum} — it is a total commitment for the street, not an increment`,
      );
    }
  }
  const legal = input.legalActions;
  if (legal !== undefined) {
    if (legal.length === 0) {
      throw new CoachError(
        'the engine offers no legal action at this decision point, so there is nothing to analyse — ' +
          "betting is closed for the hand, or it is not hero's turn. Do not ask for a report here; a " +
          'report whose every candidate is illegal is worse than no report.',
      );
    }
    // A list that disagrees with `toCall` is stale, and filtering against it would drop hero's real
    // option. Both directions are errors.
    if (input.toCall === 0 && legal.includes('call')) {
      throw new CoachError(
        'legalActions offers "call" with nothing to call — the action list and the spot describe ' +
          'different decision points',
      );
    }
    if (input.toCall > 0 && legal.includes('check')) {
      throw new CoachError(
        `legalActions offers "check" while ${input.toCall} is owed — the action list and the spot ` +
          'describe different decision points',
      );
    }
  }
  validateWinnable(input);
  const all = [...input.heroCards, ...input.board];
  if (new Set(all).size !== all.length) throw new CoachError('hero cards and board contain a duplicate');
  const foldEquity = input.assumedFoldEquity;
  if (foldEquity !== undefined && (foldEquity < 0 || foldEquity > 1)) {
    throw new CoachError(`assumedFoldEquity must be between 0 and 1, received ${foldEquity}`);
  }
  if (input.wholeRangeContinues === true && foldEquity !== undefined && foldEquity > 0) {
    throw new CoachError(
      `wholeRangeContinues says nobody folds, but assumedFoldEquity is ${foldEquity}: a spot states one or the other`,
    );
  }
}

function validateWinnable(input: CoachInput): void {
  for (const opponent of input.opponentStacks) {
    const winnable = opponent.winnable;
    if (winnable === undefined) continue;
    if (!Number.isInteger(winnable) || winnable < 0 || winnable > input.pot) {
      throw new CoachError(
        `an opponent's winnable must be whole chips no more than the pot, received ${winnable} with ` +
          `${input.pot} in the middle — a figure above the ${input.pot} counts chips that are not there`,
      );
    }
    if (opponent.behind > 0 && winnable !== input.pot) {
      throw new CoachError(
        `an opponent with ${opponent.behind} behind can match any bet, so it can win all ${input.pot} in ` +
          `the middle, not ${winnable}`,
      );
    }
  }
  // An all-in seat wins only some pots, so each stack must name the range that plays for them.
  if (
    input.opponentStacks.some((opponent) => opponent.behind === 0) &&
    input.opponentStacks.length !== input.opponents.length
  ) {
    throw new CoachError(
      `${input.opponentStacks.length} opponent stacks but ${input.opponents.length} ranges: with an ` +
        'opponent all in, the Coach needs one range per opponent to price the pots each can win',
    );
  }
}

/** Why the rule of 2 and 4 does not apply, or `null` when it does. Each kind gets its own sentence. */
export type RuleOfThumbRefusal =
  | { readonly kind: 'no-cards-to-come' }
  | { readonly kind: 'already-ahead'; readonly equityNow: number }
  | { readonly kind: 'no-clean-outs'; readonly dirty: number }
  | { readonly kind: 'not-a-probability'; readonly cleanOuts: number; readonly ceiling: number };

export function ruleOfThumbRefusalFor(
  outs: OutsResult | null,
  cardsToCome: 1 | 2 | null,
): RuleOfThumbRefusal | null {
  if (outs === null || cardsToCome === null) return { kind: 'no-cards-to-come' };
  // Read from `outs.refusal`, so the shortcut and the outs count never disagree on "ahead".
  if (outs.refusal !== null) {
    return { kind: 'already-ahead', equityNow: outs.refusal.equityNow };
  }
  if (outs.cleanCount === 0) return { kind: 'no-clean-outs', dirty: outs.dirtyCount };
  const ceiling = maximumOutsForRuleOf24(cardsToCome);
  if (outs.cleanCount > ceiling) {
    return { kind: 'not-a-probability', cleanOuts: outs.cleanCount, ceiling };
  }
  return null;
}

/**
 * The rule-of-2-and-4 figure, published as a fraction in 0..1. `ruleOf24` returns points in
 * `estimatePercent`, this converts once, and `assertProbabilityFraction` refuses anything else, so 36
 * can never render as "3,600.0%".
 * It counts clean outs only, as the shortcut's own explanation says.
 * It is compared with `probabilityOfHitting`, not equity, so `errorPoints` is the shortcut's error alone.
 * `unseen` is `outs.cardsConsidered`, the set the outs were counted from. Deriving 47 from the street
 * against a known hand (45 cards) reversed the error's sign. 9s8s on 7s6d2c against AhAd showed the
 * shortcut's 32% overstating by 0.55, when it understates `1 - (37/45)(36/44)` = 32.727% by 0.73.
 * `cardsConsidered` is at least 45 on the flop and 44 on the turn. A single-combo range removes two
 * cards and skips none, and a wider one removes none and skips at most two. So the guards in
 * `probabilityOfHitting` on `unseen` cannot fire from here.
 */
function buildRuleOfThumb(outs: OutsResult, cardsToCome: 1 | 2): NonNullable<EquitySummary['ruleOfThumb']> {
  // The set the outs were counted from, not 47 derived from the street.
  const unseen = outs.cardsConsidered;
  const exact = probabilityOfHitting(outs.cleanCount, unseen, cardsToCome);
  const accuracy = ruleOf24Accuracy(outs.cleanCount, cardsToCome, exact.probability);

  // The single conversion from percentage points to the fraction the contract carries.
  const estimateAsFraction = accuracy.estimate.estimatePercent / 100;
  assertProbabilityFraction(estimateAsFraction, 'the rule-of-2-and-4 estimate');

  const clean = outs.cleanCount;
  const counted = clean === 1 ? '1 clean out' : `${clean} clean outs`;
  const misses = unseen - clean;
  // The complement form, so the working shown is the one that does not double count two hits.
  const working =
    cardsToCome === 1
      ? `${clean}/${unseen}`
      : misses < 2
        ? null
        : `1 - (${misses}/${unseen}) x (${misses - 1}/${unseen - 1})`;
  const chance = `The exact chance of ${clean === 1 ? 'it' : 'one of them'} arriving is ${working === null ? '' : `${working} = `}${tilePercent(exact.probability)}.`;
  const skipped =
    outs.dirtyCount === 0
      ? ''
      : `, not the ${outs.dirtyCount === 1 ? 'one dirty out' : `${outs.dirtyCount} dirty outs`}`;
  return {
    estimate: estimateAsFraction,
    errorPoints: accuracy.errorPoints,
    note:
      `That is ${counted} with ${cardsToCome === 2 ? 'two cards' : 'one card'} to come, times ` +
      `${accuracy.estimate.multiplier}. ${chance} ${shortcutVerdict(accuracy.errorPoints)} ` +
      `The shortcut counts clean outs only${skipped}. Hitting an out is not the same as winning, so ` +
      'neither figure is your equity.',
  };
}

/** The shortcut's error in words, by size, so a close call is never settled on it. */
function shortcutVerdict(errorPoints: number): string {
  const direction = errorPoints > 0 ? 'overstates' : 'understates';
  const size = Math.abs(errorPoints);
  if (size === 0) return 'Here the shortcut matches the exact figure, by coincidence.';
  if (size < 0.5) return `The shortcut ${direction} by under half a point, close enough to use at the table.`;
  if (size < 2) return `The shortcut ${direction} a little: fine as a rough read, but not for a close call.`;
  return `The shortcut ${direction} by enough to flip a close call, so use the exact figure.`;
}

/**
 * The rule-of-2-and-4 figure, or `null` where the shortcut means nothing. The only way outside this file
 * to compute it, because multiplying total outs gives figures like 47 x 4 = 188%.
 */
export function ruleOfThumbFor(
  outs: OutsResult | null,
  cardsToCome: 1 | 2 | null,
): EquitySummary['ruleOfThumb'] {
  if (outs === null || cardsToCome === null) return null;
  if (ruleOfThumbRefusalFor(outs, cardsToCome) !== null) return null;
  return buildRuleOfThumb(outs, cardsToCome);
}

/** A probability outside 0..1 is a bug in this file, and it throws instead of reaching a panel. */
function assertProbabilityFraction(value: number, what: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new CoachError(
      `${what} must be a fraction between 0 and 1, computed ${value}. It is published as a fraction ` +
        'because every probability on this contract is, and the UI multiplies by 100 to render it.',
    );
  }
}

function buildEquitySummary(
  result: EquityResult,
  outs: OutsResult | null,
  cardsToCome: 1 | 2 | null,
): EquitySummary {
  const hero = result.players[0];
  if (hero === undefined) throw new CoachError('equity result has no hero');

  // Shown with its actual error, and only where it has one.
  const ruleOfThumb = ruleOfThumbFor(outs, cardsToCome);

  return {
    heroEquity: hero.equity,
    method: result.method,
    trials: result.trials,
    confidenceHalfWidthPoints: result.confidence?.halfWidthPoints ?? null,
    ruleOfThumb,
    perPlayer: result.players.map((player) => ({
      label: player.label,
      equity: player.equity,
      win: player.win,
      tie: player.tie,
    })),
  };
}

function buildOutsBreakdown(outs: OutsResult | null): OutsBreakdown | null {
  if (outs === null) return null;
  return {
    standing: outs.standing,
    clean: outs.cleanCount,
    dirty: outs.dirtyCount,
    total: outs.totalOuts,
    cleanCards: outs.clean.map((outcome) => outcome.label),
    dirtyCards: outs.dirty.map((outcome) => outcome.label),
    explanation: outs.explanation,
  };
}

/**
 * As the side-pots quiz teaches it: chips past hero's cap are a side pot only when a second opponent
 * can still contest them. Otherwise they are the bettor's own, returned uncalled.
 */
function outOfReachOf(input: CoachInput): CoachReport['outOfReach'] {
  if (input.pot <= input.contestablePot) return undefined;
  const cap = input.heroCommittedThisStreet + Math.min(input.toCall, input.heroStack);
  const reaching = input.opponentStacks.filter((seat) => seat.committedThisStreet + seat.behind > cap);
  return reaching.length >= 2 ? 'side-pot' : 'uncalled';
}

/** A price read off the whole middle would overstate what hero can win, so the chips past hero's cap are named. */
function outOfReachNote(
  pot: number,
  contestablePot: number,
  toCall: number,
  outOfReach: CoachReport['outOfReach'],
): string {
  const beyondReach = pot - contestablePot;
  if (beyondReach <= 0) return '';
  const what =
    outOfReach === 'uncalled'
      ? 'That part of the bet goes back to the bettor.'
      : 'That is a side pot you are not in.';
  return (
    ` There are ${chips(pot)} in the middle, but you are all in for less than the bet. Your ` +
    `${chips(toCall)} does not reach ${chips(beyondReach)} of it. ${what} The price is against ` +
    `the ${chips(contestablePot)} you can win.`
  );
}

/**
 * Chooses the whole sentence by direction, so a shortfall never reads "clears it by" anything.
 */
function describePriceGap(heroEquity: number, breakEvenEquity: number): string {
  // The difference of the two figures as printed, as `priceSummary` does, so the two always agree.
  const shown = (fraction: number) => Number((fraction * 100).toFixed(1));
  const points = Math.abs(shown(heroEquity) - shown(breakEvenEquity)).toFixed(1);
  const equity = (heroEquity * 100).toFixed(1);
  if (points === '0.0') return `Your ${equity}% is right at break-even.`;
  return heroEquity > breakEvenEquity
    ? `Your ${equity}% clears it by ${points} points.`
    : `Your ${equity}% is ${points} points short of it.`;
}

/** The price in the Coach's own words. `potOdds` also feeds the lessons, where its longer working stays. */
function priceExplanation(
  pot: number,
  contestablePot: number,
  toCall: number,
  breakEvenEquity: number,
  guided: boolean,
): string {
  const winnable =
    pot > contestablePot ? `${chips(contestablePot)} of the ${chips(pot)}` : `the ${chips(contestablePot)}`;
  const price =
    `Calling costs ${chips(toCall)} to win ${winnable} in the middle, which does not ` +
    `count your own call. You break even at ${chips(toCall)} / (${chips(contestablePot)} + ` +
    `${chips(toCall)}) = ${tilePercent(breakEvenEquity)} equity.`;
  if (guided) return price;
  return `${price} Below that, calling loses over many hands like this one, and above it a call gains.`;
}

/**
 * The call if every opponent who still owes chips calls too, the world the equity already describes.
 * The call row is the other half: every opponent dealt in, none of their chips. Null when nobody owes
 * chips, when an all-in already prices the call pot by pot or a seat behind could only call all in for
 * less, and when one range stands for several seats, as in the Lab.
 */
interface CallIfTheyCall {
  readonly seats: number;
  readonly pot: number;
  readonly breakEvenEquity: number;
  readonly ev: number;
}

function callIfTheyCall(input: CoachInput, heroEquity: number, split: PotSplit): CallIfTheyCall | null {
  const call = Math.min(input.toCall, input.heroStack);
  if (call === 0 || call < input.toCall || split.allIn.length > 0) return null;
  if (input.opponents.length !== input.opponentStacks.length) return null;
  const level = betLevelOf(input);
  const owes = input.opponentStacks.map((opponent) => Math.max(0, level - opponent.committedThisStreet));
  // A seat that can only call all in for less opens a side pot it cannot win, which one equity misprices.
  if (input.opponentStacks.some((opponent, index) => opponent.behind < (owes[index] ?? 0))) return null;
  const owed = owes.filter((amount) => amount > 0);
  if (owed.length === 0) return null;
  const pot = input.contestablePot + call + owed.reduce((sum, owes) => sum + owes, 0);
  return { seats: owed.length, pot, breakEvenEquity: call / pot, ev: heroEquity * pot - call };
}

/** Not "still to act": a big blind with the option is still to act and owes nothing. */
function yetToMatch(behind: CallIfTheyCall): string {
  return behind.seats === 1
    ? 'the player yet to match the bet'
    : `the ${behind.seats} players yet to match the bet`;
}

function theyCallSentence(behind: CallIfTheyCall): string {
  const who = behind.seats === 1 ? '1 player after you has' : `${behind.seats} players after you have`;
  return (
    ` ${who} yet to match the bet. Your equity assumes they stay to the showdown, but this price leaves ` +
    `out their chips. If they call too, you play for ${chips(behind.pot)} and need ` +
    `${percent(behind.breakEvenEquity)}. A raise behind you is not modelled, and it can cost the whole call.`
  );
}

/** One decimal place, as the panel's tiles print a share, so the summary and the tiles agree. */
function tilePercent(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

/**
 * The short form of the price. Its figures are the summary's own fields, and the side-pot and raise
 * caveats are left to the pot tile and the limitations, which already state them.
 */
function priceSummary(
  pot: number,
  contestablePot: number,
  toCall: number,
  heroEquity: number,
  breakEvenEquity: number,
  pricedPotByPot: boolean,
  behind: CallIfTheyCall | null,
  guided: boolean,
): string {
  if (toCall === 0) return 'Nothing to call, so checking is free.';
  // Equity against the whole table does not price a call into pots with different players in them.
  if (pricedPotByPot) {
    return (
      `Calling costs ${chips(toCall)}. An opponent all in for less splits the middle into separate pots, ` +
      'so no single share prices this call. The call row prices each pot.'
    );
  }
  // The share is of the pot after the call, which is why it is said separately from "the pot".
  const winnable =
    pot > contestablePot
      ? `${chips(contestablePot)} of the ${chips(pot)} in the middle`
      : `the ${chips(contestablePot)} in the pot`;
  const price =
    `Calling costs ${chips(toCall)} to win ${winnable}. You break even ` +
    `with an average share of ${tilePercent(breakEvenEquity)} of the pot after your call.`;
  if (guided) return `${price} ${GUIDE_PRICE_NOTE}`;
  // The difference of the two figures as printed, so it always agrees with them.
  const shown = (fraction: number) => Number((fraction * 100).toFixed(1));
  const gap = Math.abs(shown(heroEquity) - shown(breakEvenEquity)).toFixed(1);
  const verdict =
    gap === '0.0'
      ? 'right at break-even'
      : heroEquity > breakEvenEquity
        ? `${gap} points more`
        : `${gap} points short`;
  const yours = ` Yours is ${tilePercent(heroEquity)}, ${verdict}.`;
  if (behind === null) return `${price}${yours}`;
  const who =
    behind.seats === 1 ? '1 player after you still has' : `${behind.seats} players after you still have`;
  return (
    `${price}${yours} ${who} to match the bet. If they call too, you would call ${chips(toCall)} to win ` +
    `${chips(behind.pot - toCall)}, and you need ${tilePercent(behind.breakEvenEquity)}.`
  );
}

/**
 * `PotOddsSummary.pot` is the contestable pot, so the price and the pot it is into are the same pot.
 * `CoachReport.potTotal` carries the whole middle beside it.
 */
function buildPotOddsSummary(
  pot: number,
  contestablePot: number,
  toCall: number,
  heroEquity: number,
  pricedPotByPot: boolean,
  behind: CallIfTheyCall | null,
  outOfReach: CoachReport['outOfReach'],
  guided: boolean,
): PotOddsSummary {
  const odds = potOdds(contestablePot, toCall);
  // Equity against the whole table is not the share of a pot an all-in seat is not in.
  const gap = pricedPotByPot
    ? ` Your ${percent(heroEquity)} is against the whole table. An opponent all in for less splits the ` +
      'middle into pots with different players, so no single share prices this call. The call row ' +
      'prices each pot.'
    : guided
      ? ''
      : ` ${describePriceGap(heroEquity, odds.breakEvenEquity)}`;
  const working = pricedPotByPot
    ? `Calling costs ${chips(toCall)} into the ${chips(contestablePot)} in the middle.`
    : priceExplanation(pot, contestablePot, toCall, odds.breakEvenEquity, guided);
  return {
    pot: contestablePot,
    toCall,
    breakEvenEquity: odds.breakEvenEquity,
    oddsRatio: odds.oddsRatio,
    equitySurplus: heroEquity - odds.breakEvenEquity,
    ...(pricedPotByPot ? { splitAcrossPots: true as const } : {}),
    summary: priceSummary(
      pot,
      contestablePot,
      toCall,
      heroEquity,
      odds.breakEvenEquity,
      pricedPotByPot,
      behind,
      guided,
    ),
    explanation:
      toCall === 0
        ? 'Nothing to call, so there is no price to beat. Checking keeps you in for free.'
        : `${working}${gap}${behind === null ? '' : theyCallSentence(behind)}${outOfReachNote(pot, contestablePot, toCall, outOfReach)}${guided && !pricedPotByPot ? ` ${GUIDE_PRICE_NOTE}` : ''}`,
  };
}

/**
 * `effectiveStack` for a described spot. A bet hero has not matched still changes hands, so each
 * opponent counts its chips in front of it beyond hero's own. The chips-behind sentence is kept
 * wherever it gives the same figure, and always once every opponent is all in.
 */
export function effectiveStackOf(spot: DescribedSpot): {
  readonly effective: number;
  readonly explanation: string;
} {
  const plain = effectiveStack(
    spot.heroStack,
    spot.opponentStacks.map((opponent) => opponent.behind),
  );
  if (spot.opponentStacks.every((opponent) => opponent.behind === 0)) return plain;
  const reaches = spot.opponentStacks.map((opponent) =>
    Math.max(0, opponent.behind + opponent.committedThisStreet - spot.heroCommittedThisStreet),
  );
  const counted = effectiveStack(spot.heroStack, reaches);
  if (counted.effective === plain.effective) return plain;
  const reach = Math.max(...reaches);
  const deepest = spot.opponentStacks[reaches.indexOf(reach)];
  const ahead = (deepest?.committedThisStreet ?? 0) - spot.heroCommittedThisStreet;
  const behind = chips(deepest?.behind ?? 0);
  const why =
    ahead > 0
      ? `Chips already bet this street are still in play. The deepest opponent has ${behind} behind and ${chips(ahead)} more than you in front of them, so ${chips(reach)} can still come against you. `
      : ahead < 0
        ? `The deepest opponent has ${behind} behind but must put ${chips(-ahead)} of it in to match you, so ${chips(reach)} can still come against you. `
        : '';
  return { effective: counted.effective, explanation: `${why}${counted.explanation}` };
}

/** True when calling puts in the rest of hero's stack, so no bet can follow it. The panel reads the same. */
export function callIsAllIn(candidates: readonly ActionCandidate[]): boolean {
  return candidates.some((row) => row.action === 'call' && row.allIn === true);
}

function buildStackContext(input: CoachInput, heroCallIsAllIn: boolean): StackContext {
  const effective = effectiveStackOf(input);
  // SPR is undefined with an empty pot, which only happens preflop before blinds.
  const pot = Math.max(1, input.pot);
  const spr = stackToPotRatio(effective.effective, pot);
  const potSizedPrice = priceLaidByBet(pot, pot);
  // At 0, or once hero's call is all in, no bet can follow, so a depth band describing betting to come
  // would not be true.
  return {
    effectiveStack: effective.effective,
    spr: spr.spr,
    potOddsOfferedByPotSizedBet: potSizedPrice.breakEvenEquity,
    explanation:
      effective.effective === 0 || heroCallIsAllIn
        ? effective.explanation
        : `${effective.explanation} ${spr.explanation} ${spr.implication}`,
  };
}

/**
 * The smallest legal bet or raise total, in the engine's `to` units. `minimumRaiseTo` wins when given.
 * Otherwise `betLevel + max(toCall, bigBlind)`. The last full raise increment is unknown but at most
 * `toCall`, because hero matched or set the level before it. So the floor is always legal, and exact
 * when the bet faced is the last raise. Erring upward is the safe direction for what gets published.
 * The all-in clamp lives here because `apps/api/src/routes/content.ts` holds a learner's size to this
 * floor too, and a short shove is legal. A caller refusing below this floor may refuse a size a real
 * table accepts, so it must quote the floor back.
 */
export function minimumAggressiveTo(spot: SizedSpot): number {
  const derived = spot.minimumRaiseTo ?? betLevelOf(spot) + Math.max(spot.toCall, spot.bigBlind);
  return Math.min(derived, maximumTo(spot));
}

/**
 * A raise's sizing note. The ladder's "Risks X to win pot" is false for a raise.
 * Minimum defence is `pot / (pot + c + r)` against the pot before the call. The ladder given
 * `potAfterCall` counts hero's own call as winnings. At pot 150 and toCall 50, a raise to 100 showed
 * 80.0% where the answer is 60.0%. `defenceFrequency` is right for a bet, so it stays as it is.
 */
function raiseSizingNote(
  option: SizingOption,
  raiseBy: number,
  sizeId: OfferedSize['id'],
  potAfterCall: number,
  potBeforeCall: number,
  toCall: number,
  isAllIn: boolean,
): string {
  // MDF = pot / (pot + c + r). The complement of the raiser's break-even bluff frequency,
  // alpha = (c + r) / (pot + c + r).
  const risked = toCall + option.amount;
  const minimumDefence = potBeforeCall / (potBeforeCall + risked);
  const share = `${percent(raiseBy / potAfterCall)} of the ${chips(potAfterCall)} in the middle once you call`;
  const shape =
    sizeId === 'allIn'
      ? `Raising by ${chips(raiseBy)} puts your whole remaining stack in.`
      : sizeId === 'minimum'
        ? `Raising by ${chips(raiseBy)} is the smallest raise allowed: ${share}.`
        : `Raising by ${chips(raiseBy)} is the ${SIZE_WORDS[sizeId]} size: ${share}.`;
  const allIn = isAllIn && sizeId !== 'allIn' ? ' That is also your whole stack.' : '';
  return (
    `${shape} A caller needs ${percent(option.priceLaidToCaller)} equity to break even on the extra ` +
    `${chips(option.amount)}. ${stopsABluff('raise', minimumDefence)}${allIn}`
  );
}

/** The minimum defence a size demands, said without the term. */
function stopsABluff(kind: 'bet' | 'raise', minimumDefence: number): string {
  return (
    `To stop a ${kind} this size profiting as a bluff, they have to keep playing at least ` +
    `${percent(minimumDefence)} of their range.`
  );
}

/** A bet's sizing note. The ladder's own note also feeds the lessons, where its longer form stays. */
function betSizingNote(option: SizingOption, pot: number, isAllIn: boolean): string {
  const allIn = isAllIn ? ' This is also your whole stack.' : '';
  return (
    `Risks ${chips(option.amount)} to win ${chips(pot)}. A caller needs ${percent(option.priceLaidToCaller)} ` +
    `equity to break even. ${stopsABluff('bet', option.minimumDefenceFrequency)}${allIn}`
  );
}

/** Named for the button, not the fraction, because presets round and clamp to the floor or the stack. */
const SIZE_WORDS: Readonly<Record<OfferedSize['id'], string>> = {
  minimum: 'minimum',
  third: '⅓-pot',
  half: '½-pot',
  twoThirds: '⅔-pot',
  pot: 'pot-sized',
  allIn: 'all-in',
};

/** The sentence that names a bet's size, ahead of the ladder's note. The note says all-in itself. */
function betSizeSentence(sizeId: OfferedSize['id']): string {
  if (sizeId === 'allIn') return '';
  if (sizeId === 'minimum') return 'This is the smallest bet the rules allow here. ';
  return `This is the ${SIZE_WORDS[sizeId]} size. `;
}

/** The bounds and pot every offered size is built from, shared by the candidates and the ½-pot line. */
function sizingContextFor(input: CoachInput): SizingContext {
  return {
    bounds: { min: minimumAggressiveTo(input), max: maximumTo(input) },
    pot: input.contestablePot,
    toCall: input.toCall,
    committedThisStreet: input.heroCommittedThisStreet,
  };
}

/** Empty unless the size is more than any opponent can match. */
function uncalledSentence(
  kind: 'bet' | 'raise',
  raiseBy: number,
  calledBy: number,
  input: CoachInput,
): string {
  if (calledBy === raiseBy) return '';
  // A seat short of the bet has to spend part of its stack matching it first.
  const limit = input.opponentStacks.some((opponent) => opponent.behind > calledBy)
    ? `No opponent can put more than ${chips(calledBy)} on top of the ${chips(betLevelOf(input))} bet`
    : `No opponent has more than ${chips(calledBy)} behind`;
  return (
    `${limit}. Only ${chips(calledBy)} of the ${chips(raiseBy)} ${kind} can be called, and the other ` +
    `${chips(raiseBy - calledBy)} comes back to you. `
  );
}

/**
 * The pots a showdown is played for once an opponent is all in. Each all-in seat caps a layer at what
 * it reached, so the layers nest: the lowest is contested by everyone, the top only by seats with chips
 * behind. With nobody all in there is one pot and every share is hero's equity.
 */
interface PotSplit {
  /** Lowest reach first. `toMatch` is what hero must add before passing the seat's cap. */
  readonly allIn: readonly { readonly index: number; readonly winnable: number; readonly toMatch: number }[];
  readonly live: readonly number[];
  /** Hero's share of a pot contested by these opponents, every opponent still dealt in. */
  readonly share: (group: readonly number[]) => number;
  /**
   * Hero's chips already in that no opponent can match, as when a big blind is all in for less than
   * the small blind. The engine hands them back on a fold as well, so no action gains them. Read as
   * the pot no opponent can win, it also counts a folded seat's chips above the all-in, which a fold
   * returns to that seat: one chip too many when a seat that folded paid an ante the all-in could not.
   */
  readonly returnedAnyway: number;
  /**
   * For a line that costs this much: the share of the range's hands that continue against it, ties at
   * the boundary included, and hero's share against those hands. Null where every size is priced
   * against the whole range at one fold rate.
   */
  readonly continuing: (cost: number) => Continuing | null;
}

interface Continuing {
  readonly share: number;
  readonly equity: number;
}

interface ShowdownPot {
  readonly amount: number;
  readonly share: number;
  /** How many opponents can win it. */
  readonly contesting: number;
}

function allInOf(input: CoachInput): PotSplit['allIn'] {
  const allIn: PotSplit['allIn'][number][] = [];
  for (const [index, opponent] of input.opponentStacks.entries()) {
    if (opponent.behind > 0) continue;
    const street = opponent.committedThisStreet;
    const above = [input.heroCommittedThisStreet, ...input.opponentStacks.map((o) => o.committedThisStreet)];
    const derived = input.pot - above.reduce((sum, chips) => sum + Math.max(0, chips - street), 0);
    allIn.push({
      index,
      winnable: opponent.winnable ?? Math.max(0, derived),
      toMatch: Math.max(0, street - input.heroCommittedThisStreet),
    });
  }
  return allIn.sort((a, b) => a.winnable - b.winnable);
}

function liveOf(input: CoachInput): number[] {
  return input.opponentStacks.flatMap((opponent, index) => (opponent.behind > 0 ? [index] : []));
}

/** The groups `potSplitOf` reads a share for, as `EquitySpec.contests` (hero is player 0). */
function contestsFor(input: CoachInput): number[][] {
  const allIn = allInOf(input).map((seat) => seat.index);
  const live = liveOf(input);
  const groups = allIn.flatMap((_seat, j) => [allIn.slice(j), [...live, ...allIn.slice(j)]]);
  const partial = [live, ...groups].filter(
    (group) => allIn.length > 0 && group.length > 0 && group.length < input.opponentStacks.length,
  );
  const unique = new Map(partial.map((group) => [keyOf(group), group]));
  return [...unique.values()].map((group) => group.map((index) => index + 1));
}

/**
 * Narrows only where the bots' continue rate was measured to fit: after the flop, against one opponent.
 * A caller that states the fold rate, or that the whole range continues, has said what calls. Heads-up
 * after the flop is at most 1,326 hands by 990 boards, inside the exact budget, so these shares are
 * enumerated like the equity beside them and carry no sampling interval.
 */
function continuingFor(input: CoachInput, heroEquity: number): PotSplit['continuing'] {
  const [opponent, ...others] = input.opponents;
  const narrows =
    input.street !== 'preflop' &&
    others.length === 0 &&
    input.opponentStacks.length === 1 &&
    input.contestablePot > 0 &&
    input.wholeRangeContinues !== true &&
    input.assumedFoldEquity === undefined;
  if (!narrows || opponent === undefined) return () => null;
  const order = rankAgainstBoard(opponent.range, input.board, input.heroCards);
  const all = order.combos.length;
  // Hero's share summed over the strongest n hands. Every hand meets the same number of boards, so a
  // range's equity is the mean over its hands, and each size costs only the band of hands between it
  // and the nearest count already known. One enumeration per size took the flop against any two
  // cards from 0.7 s to 2.4 s.
  const summed = new Map<number, number>([
    [0, 0],
    [all, all * heroEquity],
  ]);
  const band = (from: number, to: number): number => {
    const players = [
      { label: 'you', range: exactRange(input.heroCards) },
      { label: opponent.label, range: { ...opponent.range, combos: order.combos.slice(from, to) } },
    ];
    return (to - from) * (exactEquity({ players, board: input.board }).players[0]?.equity ?? 0);
  };
  const sumOver = (count: number): number => {
    const known = summed.get(count);
    if (known !== undefined) return known;
    const below = Math.max(...[...summed.keys()].filter((n) => n < count));
    const above = Math.min(...[...summed.keys()].filter((n) => n > count));
    const sum =
      count - below <= above - count
        ? (summed.get(below) ?? 0) + band(below, count)
        : (summed.get(above) ?? 0) - band(count, above);
    summed.set(count, sum);
    return sum;
  };
  return (cost) => {
    // The share is the hands priced as calling, not the share asked for: the rest are the fold rate,
    // so a known hand, or a size every hand ties into, carries no fold credit.
    const count = continuingRange(order, input.contestablePot, cost).range.combos.length;
    if (count === all) return { share: 1, equity: heroEquity };
    // A difference of sums lands a hair outside 0..1 where the true share is exactly 0 or 1.
    return { share: count / all, equity: Math.min(1, Math.max(0, sumOver(count) / count)) };
  };
}

function potSplitOf(input: CoachInput, result: EquityResult, heroEquity: number): PotSplit {
  const measured = new Map(
    contestsFor(input).map((group, i) => [
      keyOf(group.map((player) => player - 1)),
      result.contestShares?.[i],
    ]),
  );
  const allIn = allInOf(input);
  const live = liveOf(input);
  const top = allIn.at(-1);
  return {
    allIn,
    live,
    continuing: continuingFor(input, heroEquity),
    // A seat with chips behind has matched hero, so only a table of all-in seats leaves any over.
    returnedAnyway:
      live.length === 0 && top !== undefined ? Math.max(0, input.contestablePot - top.winnable) : 0,
    share: (group) => {
      if (group.length === 0) return 1;
      if (group.length === input.opponentStacks.length) return heroEquity;
      const share = measured.get(keyOf(group));
      if (share === undefined) throw new CoachError(`internal: no share was measured for ${keyOf(group)}`);
      return share;
    },
  };
}

function keyOf(group: readonly number[]): string {
  return [...group].sort((a, b) => a - b).join(',');
}

/**
 * The pots once hero adds `heroAdds` and, when called, a caller adds `callerAdds`. A fold leaves only
 * the all-in seats, and hero's chips above their caps come back. `value` is net of hero's chips and of
 * `returnedAnyway`, so it is measured against hero folding.
 */
function showdownPots(
  split: PotSplit,
  input: CoachInput,
  heroAdds: number,
  callerAdds: number,
  branch: 'called' | 'folded',
): { readonly pots: readonly ShowdownPot[]; readonly paid: number; readonly value: number } {
  const folded = branch === 'folded';
  const matched = Math.min(heroAdds, Math.max(0, ...split.allIn.map((seat) => seat.toMatch)));
  const paid = folded ? matched : heroAdds;
  const total = input.contestablePot + paid + (folded ? 0 : callerAdds);
  const pots: ShowdownPot[] = [];
  let below = 0;
  let value = 0;
  const add = (top: number, group: readonly number[]): void => {
    const amount = Math.min(top, total) - below;
    if (amount <= 0) return;
    const share = split.share(group);
    pots.push({ amount, share, contesting: group.length });
    value += share * amount;
    below += amount;
  };
  for (const [j, seat] of split.allIn.entries()) {
    const contesting = split.allIn.slice(j).map((entry) => entry.index);
    add(
      seat.winnable + Math.min(heroAdds, seat.toMatch),
      folded ? contesting : [...split.live, ...contesting],
    );
  }
  add(total, folded ? [] : split.live);
  return { pots, paid, value: value - paid - split.returnedAnyway };
}

/** "the 300 main pot at 0% and the 200 side pot at 100%". */
function describePots(pots: readonly ShowdownPot[]): string {
  const named = pots.map((pot, i) => {
    const name = `the ${chips(pot.amount)} ${i === 0 ? 'main' : 'side'} pot`;
    return pot.contesting === 0 ? `${name}, uncontested` : `${name} at ${percent(pot.share)}`;
  });
  return named.length < 2 ? (named[0] ?? 'nothing') : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`;
}

function allInClause(split: PotSplit): string {
  const count = split.allIn.length;
  return `${count === 1 ? 'One opponent is' : `${count} opponents are`} all in and cannot fold`;
}

/** A check or call priced pot by pot, or null when one pot holds everything and every opponent is in it. */
function layeredShowdown(kind: 'check' | 'call', split: PotSplit, input: CoachInput, heroAdds: number) {
  const { pots, value } = showdownPots(split, input, heroAdds, 0, 'called');
  if (pots.every((pot) => pot.contesting === input.opponentStacks.length)) return null;
  const deductions = [
    ...(heroAdds > 0 ? [`your ${chips(heroAdds)}`] : []),
    ...(split.returnedAnyway > 0 ? [`the ${chips(split.returnedAnyway)} a fold hands back too`] : []),
  ];
  const less = deductions.length > 0 ? `, less ${deductions.join(' and ')}` : '';
  return {
    ev: value,
    derivation:
      `EV(${kind}): you play for ${describePots(pots)}${less}, ${chips(value)} chips. An all-in opponent wins only ` +
      'the chips its stack reached, so each pot is priced against the players in it.',
  };
}

/** A bet or raise against an all-in seat: a fold still leaves the pots it is in to showdown. */
function layeredAggression(
  kind: 'bet' | 'raise',
  split: PotSplit,
  input: CoachInput,
  heroAdds: number,
  callerAdds: number,
  f: number,
) {
  const called = showdownPots(split, input, heroAdds, callerAdds, 'called');
  const folded = showdownPots(split, input, heroAdds, 0, 'folded');
  const ev = f * folded.value + (1 - f) * called.value;
  const matched = folded.paid > 0 ? `, less your ${chips(folded.paid)}` : '';
  return {
    ev,
    derivation:
      `EV(${kind}) = f x [everyone who can fold does] + (1 - f) x [called] = ${frac(f)} x ${signedChips(folded.value)} + ` +
      `${frac(1 - f)} x ${signedChips(called.value)} = ${chips(ev)} chips. ${allInClause(split)}. If the ` +
      `others fold, you still play for ${describePots(folded.pots)}${matched}: worth ${chips(folded.value)}. Called, you play for ` +
      `${describePots(called.pots)}, less your ${chips(heroAdds)}: ${chips(called.value)}.`,
  };
}

/** What a bet or raise row assumes of a caller: the hands that continue against its cost, or the whole range. */
function assumedFor(split: PotSplit, cost: number, foldEquity: number, heroEquity: number) {
  const continuing = split.continuing(cost);
  if (continuing === null) return { foldEquityAssumed: foldEquity, potShareIfCalled: heroEquity };
  return {
    foldEquityAssumed: 1 - continuing.share,
    potShareIfCalled: continuing.equity,
    continuingShare: continuing.share,
  };
}

/**
 * Candidate actions with EV relative to folding, which is zero. Sunk chips do not appear.
 * Raising by `r` facing `c` risks `c + r` (`evOfRaise`), and its total is
 * `heroCommittedThisStreet + toCall + r`. The floor itself is offered, because an untouched sizer
 * sends it. Bet versus raise follows the engine's `betLevel === 0`, not `toCall`.
 * Every candidate passes `input.legalActions`, or `deriveLegalActions` when it is absent.
 */
function buildCandidates(
  input: CoachInput,
  heroEquity: number,
  foldEquity: number,
  split: PotSplit,
): ActionCandidate[] {
  const candidates: ActionCandidate[] = [];
  // Resolved once, so an absent `legalActions` can never short-circuit to "permitted".
  const legal = input.legalActions ?? deriveLegalActions(input);
  const permitted = (action: CoachAction): boolean => legal.includes(action);

  const betLevel = betLevelOf(input);
  const isOpening = betLevel === 0;

  // Every EV uses `contestablePot`, never `pot`. See `CoachInput.contestablePot`.
  const pot = input.contestablePot;

  // Check before fold. The sort is stable, so on a tie the line that keeps the hand wins.
  if (input.toCall === 0 && permitted('check')) {
    const check = layeredShowdown('check', split, input, 0) ?? evOfCheck({ pot, equity: heroEquity });
    candidates.push({
      action: 'check',
      cost: 0,
      ev: check.ev,
      derivation: check.derivation,
      // No `potShareIfCalled`, because nothing is called.
    });
  }

  if (permitted('fold')) {
    const fold = evOfFold();
    candidates.push({
      action: 'fold',
      cost: 0,
      ev: fold.ev,
      derivation: `EV(fold) = ${chips(fold.ev)} chips. Folding is the zero point: chips already in the pot are gone either way.`,
    });
  }

  if (input.toCall > 0 && permitted('call')) {
    const cappedCall = Math.min(input.toCall, input.heroStack);
    const layered = layeredShowdown('call', split, input, cappedCall);
    const call = layered ?? evOfCall({ pot, toCall: cappedCall, equity: heroEquity });
    candidates.push({
      action: 'call',
      // The street total, matching the engine.
      to: input.heroCommittedThisStreet + cappedCall,
      cost: cappedCall,
      ev: call.ev,
      derivation: call.derivation,
      // Several pots have several shares, so none is published.
      ...(layered === null ? { potShareIfCalled: heroEquity } : {}),
    });
  }

  // The increment an all-in would be. The part that matches the bet is not a raise.
  const maxRaiseBy = input.heroStack - input.toCall;
  // The most a caller can add above the bet: its street total less the bet level. At 0 every chip
  // of a raise comes back, so the call row already prices it.
  const callable = Math.max(
    0,
    ...input.opponentStacks.map((opponent) => opponent.committedThisStreet + opponent.behind - betLevel),
  );
  if (maxRaiseBy > 0 && callable > 0 && permitted(isOpening ? 'bet' : 'raise')) {
    // Sizes are fractions of the pot after the call. For an opening bet that is the pot.
    const potAfterCall = Math.max(1, pot + input.toCall);

    // Exactly the sizes the bar offers, because a sized action is graded only on an exact match.
    // `pot` equals the whole middle here, because `maxRaiseBy > 0` means hero covers the bet.
    // `apps/web/test/lab-sizes-priced.test.ts` asserts the equality.
    for (const size of offeredSizes(sizingContextFor(input))) {
      const raiseBy = size.to - betLevel;
      if (raiseBy <= 0) continue;
      const isAllIn = raiseBy === maxRaiseBy;
      // Kept as a row because the bar offers it, but priced on what can be called.
      const calledBy = Math.min(raiseBy, callable);
      const option = sizingOptionAt(potAfterCall, calledBy, SIZE_WORDS[size.id], calledBy === maxRaiseBy);

      // The sizing notes assume a fold wins the pot, which is false while a seat is all in.
      if (split.allIn.length > 0) {
        const kind = isOpening ? 'bet' : 'raise';
        const cost = input.toCall + calledBy;
        const layered = layeredAggression(kind, split, input, cost, calledBy, foldEquity);
        const extra = isOpening ? betSizeSentence(size.id) : '';
        candidates.push({
          action: kind,
          to: betLevel + raiseBy,
          cost,
          ev: layered.ev,
          derivation:
            `${layered.derivation} ${extra}${uncalledSentence(kind, raiseBy, calledBy, input)}`.trimEnd(),
          foldEquityAssumed: foldEquity,
        });
        continue;
      }

      const assumed = assumedFor(split, input.toCall + calledBy, foldEquity, heroEquity);
      const priced = {
        foldProbability: assumed.foldEquityAssumed,
        equityWhenCalled: assumed.potShareIfCalled,
        callerCanRaise: true,
      };

      if (isOpening) {
        const bet = evOfBet({ pot, betSize: calledBy, ...priced });
        candidates.push({
          action: 'bet',
          to: raiseBy,
          cost: calledBy,
          ev: bet.ev,
          derivation: `${bet.derivation} ${betSizeSentence(size.id)}${uncalledSentence('bet', raiseBy, calledBy, input)}${betSizingNote(option, potAfterCall, calledBy === maxRaiseBy)}`,
          ...assumed,
        });
        continue;
      }

      const raise = evOfRaise({ pot, toCall: input.toCall, raiseBy: calledBy, ...priced });
      candidates.push({
        action: 'raise',
        to: betLevel + raiseBy,
        cost: raise.risk,
        ev: raise.ev,
        derivation: `${raise.derivation} ${uncalledSentence('raise', raiseBy, calledBy, input)}${raiseSizingNote(option, raiseBy, size.id, potAfterCall, pot, input.toCall, isAllIn)}`,
        ...assumed,
      });
    }
  }

  // Not priced as a raise row, because one tied with the call would outrank it (`TIEBREAK_RANK`).
  if (maxRaiseBy > 0 && callable === 0 && !isOpening && permitted('raise')) {
    const at = candidates.findIndex((candidate) => candidate.action === 'call');
    const call = candidates[at];
    if (call !== undefined) {
      candidates[at] = {
        ...call,
        derivation:
          `${call.derivation} The table offers a raise, but no opponent can put in a chip above the ` +
          `${chips(betLevel)} bet, so a raise plays exactly as a call: every chip above it comes back.`,
      };
    }
  }

  // The engine's `allInAtMax` holds at `maxTo`, so a row says all in exactly where its button does.
  const maxTo = maximumTo(input);
  const flagged = candidates.map((row) => (row.to === maxTo ? { ...row, allIn: true as const } : row));
  assertAffordable(flagged, input);
  return flagged;
}

/**
 * Asserts rather than clamps, because a clamp would publish a different action from the one priced.
 * `cost` is chips leaving the stack, compared with `heroStack`. `to` is the street total, compared
 * with `maximumTo`.
 */
function assertAffordable(candidates: readonly ActionCandidate[], input: CoachInput): void {
  const maxTo = maximumTo(input);
  for (const candidate of candidates) {
    if (candidate.cost > input.heroStack) {
      throw new CoachError(
        `internal: the ${candidate.action} candidate costs ${candidate.cost} but hero has only ` +
          `${input.heroStack} behind. A published row must be one hero could actually pay for.`,
      );
    }
    if (candidate.to !== undefined && candidate.to > maxTo) {
      throw new CoachError(
        `internal: the ${candidate.action} candidate reaches a street total of ${candidate.to}, above ` +
          `hero's maximum of ${maxTo} (${input.heroCommittedThisStreet} already out plus ` +
          `${input.heroStack} behind).`,
      );
    }
  }
}

/**
 * Lower sorts later, so folding is last. A tie is reachable because `EV(check)` is 0 for a dead hand,
 * and folding gives up the hand for the same zero.
 */
const TIEBREAK_RANK: Readonly<Record<CoachAction, number>> = {
  raise: 4,
  bet: 4,
  call: 3,
  check: 2,
  fold: 1,
};

/** EV descending, ties broken so that giving up the hand never wins one. */
function byExpectedValue(left: ActionCandidate, right: ActionCandidate): number {
  if (right.ev !== left.ev) return right.ev - left.ev;
  return TIEBREAK_RANK[right.action] - TIEBREAK_RANK[left.action];
}

/**
 * A bet or raise row's EV at a fold rate of 0 and of 1. EV is linear in f between them. `whenCalled` is
 * the row as priced. `calledAtWorst` is the lower of that and the whole range calling, which a row has
 * to beat checking or calling on, so pricing against part of the range never adds a reading.
 */
function branchesOf(row: ActionCandidate, input: CoachInput, split: PotSplit) {
  const called = (shares: PotSplit) =>
    showdownPots(shares, input, row.cost, row.cost - input.toCall, 'called').value;
  const continuing = split.continuing(row.cost);
  const byAll = called(split);
  const whenCalled = continuing === null ? byAll : called({ ...split, share: () => continuing.equity });
  return {
    whenCalled,
    byAll,
    calledAtWorst: Math.min(whenCalled, byAll),
    byCallers: continuing !== null && whenCalled <= byAll,
    whenFolded: showdownPots(split, input, row.cost, 0, 'folded').value,
  };
}

/** The street total a bet or raise row reaches, as printed. */
function sizeOf(row: ActionCandidate): string {
  return chips(row.to ?? row.cost);
}

/**
 * Names the row the reading set aside and what overtaking the reading would take: a fold rate below the
 * assumed one, or, where the fold rate is the hands that do not call, what those that do are worth.
 */
function foldRateNote(row: ActionCandidate, reading: ActionCandidate, input: CoachInput, split: PotSplit) {
  const { whenCalled, calledAtWorst, whenFolded, byAll } = branchesOf(row, input, split);
  // Not behind when called, so it was set aside for its size, and that note says so.
  if (calledAtWorst >= reading.ev) return '';
  const line = row.action === 'bet' ? `Betting ${sizeOf(row)}` : `Raising to ${sizeOf(row)}`;
  if (whenCalled >= reading.ev) {
    return (
      ` ${line} looks better only if the weaker hands fold as assumed. Called by every hand, it is ` +
      `behind ${reading.action}ing.`
    );
  }
  const narrowed = row.continuingShare !== undefined && row.continuingShare < 1;
  if (narrowed) {
    const folds = `the weakest ${shareOf(1 - (row.continuingShare ?? 1))} of the range folds`;
    // "Only because" is true only where every hand calling would leave it behind too.
    if (byAll < reading.ev) return ` ${line} looks better only because it assumes ${folds}. That is a guess.`;
    const [shown, bar] = [chipsToOne(row.ev), chipsToOne(reading.ev)];
    const more =
      shown === bar ? 'a fraction of a unit more in the table' : `more in the table, ${shown} against ${bar}`;
    return ` ${line} shows ${more}. That figure assumes ${folds}.`;
  }
  const needed = foldRateReaching(reading.ev, whenFolded, whenCalled);
  return (
    ` ${line} beats ${reading.action}ing only if they fold more than ${percent(needed)} of the time. ` +
    `The table guesses ${shareOf(row.foldEquityAssumed ?? 0)}.`
  );
}

/**
 * Empty unless the reading is priced against part of the range. Eligibility put its value called by
 * that part at or above `bar`, the best line that needs no fold, so a shortfall here is a defect.
 */
function aheadOfCallersNote(
  best: ActionCandidate,
  bar: { readonly name: string; readonly ev: number },
  input: CoachInput,
  split: PotSplit,
): string {
  const share = best.continuingShare;
  if (share === undefined || share >= 1) return '';
  const ahead = branchesOf(best, input, split).whenCalled - bar.ev;
  if (ahead < 0) {
    throw new CoachError(`internal: ${lineName(best)} is the reading but is ${-ahead} behind ${bar.name}.`);
  }
  const by = ahead.toFixed(1) === '0.0' ? 'no less than' : `${chipsToOne(ahead)} units more than`;
  return ` Called only by the strongest ${shareOf(share)}, ${lineName(best)} is worth ${by} ${bar.name}.`;
}

/** Why a row cannot be the reading. Either way the margin counts it as always called. */
type SetAside = 'fold-rate' | 'above-pot';

/**
 * Past the pot, a size every hand calls reads each added chip as profit, and one priced against the hands
 * that continue rests on how often a size that large is assumed to be called. An all-in up to twice the
 * pot is kept, because a pot-sized bet would commit the stack just the same.
 */
function abovePot(row: ActionCandidate, input: CoachInput, times = row.allIn === true ? 2 : 1): boolean {
  if (row.action !== 'bet' && row.action !== 'raise') return false;
  return row.cost - input.toCall > times * (input.contestablePot + input.toCall);
}

function setAsideFor(
  row: ActionCandidate,
  input: CoachInput,
  split: PotSplit,
  measuredBest: number,
): SetAside | null {
  if (restsOnAssumedFoldEquity(row) && branchesOf(row, input, split).calledAtWorst < measuredBest) {
    return 'fold-rate';
  }
  return abovePot(row, input) ? 'above-pot' : null;
}

const FOLD_MORE_AS_SIZE_GROWS = 'Real opponents fold more of the hands you beat as bets grow.';

/** Empty unless a row above pot reads higher on the table than the reading does, or is the reading. */
function abovePotNote(
  ranked: readonly ActionCandidate[],
  best: ActionCandidate,
  setAside: ReadonlyMap<ActionCandidate, SetAside>,
  input: CoachInput,
): string {
  if (abovePot(best, input, 1)) {
    const kind = best.action === 'bet' ? 'bet' : 'raise';
    const kept = ` ${capitalised(lineName(best))} is more than the pot. It stays because a pot-sized ${kind} would leave under a third of the pot behind. `;
    return best.continuingShare === undefined
      ? `${kept}Its figure assumes the same hands call any size. ${FOLD_MORE_AS_SIZE_GROWS}`
      : `${kept}Its figure rests on a guess about how often a ${kind} that large is called.`;
  }
  const shown = ranked.find((row) => setAside.get(row) === 'above-pot');
  if (shown === undefined || shown.ev <= best.ev) return '';
  const kind = shown.action === 'bet' ? 'bet' : 'raise';
  const limit = `The reading stops at a pot-sized ${kind}, or an all-in up to twice the pot.`;
  if (shown.continuingShare !== undefined) {
    return ` ${capitalised(lineName(shown))} shows a higher figure, but only on a guess about how often a ${kind} that large is called. ${limit}`;
  }
  return (
    ` ${capitalised(lineName(shown))} shows a higher figure only because it assumes the same hands call ` +
    `any size. ${FOLD_MORE_AS_SIZE_GROWS} ${limit}`
  );
}

interface Rival {
  readonly row: ActionCandidate;
  /** True for a row set aside, which is measured at what it is worth called (`calledAtWorst`). */
  readonly alwaysCalled: boolean;
  /** True when that is against the hands that continue, not the whole range. */
  readonly byCallers: boolean;
  readonly value: number;
  /** How far the reading is ahead of it, like for like: against the same hands where `byCallers`. */
  readonly gap: number;
}

/**
 * The next-best other action, a row set aside competing at its always-called value, so the margin is not
 * to a line only the fold rate put behind. Not the next row: two sizes of one action priced within a chip.
 */
function rivalOf(
  ranked: readonly ActionCandidate[],
  eligible: readonly ActionCandidate[],
  best: ActionCandidate,
  input: CoachInput,
  split: PotSplit,
): Rival | undefined {
  let found: Rival | undefined;
  for (const row of ranked) {
    if (row.action === best.action) continue;
    const called = eligible.includes(row) ? null : branchesOf(row, input, split);
    const value = called?.calledAtWorst ?? row.ev;
    const byCallers = called?.byCallers === true;
    const gap = byCallers ? sameHandsGap(best, row, input, split) : best.ev - value;
    if (found === undefined || gap < found.gap) {
      found = { row, alwaysCalled: called !== null, byCallers, value, gap };
    }
  }
  return found;
}

/**
 * The reading against the hands that call `row`, less `row` against those same hands. A size priced
 * against part of the range is measured this way, because the reading's own row is against all of it.
 */
function sameHandsGap(
  best: ActionCandidate,
  row: ActionCandidate,
  input: CoachInput,
  split: PotSplit,
): number {
  const continuing = split.continuing(row.cost);
  if (continuing === null || best.action === 'bet' || best.action === 'raise') {
    throw new CoachError(`internal: ${lineName(row)} is not priced against hands a ${best.action} can face.`);
  }
  const same: PotSplit = { ...split, share: () => continuing.equity };
  return valueUnder(best, false, input, same) - branchesOf(row, input, split).whenCalled;
}

/** Named, because the table shows a set-aside row at its fold-rate figure, not the one measured to. */
function nameOfRival(rival: Rival | undefined): string {
  if (rival === undefined) return 'the next-best action';
  const counted = rival.byCallers ? 'both against the hands that call it' : 'if always called';
  return `${lineName(rival.row)}${rival.alwaysCalled ? ` (${counted})` : ''}`;
}

/**
 * Empty unless the highest row of another action sits closer to the reading on the table than the rival.
 * "Only because" it assumes folds is said only where, called by every hand, it would not be closer.
 */
function readsCloserNote(
  ranked: readonly ActionCandidate[],
  best: ActionCandidate,
  rival: Rival | undefined,
  input: CoachInput,
  split: PotSplit,
) {
  const shown = ranked.find((c) => c.action !== best.action);
  if (shown === undefined || rival === undefined || shown === rival.row) return '';
  if (best.ev - shown.ev >= rival.gap) return '';
  // Priced against the hands that continue, the fold rate is who does not call, not a separate guess.
  const folds =
    shown.continuingShare !== undefined && shown.continuingShare < 1
      ? `the weakest ${shareOf(1 - shown.continuingShare)} of the range folds`
      : `they fold ${((shown.foldEquityAssumed ?? 0) * 100).toFixed(0)}% of the time`;
  const byAll =
    shown.action === 'bet' || shown.action === 'raise' ? branchesOf(shown, input, split).byAll : shown.ev;
  if (best.ev - byAll >= rival.gap) {
    return ` ${capitalised(lineName(shown))} looks closer in the table only because it assumes ${folds}.`;
  }
  return ` ${capitalised(lineName(shown))} shows ${chipsToOne(shown.ev)} in the table, but that figure assumes ${folds}.`;
}

/**
 * A row's EV under `split`, at its fold rate unless counted as always called. A check or call adds no
 * opponent chips, so it never goes through `branchesOf`, which reads a short call as a negative raise.
 */
function valueUnder(row: ActionCandidate, alwaysCalled: boolean, input: CoachInput, split: PotSplit): number {
  if (row.action === 'fold') return 0;
  if (row.action === 'check' || row.action === 'call') {
    return showdownPots(split, input, row.cost, 0, 'called').value;
  }
  const { whenCalled, calledAtWorst, whenFolded } = branchesOf(row, input, split);
  if (alwaysCalled) return calledAtWorst;
  const f = row.foldEquityAssumed ?? 0;
  return f * whenFolded + (1 - f) * whenCalled;
}

/** The interval is read by repricing rows, so a row it would reprice differently is refused. */
function assertRepriced(candidates: readonly ActionCandidate[], input: CoachInput, split: PotSplit): void {
  for (const row of candidates) {
    const repriced = valueUnder(row, false, input, split);
    if (Math.abs(repriced - row.ev) > 1e-9 * Math.max(1, Math.abs(row.ev))) {
      throw new CoachError(
        `internal: the ${row.action} row is worth ${row.ev} but reprices to ${repriced} at the same equity.`,
      );
    }
  }
}

/**
 * Only a size past the pot is set aside while still ahead of the reading when called. The reading is then
 * the cap's, so it says that in place of a margin below zero. Null everywhere else.
 */
function cappedAheadOf(
  best: ActionCandidate,
  rival: Rival | undefined,
  margin: number,
  setAside: ReadonlyMap<ActionCandidate, SetAside>,
): string | null {
  if (margin >= 0 || rival === undefined || setAside.get(rival.row) !== 'above-pot') return null;
  return (
    `${ACTION_GERUND[best.action]} is the reading only because ${lineName(rival.row)} is more than the pot. ` +
    `${capitalised(nameOfRival(rival))} is ahead by ${chipsToOne(-margin)} units.`
  );
}

/**
 * The reason where a size set aside for its fold rate beats the reading even against the hands that call
 * it. It is still not the reading, so the reason says which rule made it so.
 */
function sameHandsBehind(best: ActionCandidate, rival: Rival, by: number, measuredBest: number): string {
  const callers = `the strongest ${shareOf(rival.row.continuingShare ?? 1)}, the hands that call it`;
  const units = by < 0.05 ? 'under 0.05 units' : `${chipsToOne(by)} units`;
  const behind = `Against ${callers}, ${lineName(rival.row)} is ahead by ${units} over ${lineName(best)}.`;
  if (best.ev < measuredBest) return behind;
  return `${behind} ${ACTION_GERUND[best.action]} is worth the most of the choices that need no guess about folds.`;
}

/** Empty at a big blind or more, and where the reading already says the other line is ahead. */
function closeGapNotes(margin: number, bigBlind: number, rivalName: string, cappedAhead: string | null) {
  if (margin >= bigBlind || margin < 0 || cappedAhead !== null) return [];
  const size = isNearTie(margin, bigBlind)
    ? 'That is close to a tie.'
    : 'That is under a big blind, so the lead is small.';
  return [`The gap to ${rivalName} is ${onlyUnits(margin)}. ${size}`];
}

/** `intervalPoints` is 0 when no other line overtakes the reading inside the interval. */
function confidenceFor(marginInBigBlinds: number, intervalPoints: number): CoachSuggestion['confidence'] {
  if (marginInBigBlinds < 0.25 || intervalPoints > 2) return 'low';
  if (marginInBigBlinds < 1 || intervalPoints > 0) return 'moderate';
  return 'reasonable';
}

interface Overtaker extends Rival {
  readonly end: 'low' | 'high';
  readonly ahead: number;
}

/**
 * The other line furthest ahead of the reading at either end of the sampled interval, with every
 * share moved by the half-width and held inside 0..1. Every EV is linear in the shares, and lines
 * move at different rates, so any of them can overtake, not only the runner-up.
 */
function overtakerOf(
  ranked: readonly ActionCandidate[],
  eligible: readonly ActionCandidate[],
  best: ActionCandidate,
  input: CoachInput,
  split: PotSplit,
  halfWidthPoints: number,
): Overtaker | undefined {
  let found: Overtaker | undefined;
  for (const end of ['low', 'high'] as const) {
    const by = (end === 'low' ? -halfWidthPoints : halfWidthPoints) / 100;
    const shifted: PotSplit = {
      ...split,
      share: (group) => (group.length === 0 ? 1 : Math.min(1, Math.max(0, split.share(group) + by))),
    };
    const reading = valueUnder(best, false, input, shifted);
    for (const row of ranked) {
      if (row.action === best.action) continue;
      const alwaysCalled = !eligible.includes(row);
      const value = valueUnder(row, alwaysCalled, input, shifted);
      const byCallers = alwaysCalled && branchesOf(row, input, shifted).byCallers;
      const ahead = byCallers ? -sameHandsGap(best, row, input, shifted) : value - reading;
      if (ahead > 0 && (found === undefined || ahead > found.ahead)) {
        found = { row, alwaysCalled, byCallers, value, gap: -ahead, end, ahead };
      }
    }
  }
  return found;
}

/** Opens the reason, as the table's own rows read: "Calling is ahead by…". */
const ACTION_GERUND: Readonly<Record<CoachAction, string>> = {
  fold: 'Folding',
  check: 'Checking',
  call: 'Calling',
  bet: 'Betting',
  raise: 'Raising',
};

/** A row as the reading names it: "calling", "raising to 88". */
function lineName(row: ActionCandidate): string {
  if (row.action === 'bet') return `betting ${chips(row.to ?? row.cost)}`;
  if (row.action === 'raise') return `raising to ${chips(row.to ?? row.cost)}`;
  return { fold: 'folding', check: 'checking', call: 'calling' }[row.action];
}

/**
 * The unbroken run of the reading's sizes, by size, that are eligible and within a big blind of it. The
 * calling set narrows in steps, so a middle size can be set aside while a larger one is not, and a run
 * that skipped it would publish a range that includes it. Sizes with one cost put the same chips at
 * risk, the rest coming back uncalled, so only the smallest of them counts.
 */
function defensibleSizes(
  ranked: readonly ActionCandidate[],
  eligible: readonly ActionCandidate[],
  best: ActionCandidate,
  margin: number,
): number[] {
  const sized = ranked
    .filter((row) => row.action === best.action && row.to !== undefined && row.to > 0)
    .sort((left, right) => (left.to ?? 0) - (right.to ?? 0))
    .filter((row, index, rows) => rows.findIndex((other) => other.cost === row.cost) === index);
  const fits = (row: ActionCandidate | undefined) =>
    row !== undefined && eligible.includes(row) && row.ev >= best.ev - margin;
  const start = sized.findIndex((row) => row.cost === best.cost);
  if (start === -1 || !fits(sized[start])) return [];
  let low = start;
  let high = start;
  while (fits(sized[low - 1])) low -= 1;
  while (fits(sized[high + 1])) high += 1;
  return sized.slice(low, high + 1).map((row) => row.to ?? 0);
}

/**
 * The fold rate a bet or raise reading assumes, and which way a different rate moves it. Priced against
 * the hands that continue, the rate is who calls, so the figure with every hand calling is given instead.
 */
function foldRateCaveat(best: ActionCandidate, input: CoachInput, split: PotSplit): string {
  const folds = best.foldEquityAssumed ?? 0;
  const { whenCalled, whenFolded, byAll } = branchesOf(best, input, split);
  if (best.continuingShare !== undefined && best.continuingShare < 1) {
    const size = `${best.action === 'bet' ? 'a bet of' : 'a raise to'} ${chips(best.to ?? best.cost)}`;
    const [all, priced] = [chipsToOne(byAll), chipsToOne(best.ev)];
    return (
      `This assumes ${size} is called by the strongest ${shareOf(best.continuingShare)} of the range ` +
      'on this board, and the rest fold. If every hand called, it would be worth ' +
      `${all === priced ? 'the same' : `${all} units instead of ${priced}`}.`
    );
  }
  // EV is linear in the fold rate, so the sign of folded minus called is the whole direction.
  if (folds === 0) {
    // Nobody can fold less often than never, so the direction is said from the other side.
    const assumed = 'This assumes the line is called every time.';
    if (whenFolded > whenCalled) return `${assumed} An opponent who sometimes folds makes it better.`;
    if (whenFolded < whenCalled) {
      return `${assumed} Here a fold is worth less to you than a call, so an opponent who sometimes folds makes it worse.`;
    }
    return `${assumed} Here a fold and a call are worth the same to you, so how often they fold makes no difference.`;
  }
  const rate = `${percent(folds)} of the time`;
  const assumed =
    split.allIn.length === 0
      ? `This assumes the line wins uncontested ${rate}.`
      : `This assumes everyone who can still fold does so ${rate}.`;
  if (whenFolded > whenCalled) return `${assumed} An opponent who folds less often makes it worse.`;
  if (whenFolded < whenCalled) {
    return `${assumed} Here a fold is worth less to you than a call, so an opponent who folds more often makes it worse.`;
  }
  return `${assumed} Here a fold and a call are worth the same to you, so how often they fold makes no difference.`;
}

/** What a call or fold reading leaves out about the seats still to act. */
function seatsBehindNotes(
  action: CoachAction,
  toCall: number,
  behind: CallIfTheyCall | null,
  heroEquity: number,
): string[] {
  if (behind === null) return [];
  if (action === 'call') {
    return [
      `A raise from anyone still to act is not modelled. A call that is raised and then folded loses the ${chips(toCall)} it put in.`,
    ];
  }
  if (action !== 'fold' || behind.ev <= 0) return [];
  return [
    `If ${yetToMatch(behind)} ${behind.seats === 1 ? 'calls' : 'call'} too, a call needs only ` +
      `${percent(behind.breakEvenEquity)}, which your ${percent(heroEquity)} clears. A raise behind you ` +
      'would cut the other way.',
  ];
}

/**
 * "N of your M outs" is false when `refusal` is set, because there are no outs (see `outs.ts`). On the
 * turn the card counted is the river, so a dirty one is beaten or tied on it rather than by a later card.
 */
function dirtyOutsCaveat(outs: OutsResult, street: Street): string {
  const dirty = outs.dirtyCount;
  const one = dirty === 1;
  if (outs.refusal === null) {
    if (outs.cleanCount === 0) {
      if (one) return 'Your one out is dirty. It improves you but does not make you safe.';
      const all = dirty === 2 ? 'Both your outs are' : `All ${dirty} of your outs are`;
      return `${all} dirty. They improve you but do not make you safe.`;
    }
    const counting = outs.totalOuts === 2 ? 'both' : `all ${outs.totalOuts}`;
    return `${dirty} of your ${outs.totalOuts} outs ${one ? 'is' : 'are'} dirty, so counting ${counting} overstates your chances.`;
  }
  const cards =
    outs.cleanCount > 0
      ? `${dirty} of the ${outs.cleanCount + dirty} cards that make you the favourite ${one ? 'leaves' : 'leave'}`
      : one
        ? 'The one card after which you are the favourite leaves'
        : `${dirty === 2 ? 'Both' : `All ${dirty}`} cards after which you are the favourite leave`;
  const why =
    street === 'turn'
      ? `On ${one ? 'it' : 'each of them'}, a hand they can hold beats or ties you.`
      : `After ${one ? 'it' : 'each of them'}, a hand they can hold can still beat or tie you by the river.`;
  return `${cards} a way to lose or split. ${why}`;
}

/**
 * Picks the highest-EV candidate that is ahead without the assumed fold rate, then weakens the claim
 * when the margin is small against a big blind or a wide equity interval could close it. It may never
 * conclude fold while checking is free, and asserts so.
 */
function buildSuggestion(
  candidates: readonly ActionCandidate[],
  input: CoachInput,
  equitySummary: EquitySummary,
  outs: OutsResult | null,
  split: PotSplit,
  behind: CallIfTheyCall | null,
  bettingCanFollow: boolean,
): CoachSuggestion {
  const ranked = [...candidates].sort(byExpectedValue);
  const top = ranked[0];
  if (top === undefined) throw new CoachError('no candidate actions were produced');
  // The rows the Lab's verdict measures a fold against, plus any bet or raise that beats them even
  // when always called. The fold rate is an input, so a line ahead only because of it is not a reading.
  // A size the whole range calls carries no fold rate and is still a bet, so it is not the bar: a bet
  // priced against part of the range has to beat the best check or call when called, as before.
  const measured = candidates.filter((c) => !restsOnAssumedFoldEquity(c) && c.continuingShare === undefined);
  const measuredBest = Math.max(0, ...measured.map((c) => c.ev));
  const setAsideBy = new Map<ActionCandidate, SetAside>();
  for (const c of ranked) {
    const why = setAsideFor(c, input, split, measuredBest);
    if (why !== null) setAsideBy.set(c, why);
  }
  const eligible = ranked.filter((c) => !setAsideBy.has(c));
  const best = eligible[0] ?? top;
  const rival = rivalOf(ranked, eligible, best, input, split);
  const rivalName = nameOfRival(rival);

  if (input.toCall === 0) {
    const foldRank = ranked.findIndex((candidate) => candidate.action === 'fold');
    const checkRank = ranked.findIndex((candidate) => candidate.action === 'check');
    if (foldRank !== -1 && checkRank !== -1 && foldRank < checkRank) {
      throw new CoachError(
        'internal: fold was ranked above check with nothing to call. Checking is free and keeps the ' +
          'hand, so it can never be worse than folding; a ranking that says otherwise is a defect in ' +
          'the EV of one of them, not a close decision.',
      );
    }
  }

  // Like for like: a rival priced against the hands that call it is measured against those hands only.
  const margin = rival?.gap ?? Number.POSITIVE_INFINITY;
  const marginInBigBlinds = margin / input.bigBlind;
  const cappedAhead = cappedAheadOf(best, rival, margin, setAsideBy);
  const intervalPoints = equitySummary.confidenceHalfWidthPoints ?? 0;

  assertRepriced(candidates, input, split);
  const overtaker = overtakerOf(ranked, eligible, best, input, split, intervalPoints);
  const smallMargin = isNearTie(margin, input.bigBlind);
  let confidence = confidenceFor(marginInBigBlinds, overtaker === undefined ? 0 : intervalPoints);
  // The call row is the least a call is worth if nobody raises, so a fold it loses only there is open.
  const openBehind = best.action === 'fold' && behind !== null && behind.ev > 0 ? behind : null;
  if (openBehind !== null) confidence = 'low';
  const level = betLevelOf(input);
  const othersMayCall =
    behind === null &&
    input.opponentStacks.some((seat) => seat.behind > 0 && seat.committedThisStreet < level);

  const sameActionSizes = defensibleSizes(ranked, eligible, best, input.bigBlind);

  const whatWouldChangeIt: string[] = [];
  if (best.action === 'call' || best.action === 'fold') {
    whatWouldChangeIt.push('A wider opponent range would raise your equity and can flip a fold into a call.');
    whatWouldChangeIt.push('A narrower, stronger range does the opposite.');
  }
  if (best.action === 'check') {
    whatWouldChangeIt.push(
      'No opponent range can make folding better than checking, which is free and keeps the hand. The range only changes whether betting beats checking.',
    );
  }
  if (best.action === 'bet' || best.action === 'raise') {
    whatWouldChangeIt.push(foldRateCaveat(best, input, split));
    whatWouldChangeIt.push('Being raised is not modelled here, so treat the figure as optimistic.');
  }
  if (outs !== null && outs.dirtyCount > 0) whatWouldChangeIt.push(dirtyOutsCaveat(outs, input.street));
  if (equitySummary.method === 'monte-carlo') {
    whatWouldChangeIt.push(
      `The equity figure is sampled, ±${intervalPoints.toFixed(2)} points at 95% confidence. A close decision could sit either side of that.`,
    );
  }
  whatWouldChangeIt.push(...seatsBehindNotes(best.action, input.toCall, behind, equitySummary.heroEquity));
  whatWouldChangeIt.push(...closeGapNotes(margin, input.bigBlind, rivalName, cappedAhead));
  const weakHand = isWeakPreflopCall(best.action, input, bettingCanFollow);
  if (weakHand) whatWouldChangeIt.push(WEAK_HAND_CAUTION);
  if (whatWouldChangeIt.length === 0) {
    whatWouldChangeIt.push('A different assumption about the opponent range would change the numbers.');
  }

  // Never a bet, even one every hand calls: "worth more than betting 60" says nothing about a bet of 40.
  const barRow = ranked.find((c) => c.action !== 'bet' && c.action !== 'raise');
  const bar = barRow === undefined ? null : { name: lineName(barRow), ev: barRow.ev };
  const plainCase = plainCaseOf(
    {
      best,
      rival,
      sizes: sameActionSizes,
      bar,
      weakHand,
      openBehind,
      othersMayCall,
      overtaker: intervalPoints > 0 ? overtaker : undefined,
    },
    ranked,
    input,
    equitySummary,
    split,
  );

  // In units, to match every figure beside it on the panel. The plain line is read first, so the reason
  // does not repeat it. The fold-rate note, when there is one, says why a higher row is not the reading.
  const actionWord = ACTION_GERUND[best.action];
  const setAside = best.action === top.action ? '' : foldRateNote(top, best, input, split);
  const ahead = `${actionWord} is ahead by ${chipsToOne(margin)} units over ${rivalName}.`;
  const byMargin = (): string => {
    if (margin < 0 && rival?.byCallers === true) return sameHandsBehind(best, rival, -margin, measuredBest);
    if (plainCase.kind === 'players-behind') return ahead;
    if (plainCase.kind === 'near-tie') return 'The gap is under a quarter of a big blind.';
    if (smallMargin) {
      const gap = `${actionWord} is ahead of ${rivalName} by ${onlyUnits(margin)}.`;
      return plainCase.kind === 'weak-hand' ? `${gap} ${nearTie(rival)}` : gap;
    }
    if (intervalPoints === 0 || overtaker === undefined) return ahead;
    return (
      `${ahead} At the ${overtaker.end} end of your share, ±${intervalPoints.toFixed(2)} points, ` +
      `${nameOfRival(overtaker)} is ahead by ${chipsToOne(overtaker.ahead)} units.`
    );
  };
  const reason =
    (cappedAhead ?? byMargin()) +
    (bar === null ? '' : aheadOfCallersNote(best, bar, input, split)) +
    (setAside === '' ? readsCloserNote(ranked, best, rival, input, split) : setAside) +
    abovePotNote(ranked, best, setAsideBy, input);

  return {
    action: best.action,
    ...(sameActionSizes.length > 0
      ? { sizeRange: { min: Math.min(...sameActionSizes), max: Math.max(...sameActionSizes) } }
      : {}),
    confidence: weakHand ? 'low' : confidence,
    plain: plainLineFor(plainCase),
    reason,
    whatWouldChangeIt,
  };
}

/**
 * A preflop call can be ahead on price with any two cards, because the share counts five free cards. So a
 * hand the starting guide plays at no table says so, and claims no more than low confidence.
 */
function isWeakPreflopCall(action: CoachAction, input: CoachInput, bettingCanFollow: boolean): boolean {
  if (input.street !== 'preflop' || action !== 'call' || !bettingCanFollow) return false;
  const level = betLevelOf(input);
  // Without an opponent who has units left after the call, there is no later bet to fold to.
  if (!input.opponentStacks.some((seat) => seat.behind > Math.max(0, level - seat.committedThisStreet))) {
    return false;
  }
  return startingHandPercent(input.heroCards) > guidePlaysPercent(0, 1);
}

const WEAK_HAND_CAUTION = 'A weak hand often folds to a later bet, so it wins less than this share suggests.';

/** The starting guide's reading. A raise is offered at the bar's own sizes, and only where it is priced. */
function guideReading(
  guide: StartingGuide,
  input: CoachInput,
  candidates: readonly ActionCandidate[],
): CoachSuggestion {
  const context = sizingContextFor(input);
  const sizeOf = (id: 'half' | 'pot'): number => {
    const preset = TABLE_SIZING_PRESETS.find((entry) => entry.id === id);
    if (preset === undefined) throw new CoachError(`internal: the bar has no ${id} size`);
    return presetTo(preset, context);
  };
  const canRaise = candidates.some((row) => row.action === 'raise');
  return guideSuggestion(guide, {
    callTo: betLevelOf(input),
    raiseSizes: canRaise ? { min: sizeOf('half'), max: sizeOf('pot') } : null,
    canWinAtOnce: input.opponentStacks.every((opponent) => opponent.behind > 0),
  });
}

/** What the reading was chosen on, as the plain line needs it. */
interface ChosenOn {
  readonly best: ActionCandidate;
  readonly rival: Rival | undefined;
  /** Every defensible size, as street totals. */
  readonly sizes: readonly number[];
  /** The choice worth the most with no bet or raise in it, or null where the table offers none. */
  readonly bar: { readonly name: string; readonly ev: number } | null;
  readonly weakHand: boolean;
  readonly openBehind: CallIfTheyCall | null;
  /** A seat still owes the bet, and `callIfTheyCall` could not price a pot with its units in. */
  readonly othersMayCall: boolean;
  /** Set only where the sampling error is wide enough for another choice to pass the reading. */
  readonly overtaker: Overtaker | undefined;
}

/**
 * The case the plain line is written for, first match wins. A case that needs its own words comes before
 * the general one, because "you win too rarely" is false of split pots and "almost the same" of a rival ahead.
 */
function plainCaseOf(
  chosen: ChosenOn,
  ranked: readonly ActionCandidate[],
  input: CoachInput,
  equitySummary: EquitySummary,
  split: PotSplit,
): PlainCase {
  const { best, rival, bar } = chosen;
  const own = best.to ?? best.cost;
  const sizes = { min: Math.min(own, ...chosen.sizes), max: Math.max(own, ...chosen.sizes) };
  const opens = plainAction(best.action, best.allIn === true, sizes);
  if (chosen.weakHand && chosen.overtaker === undefined) return { kind: 'weak-hand' };
  if (chosen.openBehind !== null) {
    return { kind: 'players-behind', who: yetToMatch(chosen.openBehind), seats: chosen.openBehind.seats };
  }
  if (rival !== undefined && rival.gap < 0) {
    return { kind: 'depends-on-callers', opens, rival: lineName(rival.row) };
  }
  // Giving up the hand is not close to a free check, however little the hand is worth.
  const freeCheck = best.action === 'check' && rival?.row.action === 'fold';
  if (rival !== undefined && isNearTie(rival.gap, input.bigBlind) && !freeCheck) {
    const { action } = rival.row;
    return {
      kind: 'near-tie',
      best: lineName(best),
      rival: lineName(rival.row),
      ...(rival.alwaysCalled && (action === 'bet' || action === 'raise')
        ? { called: { by: rival.byCallers ? 'callers' : 'anyone', action } }
        : {}),
      gap: gapUnits(rival.gap),
    };
  }
  if (chosen.overtaker !== undefined) {
    return { kind: 'sampled', opens, rival: lineName(chosen.overtaker.row) };
  }
  const priced = ranked.find((row) => row.action === 'call');
  if (bar === null || (best.action === 'fold' && priced === undefined)) {
    return { kind: 'nothing-to-compare', opens };
  }
  if (priced !== undefined && (best.action === 'fold' || best.action === 'call')) {
    // The call row publishes no share where the middle is several pots, each with its own.
    const layered = priced.potShareIfCalled === undefined;
    const wins = equitySummary.perPlayer[0]?.win ?? 0;
    if (best.action === 'fold') {
      const mostlySplits = equitySummary.heroEquity > 2 * wins;
      return {
        kind: 'fold',
        cost: priced.cost,
        onAverage: layered || mostlySplits,
        othersMayCall: chosen.othersMayCall,
      };
    }
    const needed = priced.cost / (input.contestablePot + priced.cost);
    return { kind: 'call', opens, cost: priced.cost, onAverage: layered || wins < needed };
  }
  const sized = ranked.filter((row) => row.action === 'bet' || row.action === 'raise');
  if (best.action === 'check') {
    const other = sized[0]?.action;
    return {
      kind: 'check',
      other: other === 'bet' || other === 'raise' ? other : null,
      otherIsAhead: sized.some((row) => row.ev > best.ev),
    };
  }
  const whenCalled = sized
    .filter(({ to }) => to !== undefined && sizes.min <= to && to <= sizes.max)
    .map((row) => branchesOf(row, input, split).calledAtWorst);
  // As the reason prints the same gap: under 0.05 units is "no less than", not "more than".
  return { kind: 'sized', opens, bar: bar.name, more: Math.min(...whenCalled) - bar.ev >= 0.05 };
}

function isNearTie(gap: number, bigBlind: number): boolean {
  return gap / bigBlind < 0.25;
}

/** A tie measured against the hands that call holds only against them, so it says so. */
function nearTie(rival: { readonly byCallers?: boolean } | undefined): string {
  const against = rival?.byCallers === true ? ' against those hands' : '';
  return `That is a near tie${against}, under a quarter of a big blind.`;
}

/** Each limitation is a thing not counted, read after "Not counted:", so none is a sentence of its own. */
function buildUncertainty(
  result: EquityResult,
  input: CoachInput,
  outs: OutsResult | null,
  behind: CallIfTheyCall | null,
  bettingCanFollow: boolean,
): UncertaintyNote {
  // The method and the interval are said once, here and in the line under it, not in each limitation.
  const limitations: string[] = [];
  if (bettingCanFollow && input.street !== 'river') {
    limitations.push('Betting on later rounds, and what you could win or lose there.');
  }
  limitations.push(
    input.opponents.every((opponent) => opponent.range.combos.length === 1)
      ? `Any hand other than the one ${input.opponents.length === 1 ? 'the opponent is' : 'each opponent is'} assumed to hold.`
      : 'How opponents really play: every hand they could hold counts the same.',
  );
  if (input.opponents.length > 1) {
    if (behind !== null)
      limitations.push(`A raise from ${yetToMatch(behind)}, which could cost the whole call.`);
    limitations.push('Folds before the showdown: your share assumes every opponent stays.');
  }
  if (outs !== null) {
    if (outs.refusal !== null) {
      limitations.push('Outs, because your hand is already ahead.');
    }
    limitations.push('Other cut-offs for clean and dirty, which the Coach chose.');
  }

  const count = result.trials.toLocaleString('en-US');
  const summary =
    result.method === 'exact-enumeration'
      ? `An exact count over ${enumeratedOver(input)}: ${count} ${result.trials === 1 ? 'showdown' : 'showdowns'}.`
      : `An estimate from ${count} random deals.`;

  return {
    method: result.method,
    summary,
    confidenceInterval:
      result.confidence === null
        ? null
        : { level: result.confidence.level, halfWidthPoints: result.confidence.halfWidthPoints },
    limitations,
  };
}

/** What an exact count runs over: every opponent hand, times every board still to come before the river. */
function enumeratedOver(input: CoachInput): string {
  const hands = input.opponents.length === 1 ? 'the opponent range' : 'the opponent ranges';
  return input.street === 'river' ? hands : `${hands} and every board to come`;
}

/** `computeOuts` at its default bars, where an out is a card above an even chance that raises equity. */
const OUT_MEANS = 'An out is a card that makes a hand not yet ahead the favourite, or more of one.';

/** Why the rule of 2 and 4 is missing, naming which part of "a draw with clean outs to come" failed. */
function refusalNote(refusal: RuleOfThumbRefusal | null, cardsToCome: 1 | 2 | null): string | null {
  if (refusal === null) return null;
  switch (refusal.kind) {
    case 'no-cards-to-come':
      return null; // No draw and no outs section, so nothing to explain.
    case 'already-ahead':
      return (
        'No rule-of-2-and-4 figure here: your hand is already ahead on this board, so it has no outs to ' +
        `count. ${OUT_MEANS}`
      );
    case 'no-clean-outs':
      if (refusal.dirty === 0) {
        return 'No rule-of-2-and-4 figure here: no card that can come is an out, so there are no outs to count.';
      }
      return (
        `No rule-of-2-and-4 figure here: ${refusal.dirty === 1 ? 'your one out is not clean' : refusal.dirty === 2 ? 'neither of your 2 outs is clean' : `none of your ${refusal.dirty} outs is clean`}. ` +
        'The shortcut counts clean outs only. A dirty out can improve you and still lose or split, so ' +
        `multiplying it by ${cardsToCome === 1 ? 2 : 4} prices a win you may not get.`
      );
    case 'not-a-probability':
      return (
        `No rule-of-2-and-4 figure here: ${refusal.cleanOuts} clean outs is more than the ` +
        `${refusal.ceiling} the shortcut can handle. Multiplying would give more than 100%, which is not a ` +
        'probability.'
      );
    default:
      return null;
  }
}

// With `refusal` set the counts are not outs (see `outs.ts`), and with no clean card there is nothing to
// split. On the turn the card counted is the river, so a dirty one is beaten or tied on it, not later.
function outsNotes(outs: OutsResult, street: Street): string[] {
  if (outs.dirtyCount === 0) return [];
  const turn = street === 'turn';
  const one = outs.dirtyCount === 1;
  const improves = turn
    ? 'A card that improves you does not always win the hand. The next card is the river, and on a dirty one a hand they can hold still beats or ties you.'
    : 'A card that improves you does not always win the hand. After a dirty one, a hand they can hold can still beat or tie you by the river.';
  if (outs.refusal !== null) {
    if (outs.cleanCount > 0) {
      const ahead = 'Your hand is already ahead, so these are the cards after which you are the favourite';
      const dirtyOnes = turn
        ? `On ${one ? 'the dirty one' : `each of the ${outs.dirtyCount} dirty ones`}, a hand they can hold beats or ties you.`
        : `${one ? 'After the dirty one' : `After each of the ${outs.dirtyCount} dirty ones`}, a hand they can hold can still beat or tie you by the river.`;
      return [
        `The split is ${outs.cleanCount} clean and ${outs.dirtyCount} dirty, but neither is a number of outs. ${ahead}. ${dirtyOnes}`,
      ];
    }
    const all = outs.dirtyCount === 2 ? 'Both cards' : `All ${outs.dirtyCount} cards`;
    const keeps = turn
      ? `On ${one ? 'it' : 'each'}, a hand they can hold beats or ties you.`
      : `${one ? 'After it' : 'After each'}, a hand they can hold can still beat or tie you by the river.`;
    const live = turn
      ? 'Whatever the river is, a hand they can hold beats or ties you on it.'
      : 'Every card that can come leaves them a way to beat or tie you.';
    return [
      `${one ? 'The one card after which you are the favourite is' : `${all} after which you are the favourite are`} dirty. ${one ? 'It is not an out' : 'They are not outs'}, since your hand is already ahead. ${keeps}`,
      `${one ? 'That card is not clean' : 'Not one of those cards is clean'}. ${live} Being the favourite is not the same as being safe.`,
    ];
  }
  if (outs.cleanCount > 0) {
    return [
      `Your ${outs.totalOuts} outs split into ${outs.cleanCount} clean and ${outs.dirtyCount} dirty. ${improves}`,
    ];
  }
  const [all, none] =
    outs.dirtyCount === 2
      ? ['Both your outs are', 'Neither']
      : [`All ${outs.dirtyCount} of your outs are`, 'None'];
  const costs = 'you can hit and still lose or split.';
  return [
    `${one ? 'Your one out is' : all} dirty. ${improves}`,
    `${one ? 'That out is not clean' : `${none} of these outs is clean`}, so ${costs}`,
  ];
}

function buildTeachingNotes(
  input: CoachInput,
  potOddsSummary: PotOddsSummary,
  equitySummary: EquitySummary,
  outs: OutsResult | null,
  stacks: StackContext,
  cardsToCome: 1 | 2 | null,
  heroCallIsAllIn: boolean,
  guided: boolean,
): string[] {
  const notes: string[] = [];

  // `oddsRatio !== null` keeps a future caller from rendering "Infinity to 1" at a learner.
  if (input.toCall > 0 && potOddsSummary.oddsRatio !== null) {
    // Ratio and pot come from one summary, so an all-in-for-less hero is priced on the pot they can win.
    const beyondReach = input.pot - input.contestablePot;
    // Only where the pots differ, so ordinary spots carry no qualification.
    const againstWhat = beyondReach > 0 ? ` on the ${chips(potOddsSummary.pot)} you can win` : '';
    // Separate pots have no single break-even share, and the price section already says so.
    if (potOddsSummary.splitAcrossPots !== true)
      notes.push(
        `The pot is laying you ${potOddsSummary.oddsRatio.toFixed(1)} to 1${againstWhat}, so you need ${(potOddsSummary.breakEvenEquity * 100).toFixed(1)}% to break even on a call. That number depends only on the price, not on your cards.`,
      );
    if (beyondReach > 0) {
      const goesTo =
        outOfReachOf(input) === 'uncalled'
          ? 'the part of the bet you cannot match, which goes back to the bettor'
          : 'a side pot you are not in';
      notes.push(
        `Do not price this against the ${chips(input.pot)} you can see. You are all in for less than ` +
          `the bet, so ${chips(beyondReach)} of the middle is out of your reach. It is ${goesTo}. ` +
          'Being short changes your price, not just what you can lose.',
      );
    }
  }
  if (outs !== null) notes.push(...outsNotes(outs, input.street));
  const ruleOfThumb = equitySummary.ruleOfThumb;
  if (ruleOfThumb !== null && outs !== null) {
    const sign = ruleOfThumb.errorPoints >= 0 ? 'over' : 'under';
    notes.push(
      // `estimate` is a fraction, multiplied here exactly once.
      `The rule of 2 and 4 gives ${(ruleOfThumb.estimate * 100).toFixed(0)}% for your ` +
        `${outs.cleanCount === 1 ? 'one clean out' : `${outs.cleanCount} clean outs`}, ` +
        `${Math.abs(ruleOfThumb.errorPoints).toFixed(1)} points ${sign} the exact chance of hitting ` +
        `${outs.cleanCount === 1 ? 'it' : 'one of them'}. Your equity is ` +
        `${(equitySummary.heroEquity * 100).toFixed(1)}%, a different question: hitting is not winning.` +
        // The exact figure the outs note uses, so a sampled share near 50% cannot contradict it.
        (outs.equityNow > 0.5 ? ` You are ${standingPhraseOf(outs)}, but the favourite.` : ''),
    );
  } else {
    const refusal = ruleOfThumbRefusalFor(outs, cardsToCome);
    const withheld = refusalNote(refusal, cardsToCome);
    if (withheld !== null) notes.push(withheld);
  }
  // Both notes describe betting still to come, which an all-in call leaves none of.
  const bettingToCome = stacks.effectiveStack > 0 && !heroCallIsAllIn;
  const sprBand = sprBandFor(stacks.spr);
  if (bettingToCome && sprBand === 'very-low') {
    notes.push(
      `At an SPR of ${stacks.spr.toFixed(sprPlaces(stacks.spr, 1))} the stacks are shallow enough that one more bet commits them. So the decision is effectively made now.`,
    );
  } else if (bettingToCome && sprBand === 'low') {
    notes.push(
      `At an SPR of ${stacks.spr.toFixed(sprPlaces(stacks.spr, 1))} the stacks are shallow enough that a called pot-sized bet leaves less behind than the pot will then hold. So the decision to commit is effectively made now.`,
    );
  } else if (bettingToCome && stacks.spr > 10 && input.street !== 'river') {
    // On the river no card is left to improve a hand.
    notes.push(
      `At an SPR of ${stacks.spr.toFixed(sprPlaces(stacks.spr, 1))} there is a lot of money left behind. Hands that can keep improving are worth more than they look now.`,
    );
  }
  // Keyed to hero's equity under 50%, the only case where a profitable call loses more often than it
  // wins. Keyed to `equitySurplus > 0` alone, it was false on 15 of the 23 Lab scenarios it fired on.
  if (
    !guided && // The guide sets no share against the price.
    potOddsSummary.equitySurplus > 0 &&
    potOddsSummary.toCall > 0 &&
    potOddsSummary.splitAcrossPots !== true &&
    equitySummary.heroEquity < 0.5
  ) {
    notes.push(
      'A profitable call can still lose more often than it wins: you are under 50%, but the price asks for less. Losing this hand would not make the call wrong.',
    );
  }
  return notes;
}

/** Assembles the full report. This is the only function the API and the UI need. */
export function buildCoachReport(input: CoachInput): CoachReport {
  validate(input);

  // `exactRange`, not a range literal. The literal that sat here left `classes` empty, hard-coded 1326
  // and kept the caller's card order. `validate` has already checked the two cards.
  const heroRange: ParsedRange = exactRange(input.heroCards);

  const spec: EquitySpec = {
    players: [
      { label: 'you', range: heroRange },
      ...input.opponents.map((opponent) => ({ label: opponent.label, range: opponent.range })),
    ],
    board: input.board,
    contests: contestsFor(input),
  };

  const equityResult = equity(spec, {
    ...(input.samples === undefined ? {} : { samples: input.samples }),
    ...(input.seed === undefined ? {} : { seed: input.seed }),
  });
  const hero = equityResult.players[0];
  if (hero === undefined) throw new CoachError('equity result has no hero');

  // Outs only make sense with cards still to come and a single opponent to be ahead of.
  const cardsToCome: 1 | 2 | null = input.street === 'flop' ? 2 : input.street === 'turn' ? 1 : null;
  let outs: OutsResult | null = null;
  const firstOpponent = input.opponents[0];
  if (cardsToCome !== null && input.opponents.length === 1 && firstOpponent !== undefined) {
    outs = computeOuts({
      heroCards: input.heroCards,
      board: input.board,
      opponent: firstOpponent.range,
      ...(firstOpponent.rangeName === undefined ? {} : { opponentName: firstOpponent.rangeName }),
    });
  }

  const equitySummary = buildEquitySummary(equityResult, outs, cardsToCome);
  const split = potSplitOf(input, equityResult, hero.equity);
  const behind = callIfTheyCall(input, hero.equity, split);
  const cappedCall = Math.min(input.toCall, input.heroStack);
  const outOfReach = outOfReachOf(input);
  // First, because a price is not set against hero's share where the guide reads the spot.
  const guide = input.preflopGuide === true ? startingGuideFor(input) : null;
  // Priced as the call row is, at what the stack can put in.
  const potOddsSummary = buildPotOddsSummary(
    input.pot,
    input.contestablePot,
    cappedCall,
    hero.equity,
    input.toCall > 0 && layeredShowdown('call', split, input, cappedCall) !== null,
    behind,
    outOfReach,
    guide !== null,
  );
  const neverFolds = input.wholeRangeContinues === true;
  const foldEquity = input.assumedFoldEquity ?? (neverFolds ? 0 : DEFAULT_ASSUMED_FOLD_EQUITY);
  const candidates = buildCandidates(input, hero.equity, foldEquity, split);
  const heroCallIsAllIn = callIsAllIn(candidates);
  const stackContext = buildStackContext(input, heroCallIsAllIn);
  const bettingCanFollow = stackContext.effectiveStack > 0 && !heroCallIsAllIn;
  const suggestion =
    guide === null
      ? buildSuggestion(candidates, input, equitySummary, outs, split, behind, bettingCanFollow)
      : guideReading(guide, input, candidates);
  const uncertainty = buildUncertainty(equityResult, input, outs, behind, bettingCanFollow);

  // The Coach's own list, not the equity calculator's: the method is stated under "How certain is
  // this?", and a range shared by several seats is stated once.
  const assumptions = [
    ...(guide === null ? [] : guideAssumptions(guide)),
    'Your share assumes no more betting before the showdown.',
    `You hold exactly ${heroRange.notation}.`,
    ...rangeAssumptions(input),
  ];
  const worked: string[] = [];
  if (candidates.some((candidate) => candidate.action === 'bet' || candidate.action === 'raise')) {
    const rate = `${(foldEquity * 100).toFixed(0)}% of the time`;
    assumptions.push(
      neverFolds
        ? split.live.length > 1
          ? 'Bet and raise figures assume nobody folds, but count the units of one caller only.'
          : 'Bet and raise figures assume every bet is called, as this spot says.'
        : candidates.some((candidate) => candidate.continuingShare !== undefined)
          ? continuingAssumption(candidates)
          : (split.allIn.length > 0
              ? `Bet and raise figures assume everyone who can fold does so ${rate}. ${allInClause(split)}, so that pot still goes to a showdown.`
              : `Bet and raise figures assume everyone else folds to them ${rate}.`) +
            ` That is a guess, not a measurement. ${SCENARIO_LAB_POINTER}`,
    );
    worked.push(halfPotBreakEven(input, candidates, split));
  }
  assumptions.push('Folding counts as zero: units already in the pot are gone either way.');

  if (assumptions.length === 0) {
    // Unreachable, but an empty list would present every figure as unconditional fact.
    throw new CoachError('a Coach report must never be produced without assumptions');
  }

  return {
    street: input.street,
    potTotal: input.pot,
    ...(outOfReach === undefined ? {} : { outOfReach }),
    toCall: input.toCall,
    outs: buildOutsBreakdown(outs),
    equity: equitySummary,
    potOdds: potOddsSummary,
    candidates,
    suggestion,
    stackContext,
    assumptions,
    uncertainty,
    teachingNotes: [
      ...buildTeachingNotes(
        input,
        potOddsSummary,
        equitySummary,
        outs,
        stackContext,
        cardsToCome,
        heroCallIsAllIn,
        guide !== null,
      ),
      ...worked,
    ],
  };
}

/** Read by `apps/bot`, which has no Scenario Lab and swaps this sentence for its own. */
export const SCENARIO_LAB_POINTER = 'You can change it in the Scenario Lab.';

function namesList(labels: readonly string[]): string {
  const named = labels.map(capitalised);
  return named.length === 1 ? (named[0] ?? '') : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`;
}

/** One line per distinct range, naming every seat that holds it, so six-handed play states it once. */
function rangeAssumptions(input: CoachInput): string[] {
  const groups = new Map<string, { labels: string[]; range: ParsedRange; name: string | undefined }>();
  for (const opponent of input.opponents) {
    const key = `${opponent.rangeName ?? ''}\u0000${opponent.range.notation}\u0000${opponent.range.combos.length}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { labels: [opponent.label], range: opponent.range, name: opponent.rangeName });
    } else group.labels.push(opponent.label);
  }
  const alone = groups.size === 1;
  return [...groups.values()].map(({ labels, range, name }) => {
    const who = namesList(labels);
    const several = labels.length > 1;
    if (range.combos.length === 1)
      return `${who} ${several ? 'each hold' : 'holds'} exactly ${range.notation}.`;
    // Combinations, not hands: AK is 16 of them, the difference the lessons teach.
    const combos = `one of ${chips(range.combos.length)} two-card combinations`;
    // A seat labelled by its range's name is counted, not named, so the name is not said twice.
    if (name !== undefined && labels.every((label) => label === name)) {
      const subject = several
        ? `${labels.length} opponents each hold`
        : alone
          ? 'The opponent holds'
          : 'One opponent holds';
      return `${subject} ${combos} from ${name}, each equally likely: ${range.notation}.`;
    }
    const hold = `${who} ${several ? 'each hold' : 'holds'} ${combos}`;
    return name === undefined
      ? `${hold}, each equally likely: ${range.notation}.`
      : `${hold} from ${name}, each equally likely.`;
  });
}

/** What the rows priced against the hands that continue assume, said so that it holds when none of them folds. */
function continuingAssumption(candidates: readonly ActionCandidate[]): string {
  return candidates.some((candidate) => restsOnAssumedFoldEquity(candidate))
    ? 'Bet and raise figures assume only the strongest hands on this board call, and more fold to bigger bets. That is a guess, not a measurement.'
    : 'Bet and raise figures assume every hand calls every size here, so none rests on a fold. That is a guess, not a measurement.';
}

/**
 * The break-even fold rate of the size the ½-pot button sends, read off its priced row so it inherits
 * the call inside a raise and the cap at what can be called.
 */
function halfPotBreakEven(
  input: CoachInput,
  candidates: readonly ActionCandidate[],
  split: PotSplit,
): string {
  const half = TABLE_SIZING_PRESETS.find((preset) => preset.id === 'half');
  const to = half === undefined ? undefined : presetTo(half, sizingContextFor(input));
  const row = candidates.find(
    (candidate) => candidate.to === to && candidate.foldEquityAssumed !== undefined,
  );
  if (row === undefined) throw new CoachError(`internal: the ½-pot size ${to} has no priced row`);
  const { whenCalled, whenFolded } = branchesOf(row, input, split);
  const breakEven = breakEvenFoldRate(whenFolded, whenCalled);
  const sized = row.action === 'bet' ? `bet of ${sizeOf(row)}` : `raise to ${sizeOf(row)}`;
  // A capped size is not half the pot, so it is named as the all-in it is.
  const line =
    row.allIn === true
      ? `The ½-pot button puts you all in here, a ${sized}, which risks ${chips(row.cost)}`
      : `The ½-pot ${sized} risks ${chips(row.cost)}`;
  const layered = split.allIn.length > 0;
  const size = layered
    ? `${line}. ${allInClause(split)}, so everyone else folding is worth ${chips(whenFolded)} to you, not the ${chips(input.contestablePot)} in the middle.`
    : `${line} to win ${chips(input.contestablePot)}.`;
  // "Needs 0%" and "needs 100%" both read as mistakes, so each degenerate case says what it means.
  switch (breakEven.kind) {
    case 'always':
      return `${size} It is already break-even or better when called, so it does not need ${layered ? 'anyone to fold' : 'to win uncontested'} at all.`;
    case 'never':
      return `${size} It cannot break even however often they fold: it loses whether called or not.`;
    case 'at-most':
      return `${size} It breaks even when called, but a fold is worth less to you than a call. So it stops breaking even once everyone who can fold does so more than ${percentOfTime(breakEven.rate)}.`;
    case 'at-least': {
      if (layered) {
        return `${size} To break even everyone who can fold would need to fold ${percentOfTime(breakEven.rate)}.`;
      }
      // The lesson's bet / (pot + bet) is this line at zero equity, so a learner can reconcile the two.
      const lesson = `${chips(row.cost)} / (${chips(input.contestablePot)} + ${chips(row.cost)})`;
      const share = row.potShareIfCalled ?? split.share(split.live);
      const needs = `${size} To break even it would need to win uncontested ${percentOfTime(breakEven.rate)}`;
      if (share === 0) return `${needs}: with no equity when called, that is ${lesson}.`;
      const bluff = row.cost / (input.contestablePot + row.cost);
      return (
        `${needs}, counting your ${percent(share)} equity when called. With no equity when called, it ` +
        `would need ${lesson} = ${(bluff * 100).toFixed(0)}%.`
      );
    }
  }
}

function percentOfTime(rate: number): string {
  return `${(rate * 100).toFixed(0)}% of the time`;
}

function onlyUnits(margin: number): string {
  return `${Math.abs(margin) < 0.05 ? '' : 'only '}${gapUnits(margin)}`;
}

/** A small gap in units, said as under 0.05 where one decimal would print it as nothing at all. */
function gapUnits(margin: number): string {
  return Math.abs(margin) < 0.05 ? 'under 0.05 units' : `${chipsToOne(margin)} units`;
}

/** Whole percents, except where that would round part of the range to all of it or none. */
function shareOf(share: number): string {
  const whole = (share * 100).toFixed(0);
  return (whole === '100' || whole === '0') && share > 0 && share < 1 ? percent(share) : `${whole}%`;
}

/** A compact summary for logs and hand-review lists. Never shown as the whole story. */
export function summariseCoachReport(report: CoachReport): string {
  const equityText = `${(report.equity.heroEquity * 100).toFixed(1)}%`;
  const interval =
    report.equity.confidenceHalfWidthPoints === null
      ? ' (exact)'
      : ` (±${report.equity.confidenceHalfWidthPoints.toFixed(2)}pts)`;
  const needs =
    report.toCall > 0 && report.potOdds.splitAcrossPots !== true
      ? `, needs ${(report.potOdds.breakEvenEquity * 100).toFixed(1)}%`
      : '';
  return `${equityText}${interval}${needs} → suggests ${report.suggestion.action} (${report.suggestion.confidence} confidence)`;
}
