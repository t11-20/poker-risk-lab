/** Plain sentences that say how a hand ended for the reader, for its review and the table that played it. */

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

function betterHand(ahead: SettledHand['rivals']): string {
  const [best] = ahead;
  return ahead.length !== 1 || best === undefined || best.score === null
    ? 'Other players had better hands.'
    : `${best.name} had the better hand: ${plainHandName(best.score)}.`;
}

const UNITS_BACK = 'You got your units back.';

export function settledStory(hand: SettledHand): string {
  const { net, foldedOn } = hand;
  const units = formatUnits(Math.abs(net));
  if (foldedOn !== null) {
    const when = FOLDED_WHEN[foldedOn];
    const folded = `You folded${when === undefined ? '' : ` ${when}`}`;
    return net === 0 ? `${folded}. It cost you nothing.` : `${folded}. This hand cost you ${units}.`;
  }
  // A big blind with no small blind posted wins nothing when everyone folds to it.
  if (hand.endedByFold) {
    return net === 0 ? `Everyone else folded. ${UNITS_BACK}` : `Everyone else folded, so you won ${units}.`;
  }

  return hand.own === null ? outcomeOf(net) : showdownStory(hand, hand.own);
}

function outcomeOf(net: number): string {
  return net === 0 ? UNITS_BACK : `You ${net > 0 ? 'won' : 'lost'} ${formatUnits(Math.abs(net))}.`;
}

function showdownStory({ seat, net, winners, rivals }: SettledHand, own: HandScore): string {
  const units = formatUnits(Math.abs(net));
  const outcome = outcomeOf(net);
  const wonSome = winners.includes(seat);
  const ahead = rivals.filter((entry) => winners.includes(entry.seat) && (entry.score ?? 0) > own);
  const kept = net === 0 ? 'You still got your units back' : `You still won ${units}`;
  // The profit is a side pot nobody else stayed in, which must not read as beating the winner's cards.
  if (!wonSome && net >= 0 && ahead.length > 0) {
    return `${betterHand(ahead)} ${kept}, because another player folded.`;
  }
  // Equal hands that both won shared a pot: the shorter stack's pots are all open to the deeper one.
  if (wonSome && rivals.some((rival) => winners.includes(rival.seat) && rival.score === own)) {
    const share = net === 0 ? UNITS_BACK : `You got ${units} ${net > 0 ? 'more' : 'less'} than you put in.`;
    const split = ahead.length > 0 ? `${betterHand(ahead)} You split part of the pot.` : 'The pot was split.';
    return `${split} ${share}`;
  }
  if (wonSome && net >= 0 && ahead.length > 0) return `${betterHand(ahead)} ${kept}, from a side pot.`;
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
