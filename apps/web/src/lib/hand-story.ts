/** Plain sentences that say how a hand ended for the reader, for its review and the table that just played it. */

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

/** What a review and a finished table both know, so the two cannot tell one hand differently. */
export interface SettledHand {
  /** The reader's seat. */
  readonly seat: number;
  readonly net: number;
  /** The street the reader folded on, or null if they did not fold. */
  readonly foldedOn: string | null;
  readonly endedByFold: boolean;
  /** As `showdownWinners` gives them: seats that won a pot somebody else could have won. */
  readonly winners: readonly number[];
  /** The reader's hand, or null where it cannot be named. */
  readonly own: HandScore | null;
  /** Everybody else who showed. */
  readonly rivals: readonly {
    readonly seat: number;
    readonly name: string;
    readonly score: HandScore | null;
  }[];
}

/** "You had X. Sam had Y." Two hands with one name differ in their other cards, so that is said. */
function comparison(own: HandScore, other: HandScore, otherName: string): string {
  const mine = plainHandName(own);
  const theirs = plainHandName(other);
  if (mine !== theirs) return `You had ${mine}. ${otherName} had ${theirs}.`;
  const better = own > other ? 'Your other cards were higher.' : `${otherName}'s other cards were higher.`;
  return `You both had ${mine}. ${better}`;
}

export function settledStory(hand: SettledHand): string {
  const { net, foldedOn, winners, own, rivals } = hand;
  const units = formatUnits(Math.abs(net));
  if (foldedOn !== null) {
    const when = FOLDED_WHEN[foldedOn];
    const folded = `You folded${when === undefined ? '' : ` ${when}`}`;
    return net === 0 ? `${folded}. It cost you nothing.` : `${folded}. This hand cost you ${units}.`;
  }
  if (hand.endedByFold) return `Everyone else folded, so you won ${units}.`;

  const back = 'You got your units back.';
  const outcome = net > 0 ? `You won ${units}.` : net < 0 ? `You lost ${units}.` : back;
  if (own === null) return outcome;
  const wonSome = winners.includes(hand.seat);
  // Equal hands that both won shared a pot: the shorter stack's pots are all open to the deeper one.
  if (wonSome && rivals.some((rival) => winners.includes(rival.seat) && rival.score === own)) {
    const share = net === 0 ? back : `You got ${units} ${net > 0 ? 'more' : 'less'} than you put in.`;
    return `The pot was split. ${share}`;
  }
  const rival = wonSome ? rivals[0] : rivals.find((entry) => winners.includes(entry.seat));
  if (rival === undefined || (wonSome ? rivals.length : winners.length) !== 1) {
    return `${outcome} You had ${plainHandName(own)}.`;
  }
  return rival.score === null ? outcome : `${outcome} ${comparison(own, rival.score, rival.name)}`;
}

function scoreOf(seat: HandReviewSeat, board: readonly string[]): HandScore | null {
  if (seat.holeCards === null || board.length !== 5) return null;
  try {
    return evaluate(parseCards([...seat.holeCards, ...board].join(' ')));
  } catch {
    return null;
  }
}

/** Null when there is nothing certain to say: a hand still in play, or a review with no reader's seat. */
export function handStory(review: HandReviewResponse, viewerSeat: number | null): string | null {
  if (review.hand.completedAt === null) return null;
  const ending = handEnding(review.hand);
  if (ending === 'interrupted') return 'This hand stopped before it finished. Nobody won or lost units.';
  const viewer = review.seats.find((seat) => seat.seat === viewerSeat);
  const net = review.hand.heroNet;
  if (viewer === undefined || net === null) return null;

  const { board } = review.hand;
  const fold = review.decisions.find((entry) => entry.seat === viewerSeat && entry.action === 'fold');
  return settledStory({
    seat: viewer.seat,
    net,
    foldedOn: fold?.street ?? null,
    endedByFold: ending === 'no-showdown',
    winners: review.showdownWinners,
    own: scoreOf(viewer, board),
    rivals: review.seats
      .filter((seat) => seat.seat !== viewer.seat && seat.showedDown)
      .map((seat) => ({ seat: seat.seat, name: seat.displayName, score: scoreOf(seat, board) })),
  });
}
