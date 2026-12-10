import { unmatchedPartOf } from '@prl/contracts';
import type { PlayerView } from '@prl/poker-engine';

/**
 * The seats the server narrates as winning: an award past its pot's unmatched part. A seat paid only its
 * own uncalled bet back won nothing, and a fold-out has a winner but no showdown.
 */
export function potWinners(result: PlayerView['result']): readonly number[] {
  if (result === null) return [];
  const unmatched = new Map(result.pots.map((pot) => [pot.index, unmatchedPartOf(pot, result.pots)]));
  const seats = result.awards
    .filter((award) => award.amount > (unmatched.get(award.potIndex) ?? 0))
    .map((award) => award.seat);
  return [...new Set(seats)].sort((a, b) => a - b);
}

/** "A", "A and B", "A, B and C". */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}
