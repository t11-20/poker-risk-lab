/** How a hand that just ended is told at the table: the review's own sentence. */

import { showdownWinners } from '@prl/contracts';
import type { PlayerView } from '@prl/ui';
import { settledStory } from './hand-story.ts';

type SeatNames = Readonly<Record<number, string>> | undefined;

export function seatName(view: PlayerView, seat: number, seatNames: SeatNames): string {
  const player = view.seats.find((entry) => entry.seat === seat);
  return player?.isSelf ? 'You' : (player?.displayName ?? seatNames?.[seat] ?? `Seat ${seat + 1}`);
}

/** Null with no settled result, or for a reader who was not dealt in, who has nothing won or lost to hear. */
export function tableStory(view: PlayerView | null, seatNames: SeatNames): string | null {
  const result = view?.result ?? null;
  const viewer = view?.seats.find((seat) => seat.isSelf);
  if (view === null || result === null || viewer === undefined || viewer.status === 'sittingOut') return null;
  const net = result.netBySeat[viewer.seat];
  if (net === undefined) return null;

  const { seat } = viewer;
  const fold = view.actions.find((entry) => entry.seat === seat && entry.action.type === 'fold');
  return settledStory({
    seat,
    net,
    foldedOn: fold?.street ?? null,
    endedByFold: result.endedByFold,
    winners: showdownWinners(result),
    own: result.showdowns.find((shown) => shown.seat === seat)?.score ?? null,
    rivals: result.showdowns
      .filter((shown) => shown.seat !== seat)
      .map((shown) => ({
        seat: shown.seat,
        name: seatName(view, shown.seat, seatNames),
        score: shown.score,
      })),
  });
}
