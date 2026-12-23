/**
 * A rule of thumb for paying to play before the flop, where the units table reads the same range into any
 * bet and counts no later chips. It says nothing about units, so nothing may score against it (ADR 0015).
 */

import type { CoachSuggestion } from '@prl/contracts';
import type { Card } from '@prl/poker-engine';
import type { CoachInput, OpponentStack } from './coach.ts';
import { strengthOf, strengthTable } from './hand-ranking.ts';
import { LIVE_COACH_POLICY } from './live-policy.ts';
import { classOfCombo } from './ranges.ts';
import type { HandClassStrength } from './strength-table.ts';

/** What a player who put in a normal raise is taken to hold, as the live Coach assumes. */
const NORMAL_RAISER_PERCENT = LIVE_COACH_POLICY.range.percent;
/** The largest bet read at the full range. Above it the range shrinks in proportion to the bet. */
const NORMAL_RAISE_BIG_BLINDS = 4;
const TIGHTEST_RAISER_PERCENT = 5;
/** At this price or less, a hand the guide would fold is left to the units table. */
const CHEAP_CALL_PERCENT = 15;
/**
 * A call that ends the betting against one player, at this price or less, is made with any hand that
 * player could hold. A minimum re-raise over hero's own raise is always under it.
 */
const CLOSING_CALL_PERCENT = 25;
const RAISE_AGAIN_CHANCE = 0.9;
/** Aces and kings, which several large bets would otherwise fold. */
const PLAYS_AT_LEAST_PERCENT = 1;

export interface StartingGuide {
  readonly plays: boolean;
  /** The share of starting hands at least as strong as hero's, in percent. */
  readonly handPercent: number;
  /** The share of starting hands stronger than hero's, in percent. A hand that only ties is not one. */
  readonly strongerPercent: number;
  /** The share of starting hands the guide plays here, in percent. */
  readonly playedPercent: number;
  /** The chance that no opponent is stronger, 0..1, on the guide's own assumptions. */
  readonly chance: number;
  /** Opponents who raised or called a raise. */
  readonly strong: number;
  /** The share of starting hands each of them is taken to hold, in percent. */
  readonly raiserPercent: number;
  /** The other opponents still in, counted as holding any hand. */
  readonly others: number;
  /** The call ends the betting against one player at a low price, so the guide plays their whole range. */
  readonly callsOnPrice: boolean;
}

/** What a player in for `betLevel` is taken to hold, in percent. */
export function raiserPercentAt(betLevel: number, bigBlind: number): number {
  const shrunk = (NORMAL_RAISER_PERCENT * NORMAL_RAISE_BIG_BLINDS * bigBlind) / betLevel;
  return Math.min(NORMAL_RAISER_PERCENT, Math.max(TIGHTEST_RAISER_PERCENT, shrunk));
}

/** The chance that no opponent is stronger. Floored, because an even power hides a negative base. */
function chanceStrongest(percent: number, strong: number, others: number, raiserPercent: number): number {
  return Math.max(0, 1 - percent / raiserPercent) ** strong * (1 - percent / 100) ** others;
}

/** The weakest hand the guide plays against these opponents, as a percent of starting hands. */
export function guidePlaysPercent(
  strong: number,
  others: number,
  raiserPercent: number = NORMAL_RAISER_PERCENT,
): number {
  let low = 0;
  let high = 100;
  // The chance falls as the percent rises, and 60 halvings pass the precision of a double.
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2;
    if (chanceStrongest(middle, strong, others, raiserPercent) >= 0.5) low = middle;
    else high = middle;
  }
  return Math.max(PLAYS_AT_LEAST_PERCENT, low);
}

function measuredStrength(heroCards: readonly Card[]): HandClassStrength {
  const [first, second] = heroCards;
  if (first === undefined || second === undefined) throw new Error('a starting hand is two cards');
  const { label } = classOfCombo([first, second]);
  const entry = strengthOf(label);
  if (entry === null) throw new Error(`no measured strength for ${label}`);
  return entry;
}

/** The share of starting hands at least as strong as this one, in percent. */
export function startingHandPercent(heroCards: readonly Card[]): number {
  return measuredStrength(heroCards).cumulativePercent;
}

function strongerHandsPercent(heroCards: readonly Card[]): number {
  const own = measuredStrength(heroCards).equityVsRandom;
  const stronger = strengthTable().entries.filter((entry) => entry.equityVsRandom > own);
  return stronger.at(-1)?.cumulativePercent ?? 0;
}

/**
 * The guide for this decision, or null where the units table reads it: later streets, a free check, one
 * range standing for several seats, a normal bet nobody can raise after hero, or a cheap call with a hand
 * the guide would fold.
 */
export function startingGuideFor(input: CoachInput): StartingGuide | null {
  const { opponentStacks, bigBlind } = input;
  const toCall = Math.min(input.toCall, input.heroStack);
  if (input.street !== 'preflop' || toCall === 0) return null;
  if (opponentStacks.length !== input.opponents.length) return null;

  const betLevel = input.heroCommittedThisStreet + toCall;
  const mayAct = (opponent: OpponentStack) =>
    opponent.behind > 0 && (opponent.committedThisStreet < betLevel || betLevel <= bigBlind);
  const closes = !opponentStacks.some(mayAct);
  if (closes && betLevel <= NORMAL_RAISE_BIG_BLINDS * bigBlind) return null;

  const strong = opponentStacks.filter((opponent) => opponent.committedThisStreet > bigBlind).length;
  const others = opponentStacks.length - strong;
  const raiserPercent = raiserPercentAt(betLevel, bigBlind);
  const handPercent = startingHandPercent(input.heroCards);
  const strongest = guidePlaysPercent(strong, others, raiserPercent);
  // The price as the panel prints it, so no figure on screen contradicts either line.
  const price = Number(((toCall / (input.contestablePot + toCall)) * 100).toFixed(1));
  if (handPercent > strongest && price <= CHEAP_CALL_PERCENT) return null;
  const callsOnPrice =
    closes && opponentStacks.length === 1 && price > CHEAP_CALL_PERCENT && price <= CLOSING_CALL_PERCENT;
  // The range as the reason prints it, so "could hold" can be checked against the figure beside it.
  const playedPercent = callsOnPrice ? Math.max(strongest, Number(raiserPercent.toFixed(0))) : strongest;
  const plays = handPercent <= playedPercent;
  const chance = chanceStrongest(handPercent, strong, others, raiserPercent);
  return {
    plays,
    handPercent,
    strongerPercent: strongerHandsPercent(input.heroCards),
    playedPercent,
    chance,
    strong,
    raiserPercent,
    others,
    callsOnPrice,
  };
}

/** Whole percents, or the fewest decimals that tell the two apart, so a fold never shows equal figures. */
function shownPercents(guide: StartingGuide): readonly [hand: string, played: string] {
  // The guide's floor is aces and kings, so neither figure needs more than the 1% that names them.
  if (guide.plays && guide.playedPercent === PLAYS_AT_LEAST_PERCENT) return ['1', '1'];
  const shown = (places: number) =>
    // AA is the top 0.45% of hands, which would print as none of them.
    [Math.max(1, guide.handPercent).toFixed(places), guide.playedPercent.toFixed(places)] as const;
  let places = 0;
  while (places < 4 && shown(places)[0] === shown(places)[1]) places += 1;
  return shown(places);
}

function playersWord(count: number, word = 'player'): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Says what the guide reads, from which hands, against whom. */
function plainLine(guide: StartingGuide, action: CoachSuggestion['action']): string {
  const [hand, played] = shownPercents(guide);
  const stronger = guide.strongerPercent.toFixed(0);
  // "Top 87%" sounds good to a new player. The guide plays at most half of all hands, so this is a fold.
  const place =
    Number(stronger) > 50
      ? `About ${stronger}% of starting hands are stronger`
      : `Your hand is in the top ${hand}%${guide.strong === 0 ? ' of starting hands' : ''}`;
  const opening = `Starting guide: ${action}. ${place}`;
  if (guide.strong === 0) {
    return (
      `${opening}. With ${playersWord(guide.others, 'other player')} still in, the guide plays the ` +
      `top ${played}%.`
    );
  }
  const still = guide.others === 0 ? '' : ` with ${playersWord(guide.others, 'other player')} still in`;
  const against = guide.strong === 1 ? 'a raise' : `${guide.strong} players who raised or called a raise`;
  return `${opening}. Against ${against}${still}, the guide plays the top ${played}%.`;
}

function raisersHold(guide: StartingGuide): string {
  return `holds one of the strongest ${guide.raiserPercent.toFixed(0)}% of hands.`;
}

/** What a raiser holds, as the reason says it. The other players are left to the assumptions. */
function raisersLine(guide: StartingGuide): string[] {
  if (guide.strong === 0) return [];
  const who = guide.strong === 1 ? 'the player who raised' : 'each player who raised or called a raise';
  const line = `It assumes ${who} ${raisersHold(guide)}`;
  const few = Number(guide.raiserPercent.toFixed(0)) < NORMAL_RAISER_PERCENT;
  return few ? [line, 'That is few, because the bet is big.'] : [line];
}

/** Who holds what, for the report's assumptions, then which reading the rest of that list belongs to. */
export function guideAssumptions(guide: StartingGuide): string[] {
  const lines: string[] = [];
  if (guide.strong > 0) {
    const who =
      guide.strong === 1
        ? 'the player who raised'
        : `each of the ${guide.strong} players who raised or called a raise`;
    lines.push(`The starting guide assumes ${who} ${raisersHold(guide)}`);
  }
  if (guide.others > 0) {
    const who = guide.others === 1 ? 'the other player' : `each of the ${guide.others} other players`;
    lines.push(`${guide.strong > 0 ? 'It' : 'The starting guide'} assumes ${who} holds any two cards.`);
  }
  return [...lines, 'The rest of this list is for your share and the units figures.'];
}

/** Why the guide leaves the price beside it alone: the share there is not the guide's. */
export const GUIDE_PRICE_NOTE =
  'The starting guide does not set your share against this price, because the share assumes every opponent ' +
  `stays in with a top ${NORMAL_RAISER_PERCENT}% hand.`;

/** `raiseSizes` is null where the table offers no raise. */
export function guideSuggestion(
  guide: StartingGuide,
  spot: {
    readonly callTo: number;
    readonly raiseSizes: NonNullable<CoachSuggestion['sizeRange']> | null;
    /** False where an opponent is all in, because that player cannot fold. */
    readonly canWinAtOnce: boolean;
  },
): CoachSuggestion {
  const raised = guide.strong > 0;
  const raises = guide.plays && spot.raiseSizes !== null && (!raised || guide.chance >= RAISE_AGAIN_CHANCE);
  const action = !guide.plays ? 'fold' : raises ? 'raise' : 'call';
  const reason = [
    guide.callsOnPrice
      ? 'This is a rule of thumb, not a calculation.'
      : 'This is a rule of thumb, not a calculation. It plays a hand that is more likely than not the ' +
        'strongest among the players still in.',
    ...raisersLine(guide),
    ...(guide.callsOnPrice
      ? [
          'Your call ends the betting before the flop, and its break-even share is ' +
            `${CLOSING_CALL_PERCENT}% or less. So the guide plays any hand the raiser could hold.`,
        ]
      : []),
  ];
  if (raises) {
    reason.push(
      raised
        ? "By the guide's count your hand is the strongest at least 9 times in 10, so it raises again."
        : spot.canWinAtOnce
          ? 'The guide raises when it enters. A raise can win the pot at once, and a call cannot.'
          : 'The guide raises when it enters.',
    );
  } else if (guide.plays && guide.chance < 0.5 && !guide.callsOnPrice) {
    reason.push('The guide plays aces and kings against any bet.');
  }
  const sizeRange = raises ? spot.raiseSizes : guide.plays ? { min: spot.callTo, max: spot.callTo } : null;
  return {
    action,
    ...(sizeRange === null ? {} : { sizeRange }),
    confidence: 'low',
    basis: 'starting-guide',
    plain: plainLine(guide, action),
    reason: reason.join(' '),
    whatWouldChangeIt: [
      'Fewer players still in means the guide plays more hands.',
      'The ranking is all-in strength against a random hand. It undervalues small pairs and suited ' +
        'connected cards.',
      // False for a hand the guide plays, which it reads at any price.
      ...(guide.plays
        ? []
        : [
            `If the break-even share were ${CHEAP_CALL_PERCENT}% or less, the price would decide and not ` +
              'the guide.',
          ]),
      ...(guide.plays && guide.callsOnPrice && guide.chance < 0.5
        ? [`If the break-even share were more than ${CLOSING_CALL_PERCENT}%, the guide would fold this hand.`]
        : []),
      'The guide does not know how these players play.',
    ],
  };
}
