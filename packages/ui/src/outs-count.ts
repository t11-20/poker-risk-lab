/**
 * Whether a count may be called "outs". A hand ahead on the board has none. The producer decides the
 * standing by comparing hands, which equity cannot do, so the panel reads `standing` and never re-derives it.
 */

import type { EquitySummary } from '@prl/contracts';

/** `unknown` is a report without the field, such as stale JSON: it sums no outs and states no standing. */
export type OutsStanding = 'ahead' | 'level' | 'behind' | 'unknown';

export function outsStandingOf(outs: { readonly standing?: unknown }): OutsStanding {
  const standing = outs.standing;
  return standing === 'ahead' || standing === 'level' || standing === 'behind' ? standing : 'unknown';
}

/** `false` means the page may not sum the counts as outs. */
export function countsAsOuts(outs: { readonly standing?: unknown }): boolean {
  const standing = outsStandingOf(outs);
  return standing === 'level' || standing === 'behind';
}

export type OutsWithheld = 'no-board-yet' | 'board-complete' | 'several-opponents';

/**
 * Why `buildCoachReport` sent no outs: it counts them only on the flop or turn against one opponent.
 * `null` means it would have counted them, so a missing breakdown has no reason to give.
 */
export function outsWithheldBecause(street: string, opponents: number): OutsWithheld | null {
  if (street === 'preflop') return 'no-board-yet';
  if (street === 'river') return 'board-complete';
  return opponents > 1 ? 'several-opponents' : null;
}

export type NoOuts = 'drawing-dead' | 'split-at-best' | 'no-single-card';

/**
 * Why a hand not ahead has no outs; one ahead has no outs count to explain. Dead only on an exact
 * zero, since sampling can miss a rare runout. Hero is `perPlayer[0]`, as `buildCoachReport` lists.
 */
export function noOutsBecause(equity: EquitySummary): NoOuts {
  if (equity.heroEquity === 0 && equity.method === 'exact-enumeration') return 'drawing-dead';
  const hero = equity.perPlayer[0];
  if (hero !== undefined && hero.win === 0 && hero.tie > 0) return 'split-at-best';
  return 'no-single-card';
}
