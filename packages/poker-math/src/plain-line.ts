/**
 * The reading of the units table in one plain line (ADR 0015), one template a case. `buildSuggestion`
 * picks the case and supplies the figures, so a line can only say what the reading was chosen on.
 */

import type { CoachSuggestion } from '@prl/contracts';
import { capitalised, chips } from './format.ts';

type SizedAction = Extract<CoachSuggestion['action'], 'bet' | 'raise'>;

export type PlainCase =
  | { readonly kind: 'weak-hand' }
  /** A fold that a call beats once the players who still owe the bet call too. */
  | { readonly kind: 'players-behind'; readonly who: string; readonly seats: number }
  /** Another line is ahead like for like, and was set aside for resting on who calls it. */
  | { readonly kind: 'depends-on-callers'; readonly opens: string; readonly rival: string }
  | {
      readonly kind: 'near-tie';
      readonly best: string;
      readonly rival: string;
      /** Set where the rival is measured as called, because the table shows it at its fold rate. */
      readonly called?: { readonly by: 'anyone' | 'callers'; readonly action: SizedAction };
      readonly gap: string;
    }
  | { readonly kind: 'sampled'; readonly opens: string; readonly rival: string }
  /** No check or call was offered, so there is no price to set this against. */
  | { readonly kind: 'nothing-to-compare'; readonly opens: string }
  /**
   * `onAverage` where split pots, not wins alone, settle whether the call pays. `othersMayCall` where a
   * seat still owes the bet and the price of a pot with its units in could not be worked out.
   */
  | {
      readonly kind: 'fold';
      readonly cost: number;
      readonly onAverage: boolean;
      readonly othersMayCall: boolean;
    }
  | { readonly kind: 'call'; readonly opens: string; readonly cost: number; readonly onAverage: boolean }
  /** `other` is the bet or raise the table offers, or null where it offers none. */
  | { readonly kind: 'check'; readonly other: SizedAction | null; readonly otherIsAhead: boolean }
  /** `more` is false where the size only matches `bar` once it is called. */
  | { readonly kind: 'sized'; readonly opens: string; readonly bar: string; readonly more: boolean };

function unitsOf(cost: number): string {
  return `${chips(cost)} ${cost === 1 ? 'unit' : 'units'}`;
}

/** The action as an order of words, with its sizes. "Raise to 60 to 90" would read as two raises. */
export function plainAction(
  action: CoachSuggestion['action'],
  allIn: boolean,
  sizes: { readonly min: number; readonly max: number },
): string {
  const one = sizes.min === sizes.max;
  if (action === 'bet') return `Bet ${chips(sizes.min)}${one ? '' : ` to ${chips(sizes.max)}`}`;
  if (action === 'raise') {
    return one
      ? `Raise to ${chips(sizes.min)}`
      : `Raise to between ${chips(sizes.min)} and ${chips(sizes.max)}`;
  }
  return `${capitalised(action)}${action === 'call' && allIn ? ' all in' : ''}`;
}

export function plainLineFor(reading: PlainCase): string {
  switch (reading.kind) {
    case 'weak-hand':
      return (
        'Call. The price is good, but a weak hand often folds to a later bet and wins less than your ' +
        'share suggests.'
      );
    case 'players-behind': {
      const call = reading.seats === 1 ? 'calls' : 'call';
      return (
        'Folding is ahead if you count only the pot now. ' +
        `If ${reading.who} ${call} too, calling could pay.`
      );
    }
    case 'depends-on-callers':
      return `${reading.opens}. ${capitalised(reading.rival)} could be worth more, but that depends on who calls.`;
    case 'near-tie': {
      const { best, rival, called, gap } = reading;
      const where =
        called === undefined
          ? 'here'
          : called.by === 'anyone'
            ? `if the ${called.action} is called`
            : `against the hands that call the ${called.action}`;
      return (
        `Close. ${capitalised(best)} and ${rival} are worth almost the same ${where}. ` +
        `The reading leans to ${best} by ${gap}.`
      );
    }
    case 'sampled':
      return `${reading.opens}, but it is not clear-cut. Your share is an estimate, and ${reading.rival} could be ahead.`;
    case 'nothing-to-compare':
      return `${reading.opens}. The table offers no check or call to compare it with.`;
    case 'fold':
      if (reading.othersMayCall) {
        const loses = reading.onAverage
          ? 'it wins back less than that on average'
          : 'you win too rarely to pay for it';
        return `Fold. Calling costs ${unitsOf(reading.cost)}. Counting only the pot now, ${loses}.`;
      }
      return reading.onAverage
        ? `Fold. Calling costs ${unitsOf(reading.cost)} and wins back less than that on average.`
        : `Fold. Calling costs ${unitsOf(reading.cost)} and you win too rarely to pay for it.`;
    case 'call':
      return reading.onAverage
        ? `${reading.opens}. It costs ${unitsOf(reading.cost)} and wins back more than that on average.`
        : `${reading.opens}. It costs ${unitsOf(reading.cost)} and you win often enough to pay for it.`;
    case 'check':
      if (reading.other === null) return 'Check. It is free.';
      return reading.otherIsAhead
        ? `Check. It is free. A ${reading.other} does better only on a guess about how often they fold.`
        : `Check. It is free, and a ${reading.other} is not worth more here.`;
    case 'sized':
      return `${reading.opens}. It is worth ${reading.more ? 'more' : 'no less'} than ${reading.bar}, even if you are called.`;
  }
}
