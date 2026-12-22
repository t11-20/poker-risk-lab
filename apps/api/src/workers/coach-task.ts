import { type CoachSpot, rangeNameOf } from '@prl/poker-math';
import type { CoachTask } from './equity-worker.ts';

/**
 * A decision as a calculator task, for the live Coach and the hand review alike. The rest is spread, so a
 * field added to `CoachSpot` reaches the thread from both.
 */
export function coachTaskForSpot(spot: CoachSpot): CoachTask {
  const { heroCards, board, opponents, ...rest } = spot;
  return {
    kind: 'coach',
    spec: {
      heroLabel: 'you',
      heroCards,
      board,
      opponents: opponents.map(({ label, range }) =>
        range.kind === 'topPercent'
          ? { kind: 'topPercent', label, percent: range.percent, ...rangeNameOf(range) }
          : { kind: 'notation', label, notation: range.notation },
      ),
    },
    ...rest,
  };
}
