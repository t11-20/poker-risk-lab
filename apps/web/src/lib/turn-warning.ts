/**
 * The one warning before the turn clock runs out. Pure, so `node --test` drives it without a DOM.
 * The server checks for a seat that owes nothing and folds one that does (`timeoutAction` in
 * `@prl/poker-engine`), and the sentence says which.
 */

import type { TurnClock } from '@prl/ui';

export const TURN_WARNING_MS = 30_000;

/**
 * Milliseconds from this frame until 30 seconds are left, or null when there is nothing to schedule.
 * A turn that arrives with 30 seconds or less is not warned, so the sentence is never wrong.
 */
export function turnWarningDelay(clock: TurnClock | null): number | null {
  if (clock === null) return null;
  const remaining = clock.deadlineMs - clock.serverTimeMs;
  if (!Number.isFinite(remaining) || remaining <= TURN_WARNING_MS) return null;
  return remaining - TURN_WARNING_MS;
}

export function turnWarningText(canCheck: boolean): string {
  return `30 seconds left. If time runs out, you ${canCheck ? 'check' : 'fold'}.`;
}
