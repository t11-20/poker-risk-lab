/**
 * The compare summary's rows. One fixed action order across styles, because each style lists its
 * actions in its own order and rows that disagree on order cannot be read down a column.
 * A leaf module, so `node --test` can load it.
 */

import { mostLikelyAction, type WeightedActionShare } from './action-distribution.ts';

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

const VERB_ORDER = ['fold', 'check', 'call', 'bet', 'raise'];

function rank(action: string): number {
  const index = VERB_ORDER.indexOf(action.trim().toLowerCase().split(' ')[0] ?? '');
  return index === -1 ? VERB_ORDER.length : index;
}

export function compareSummaryRows(entries: readonly CompareSummaryEntry[]): readonly CompareSummaryRow[] {
  return entries.map((entry) => {
    const listed = entry.actionDistribution.some((share) => share.action === entry.modalAction);
    return {
      profileId: entry.profileId,
      name: entry.disclosure.archetypeName,
      // The server's label can be formatted differently from the list's, as `mostLikelyAction` records.
      mostLikely: listed ? entry.modalAction : mostLikelyAction(entry.actionDistribution),
      // `toSorted` is stable, so two raise sizes keep the style's own order.
      shares: entry.actionDistribution.toSorted((a, b) => rank(a.action) - rank(b.action)),
    };
  });
}
