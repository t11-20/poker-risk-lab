/**
 * The compare summary's rows. One fixed action order across styles, because each style lists its
 * actions in its own order and rows that disagree on order cannot be read down a column.
 */

import type { LegendTraitKey, LegendTraits } from '@prl/contracts';
import { byVerbOrder, mostLikelyAction, type WeightedActionShare } from './action-distribution.ts';

export interface CompareSummaryEntry {
  readonly profileId: string;
  readonly modalAction: string;
  readonly actionDistribution: readonly WeightedActionShare[];
  readonly disclosure: { readonly archetypeName: string };
}

export interface CompareSummaryRow {
  readonly profileId: string;
  readonly name: string;
  readonly mostLikely: string | undefined;
  readonly shares: readonly WeightedActionShare[];
}

export function compareSummaryRows(entries: readonly CompareSummaryEntry[]): readonly CompareSummaryRow[] {
  return entries.map((entry) => {
    const listed = entry.actionDistribution.some((share) => share.action === entry.modalAction);
    return {
      profileId: entry.profileId,
      name: entry.disclosure.archetypeName,
      // The server's label can be formatted differently from the list's, as `mostLikelyAction` records.
      mostLikely: listed ? entry.modalAction : mostLikelyAction(entry.actionDistribution),
      shares: byVerbOrder(entry.actionDistribution),
    };
  });
}

interface HabitWords {
  readonly trait: LegendTraitKey;
  readonly above: string;
  readonly below: string;
  /** Whether a setting above most styles' makes the action likelier. */
  readonly raisesIt: boolean;
}

const AGGRESSION = {
  trait: 'aggressionFrequency',
  above: 'bet and raise more often than most styles',
  below: 'bet and raise less often than most styles',
} as const;

const PREFLOP_RAISING = {
  trait: 'pfrShareOfVpip',
  above: 'raise more of the hands it plays than most styles',
  below: 'raise fewer of the hands it plays than most styles',
} as const;

const AFTER_THE_FLOP: Readonly<Record<string, HabitWords>> = {
  fold: {
    trait: 'foldToPressure',
    above: 'fold to a bet more easily than most styles',
    below: 'fold to a bet less easily than most styles',
    raisesIt: true,
  },
  check: { ...AGGRESSION, raisesIt: false },
  call: { ...AGGRESSION, raisesIt: false },
  bet: { ...AGGRESSION, raisesIt: true },
  raise: { ...AGGRESSION, raisesIt: true },
};

const BEFORE_THE_FLOP: Readonly<Record<string, HabitWords>> = {
  fold: {
    trait: 'vpip',
    above: 'play more hands than most styles',
    below: 'play fewer hands than most styles',
    raisesIt: false,
  },
  check: { ...PREFLOP_RAISING, raisesIt: false },
  call: { ...PREFLOP_RAISING, raisesIt: false },
  raise: { ...PREFLOP_RAISING, raisesIt: true },
};

export interface StyleHabit {
  /** False when the setting makes this action less likely, so the page can say "yet". */
  readonly fits: boolean;
  readonly words: string;
}

/** Settings closer than this are not worth a sentence: 0.62 and 0.64 would read as opposites. */
const NOTABLE_GAP = 0.05;

/**
 * How this style is set, against the others, on a setting the policy scores this action by. A
 * comparison of declared settings, never a cause. Null when it is not clearly apart from most.
 */
export function styleHabit(
  traits: LegendTraits,
  others: readonly LegendTraits[],
  action: string,
  street: string,
): StyleHabit | null {
  const verb = action.trim().toLowerCase().split(' ')[0] ?? '';
  const words = (street === 'preflop' ? BEFORE_THE_FLOP : AFTER_THE_FLOP)[verb];
  if (words === undefined) return null;
  const own = traits[words.trait];
  // Settings have two decimals, and 0.6 - 0.55 falls just short of 0.05 in binary.
  const above = others.map((other) => Number((own - other[words.trait]).toFixed(4)));
  const lower = above.filter((gap) => gap >= NOTABLE_GAP).length;
  const higher = above.filter((gap) => gap <= -NOTABLE_GAP).length;
  if (lower * 2 > others.length) return { fits: words.raisesIt, words: words.above };
  if (higher * 2 > others.length) return { fits: !words.raisesIt, words: words.below };
  return null;
}

export type SampledLead =
  | { readonly kind: 'clear' }
  | { readonly kind: 'close' }
  | { readonly kind: 'tied'; readonly others: readonly string[] };

/**
 * How far the top share stands from the next, against the page's 95% half-width in points. The page says
 * shares "closer together than that are not two different answers", so a gap equal to it is a clear lead.
 */
export function sampledLead(
  shares: readonly WeightedActionShare[],
  lead: string | undefined,
  halfWidthPoints: number,
): SampledLead {
  const ranked = shares
    .filter((share) => Number.isFinite(share.probability))
    .toSorted((a, b) => b.probability - a.probability);
  const [first, second] = ranked;
  if (first === undefined || second === undefined) return { kind: 'clear' };
  const others = ranked
    .filter((share) => share.probability === first.probability && share.action !== lead)
    .map((share) => share.action);
  if (second.probability === first.probability && others.length > 0) return { kind: 'tied', others };
  return (first.probability - second.probability) * 100 < halfWidthPoints
    ? { kind: 'close' }
    : { kind: 'clear' };
}
