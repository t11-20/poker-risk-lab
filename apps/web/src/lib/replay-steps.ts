/**
 * Who acted at a replay step, what its marker says, and which step the replay opens on.
 * Nothing here loads `@prl/ui`, because `HandReplay.tsx` pulls in its `.tsx`, which `node --test`
 * cannot load.
 */

import { ENDING_FRAME, type EndingFrame, IN_PROGRESS_FRAME } from './hand-ending.ts';
import type { HandReplay, ReplayStep } from './hand-replay.ts';

/** "You", the seat's name, or "Seat N" when the review carries no name. */
export function markerActor(step: ReplayStep, names: Readonly<Record<number, string>>): string | null {
  const decision = step.decision;
  if (decision === null) return null;
  if (step.isViewerDecision) return 'You';
  return names[decision.seat] ?? `Seat ${decision.seat + 1}`;
}

/**
 * Amounts are what left the stack, which is what a reader tracks. A live hand's last frame is its
 * latest state, so calling that marker END would claim a finish that has not happened.
 */
export function markerShort(step: ReplayStep, replay: Pick<HandReplay, 'finished'>): string {
  const decision = step.decision;
  if (decision === null) return replay.finished ? 'END' : 'LATEST';
  const word = decision.action.toUpperCase();
  if (decision.action === 'raise' && decision.to !== null) return `${word} ${decision.to}`;
  if (decision.amountPaid > 0) return `${word} ${decision.amountPaid}`;
  return word;
}

/** The reader's first own decision, because only theirs are analysed, or step 1 when they had none. */
export function openingStepIndex(replay: Pick<HandReplay, 'steps'>): number {
  return replay.steps.find((step) => step.isViewerDecision)?.index ?? 0;
}

/** Every step but the terminal frame: every seat's action. The summary and the counter count from this. */
export function decisionCount(replay: Pick<HandReplay, 'steps'>): number {
  return replay.steps.filter((step) => step.decision !== null).length;
}

/** The reader's own decisions, the only ones analysed. */
export function ownDecisionCount(replay: Pick<HandReplay, 'steps'>): number {
  return replay.steps.filter((step) => step.isViewerDecision).length;
}

/**
 * Where Previous and Next stop: the reader's own decisions and the terminal frame. A bot action is
 * reached on the timeline. A reader with no decision in the hand stops on every step, so none is skipped.
 */
export function transportStops(replay: Pick<HandReplay, 'steps'>): readonly number[] {
  if (ownDecisionCount(replay) === 0) return replay.steps.map((step) => step.index);
  return replay.steps
    .filter((step) => step.isViewerDecision || step.decision === null)
    .map((step) => step.index);
}

/** The nearest stop before (-1) or after (1) `from`, which may itself be a bot step; `null` at either end. */
export function adjacentStop(
  replay: Pick<HandReplay, 'steps'>,
  from: number,
  direction: -1 | 1,
): number | null {
  const stops = transportStops(replay);
  const found =
    direction === 1 ? stops.find((index) => index > from) : stops.findLast((index) => index < from);
  return found ?? null;
}

/** The reader's own decision nearest a bot step, the next one first, or `null` if they made none. */
export function nearestOwnDecision(
  replay: Pick<HandReplay, 'steps'>,
  from: number,
): { readonly index: number; readonly forward: boolean } | null {
  const own = replay.steps.filter((step) => step.isViewerDecision).map((step) => step.index);
  const next = own.find((index) => index > from);
  if (next !== undefined) return { index: next, forward: true };
  const previous = own.findLast((index) => index < from);
  return previous === undefined ? null : { index: previous, forward: false };
}

/**
 * The terminal frame shows "Result" rather than a fourteenth of thirteen. Visible text only, because
 * the live region still announces "Step N of M." on every frame, as `ax-assertions.mjs` (J6) expects.
 * The reader's decision counts among their own; any other action among every action.
 */
export function stepCounter(
  step: Pick<ReplayStep, 'index' | 'decision' | 'isViewerDecision'>,
  replay: Pick<HandReplay, 'steps' | 'ending' | 'finished'>,
): { readonly label: string; readonly value: string } {
  if (step.decision === null) {
    return { label: replay.finished ? 'Result' : 'State', value: endingFrame(replay).counter };
  }
  if (step.isViewerDecision) {
    const ordinal = replay.steps.filter(
      (other) => other.isViewerDecision && other.index <= step.index,
    ).length;
    return { label: 'Your decision', value: `${ordinal} / ${ownDecisionCount(replay)}` };
  }
  return { label: 'Action', value: `${step.index + 1} / ${decisionCount(replay)}` };
}

/** The terminal frame's strings, for this hand's ending or for a hand still being played. */
export function endingFrame(replay: Pick<HandReplay, 'ending' | 'finished'>): EndingFrame {
  return replay.finished ? ENDING_FRAME[replay.ending] : IN_PROGRESS_FRAME;
}

/**
 * The server also folds, with the same `wasAutomatic` flag, for a player who stood up or left, so the
 * sentence follows `automaticReason` (migration 0009). An older row with no reason gets the sentence
 * true of every automatic decision, never a guess. Empty for a decision a person made.
 */
export function automaticSentence(step: ReplayStep): string {
  const decision = step.decision;
  if (decision === null || !decision.wasAutomatic) return '';
  switch (decision.automaticReason) {
    case 'timeout':
      return ' The clock ran out and the server acted.';
    case 'departed':
      return step.isViewerDecision
        ? ' You had already stood up or left the table, so the server folded for you.'
        : ' They had already left the table, so the server folded for them.';
    default:
      return ' The server made this decision automatically.';
  }
}

/** The same fact as `automaticSentence`, short enough for the transport's headline. */
export function automaticAside(step: ReplayStep): string {
  const decision = step.decision;
  if (decision === null || !decision.wasAutomatic) return '';
  switch (decision.automaticReason) {
    case 'timeout':
      return ' (the clock ran out)';
    case 'departed':
      return step.isViewerDecision ? ' (you had stood up)' : ' (they had left the table)';
    default:
      return ' (made automatically)';
  }
}
