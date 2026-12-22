/**
 * The starting guide: a rule of thumb for paying to play before the flop with players still to act. There
 * the units table counts every opponent's hand and none of their later chips, so it folds hands like JJ.
 * The guide plays a hand that is more likely than not the strongest among the opponents still in, ranked
 * by `strengthTable`. It says nothing about units, so nothing may score a decision against it (ADR 0015).
 */

import type { CoachSuggestion } from '@prl/contracts';
import type { Card } from '@prl/poker-engine';
import type { CoachInput, OpponentStack } from './coach.ts';
import { strengthOf } from './hand-ranking.ts';
import { LIVE_COACH_POLICY } from './live-policy.ts';
import { classOfCombo } from './ranges.ts';

/** What a player who put in more than one big blind is taken to hold, as the live Coach assumes. */
const RAISER_PERCENT = LIVE_COACH_POLICY.range.percent;

export interface StartingGuide {
  readonly plays: boolean;
  /** The share of starting hands at least as strong as hero's, in percent. */
  readonly handPercent: number;
  /** The share of starting hands the guide plays here, in percent. */
  readonly playedPercent: number;
  /** Opponents who raised or called a raise. */
  readonly strong: number;
  /** The other opponents still in, counted as holding any hand. */
  readonly others: number;
}

/** The chance that no opponent holds a stronger hand. Floored, because an even power hides a negative base. */
function chanceStrongest(percent: number, strong: number, others: number): number {
  return Math.max(0, 1 - percent / RAISER_PERCENT) ** strong * (1 - percent / 100) ** others;
}

/** The weakest hand the guide plays against these opponents, as a percent of starting hands. */
export function guidePlaysPercent(strong: number, others: number): number {
  let low = 0;
  let high = 100;
  // The chance falls as the percent rises, and 60 halvings pass the precision of a double.
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2;
    if (chanceStrongest(middle, strong, others) >= 0.5) low = middle;
    else high = middle;
  }
  return low;
}

/** The share of starting hands at least as strong as this one, in percent. */
export function startingHandPercent(heroCards: readonly Card[]): number {
  const [first, second] = heroCards;
  if (first === undefined || second === undefined) throw new Error('a starting hand is two cards');
  const { label } = classOfCombo([first, second]);
  const entry = strengthOf(label);
  if (entry === null) throw new Error(`no measured strength for ${label}`);
  return entry.cumulativePercent;
}

/**
 * The guide for this decision, or null where the units table can settle it: later streets, a free check,
 * an all-in, a call that ends the betting, or one range standing for several seats.
 */
export function startingGuideFor(input: CoachInput): StartingGuide | null {
  const { opponentStacks, toCall, bigBlind } = input;
  // `toCall` is capped at hero's stack, so an equal one may be all in for less.
  if (input.street !== 'preflop' || toCall === 0 || toCall >= input.heroStack) return null;
  if (opponentStacks.length !== input.opponents.length) return null;
  if (opponentStacks.some((opponent) => opponent.behind === 0)) return null;
  const betLevel = input.heroCommittedThisStreet + toCall;
  const owes = (opponent: OpponentStack) => opponent.committedThisStreet < betLevel;
  if (betLevel > bigBlind && !opponentStacks.some(owes)) return null;

  const strong = opponentStacks.filter((opponent) => opponent.committedThisStreet > bigBlind).length;
  const others = opponentStacks.length - strong;
  const handPercent = startingHandPercent(input.heroCards);
  return {
    plays: chanceStrongest(handPercent, strong, others) >= 0.5,
    handPercent,
    playedPercent: guidePlaysPercent(strong, others),
    strong,
    others,
  };
}

/** Whole percents, or the fewest decimals that tell the two apart, so a fold never shows equal figures. */
function shownPercents(guide: StartingGuide): readonly [hand: string, played: string] {
  const shown = (places: number) =>
    // AA is the top 0.45% of hands, which would print as none of them.
    [Math.max(1, guide.handPercent).toFixed(places), guide.playedPercent.toFixed(places)] as const;
  const [hand, played] = shown(0);
  if (hand !== played) return [hand, played];
  const [closerHand, closerPlayed] = shown(1);
  return closerHand === closerPlayed ? shown(2) : [closerHand, closerPlayed];
}

function playersWord(count: number, word = 'player'): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Says what the guide reads, from which hands, against whom. */
function plainLine(guide: StartingGuide, action: CoachSuggestion['action']): string {
  const [hand, played] = shownPercents(guide);
  const opening = `Starting guide: ${action}. Your hand is in the top ${hand}%`;
  if (guide.strong === 0) {
    return (
      `${opening} of starting hands. With ${playersWord(guide.others)} still in, the guide plays the ` +
      `top ${played}%.`
    );
  }
  const still = guide.others === 0 ? '' : ` with ${playersWord(guide.others, 'other player')} still in`;
  const against = guide.strong === 1 ? 'a raise' : `${guide.strong} players who raised or called a raise`;
  return `${opening}. Against ${against}${still}, the guide plays the top ${played}%.`;
}

/**
 * The guide as a reading. `raiseSizes` is null where the table offers no raise. `tableRaises` is the units
 * table's own reading: it assumes nobody folds, so a raise that leads there is ahead even when called.
 */
export function guideSuggestion(
  guide: StartingGuide,
  spot: {
    readonly callTo: number;
    readonly raiseSizes: NonNullable<CoachSuggestion['sizeRange']> | null;
    readonly tableRaises: boolean;
  },
): CoachSuggestion {
  const raised = guide.strong > 0;
  const raises = guide.plays && spot.raiseSizes !== null && (!raised || spot.tableRaises);
  const action = !guide.plays ? 'fold' : raises ? 'raise' : 'call';
  const reason = [
    plainLine(guide, action),
    'This is a rule of thumb, not a calculation. It plays a hand that is more likely than not the ' +
      'strongest among the players still in.',
  ];
  if (raised) {
    const who = guide.strong === 1 ? 'a player who raised' : 'each player who raised or called a raise';
    reason.push(`It treats ${who} as holding one of the strongest ${RAISER_PERCENT}% of hands.`);
  }
  if (raises) {
    reason.push(
      raised
        ? 'The units table puts a raise ahead of a call here, even if it is called.'
        : 'The guide raises when it enters. A raise can win the pot at once, and a call cannot.',
    );
  }
  const sizeRange = raises ? spot.raiseSizes : guide.plays ? { min: spot.callTo, max: spot.callTo } : null;
  return {
    action,
    ...(sizeRange === null ? {} : { sizeRange }),
    confidence: 'low',
    basis: 'starting-guide',
    reason: reason.join(' '),
    whatWouldChangeIt: [
      'Fewer players still in means the guide plays more hands.',
      'The ranking is all-in strength against a random hand. It undervalues small pairs and suited ' +
        'connected cards.',
      'The guide ignores the price, the stacks and how these players play.',
    ],
  };
}
