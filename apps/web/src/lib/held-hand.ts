/** What the reader holds right now, for the line by the buttons and the mark on the hand chart. */

import { type Card, categoryOf, evaluate, HAND_CATEGORY, rankIndexOf, rankName } from '@prl/poker-engine';
import { plainHandName } from './hand-name.ts';

export interface HeldHand {
  readonly category: number;
  readonly name: string;
}

/** Null before the flop, unless the two cards are already a pair. */
export function heldHand(hole: readonly Card[], board: readonly Card[]): HeldHand | null {
  if (board.length >= 3) {
    const score = evaluate([...hole, ...board]);
    return { category: categoryOf(score), name: plainHandName(score) };
  }
  const [first, second] = hole;
  if (first === undefined || second === undefined) return null;
  const rank = rankIndexOf(first);
  if (rank !== rankIndexOf(second)) return null;
  return { category: HAND_CATEGORY.pair, name: `a pair of ${rankName(rank, true)}` };
}
