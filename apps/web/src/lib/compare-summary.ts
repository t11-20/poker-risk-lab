/**
 * The compare summary's rows. One fixed action order across styles, because each style lists its
 * actions in its own order and rows that disagree on order cannot be read down a column.
 */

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
