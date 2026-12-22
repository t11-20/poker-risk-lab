/** One or two plain sentences that say how a hand ended for the reader, for the top of its review. */

import type { HandReviewResponse, HandReviewSeat } from '@prl/contracts';
import { evaluate, type HandScore, parseCards } from '@prl/poker-engine';
import { formatUnits } from '@prl/ui/format';
import { handEnding } from './hand-ending.ts';
import { plainHandName } from './hand-name.ts';

const FOLDED_WHEN: Readonly<Record<string, string>> = {
  preflop: 'before the flop',
  flop: 'on the flop',
  turn: 'on the turn',
  river: 'on the river',
};

function scoreOf(seat: HandReviewSeat, board: readonly string[]): HandScore | null {
  if (seat.holeCards === null || board.length !== 5) return null;
  try {
    return evaluate(parseCards([...seat.holeCards, ...board].join(' ')));
  } catch {
    return null;
  }
}

/** "You had X. Sam had Y." Two hands with one name differ in their other cards, so that is said. */
function comparison(own: HandScore, other: HandScore, otherName: string): string {
  const mine = plainHandName(own);
  const theirs = plainHandName(other);
  if (mine !== theirs) return `You had ${mine}. ${otherName} had ${theirs}.`;
  const better = own > other ? 'Your other cards were higher.' : `${otherName}'s other cards were higher.`;
  return `You both had ${mine}. ${better}`;
}

/** Null when there is nothing certain to say: a hand still in play, or a review with no reader's seat. */
export function handStory(review: HandReviewResponse, viewerSeat: number | null): string | null {
  if (review.hand.completedAt === null) return null;
  const ending = handEnding(review.hand);
  if (ending === 'interrupted') return 'This hand stopped before it finished. Nobody won or lost units.';
  const viewer = review.seats.find((seat) => seat.seat === viewerSeat);
  const net = review.hand.heroNet;
  if (viewer === undefined || net === null) return null;

  const units = formatUnits(Math.abs(net));
  const fold = review.decisions.find((entry) => entry.seat === viewerSeat && entry.action === 'fold');
  if (fold !== undefined) {
    const when = FOLDED_WHEN[fold.street];
    const folded = when === undefined ? 'You folded' : `You folded ${when}`;
    return net === 0 ? `${folded}. It cost you nothing.` : `${folded}. This hand cost you ${units}.`;
  }
  if (ending === 'no-showdown') return `Everyone else folded, so you won ${units}.`;

  const outcome = net > 0 ? `You won ${units}.` : net < 0 ? `You lost ${units}.` : 'You got your units back.';
  const winners = review.showdownWinners;
  const wonSome = winners.includes(viewer.seat);
  if (wonSome && winners.length > 1) return `${outcome} More than one player won part of the pot.`;

  const others = review.seats.filter((seat) => seat.seat !== viewer.seat && seat.showedDown);
  const rival = wonSome ? others[0] : others.find((seat) => winners.includes(seat.seat));
  const own = scoreOf(viewer, review.hand.board);
  if (own === null || rival === undefined || (wonSome ? others.length : winners.length) !== 1) {
    return own === null ? outcome : `${outcome} You had ${plainHandName(own)}.`;
  }
  const other = scoreOf(rival, review.hand.board);
  return other === null ? outcome : `${outcome} ${comparison(own, other, rival.displayName)}`;
}
