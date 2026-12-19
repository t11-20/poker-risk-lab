/**
 * What the Coach panel beside the table holds. A finished hand is checked before whether there is a
 * report, because a report prices a decision and a finished hand has none left.
 * Its import of `TableStage.tsx` must stay type-only: that file imports `@prl/ui`'s `.tsx`, which
 * `node --test` cannot load.
 */

import type { PlayerView } from '@prl/poker-engine';
import type { TableStageStatus } from '@/components/TableStage.tsx';

export type CoachBody = 'hand-over' | 'report' | 'skeleton' | 'unavailable';

export function coachBodyFor(status: TableStageStatus, hasReport: boolean): CoachBody {
  if (status === 'complete') return 'hand-over';
  if (hasReport) return 'report';
  if (status === 'loading') return 'skeleton';
  return 'unavailable';
}

const CLOSED_HANDLE: Readonly<Record<CoachBody, string>> = {
  report: 'Show the analysis',
  skeleton: 'Analysis loading',
  'hand-over': 'Hand over',
  unavailable: 'No analysis yet',
};

/** The phone sheet's handle names what the sheet holds, so it never offers an analysis there is none of. */
export function handleWord(body: CoachBody, open: boolean): string {
  if (open) return body === 'report' || body === 'skeleton' ? 'Hide the analysis' : 'Hide the Coach';
  return CLOSED_HANDLE[body];
}

/**
 * Only a reader dealt into the hand can open its review (`findOwnHand` in the API), so a spectator
 * gets no link. `viewerSeat` follows the dealt roster, so a player who stood up after the deal keeps it.
 */
export function reviewHrefFor(view: PlayerView | null): string | undefined {
  if (view === null || view.viewerSeat === null) return undefined;
  return `/review/${encodeURIComponent(view.handId)}`;
}

/**
 * The panel's default sentence denies there is any table state, so it must not show during a
 * request. The round trip measured 1.35s locally and the server allows three seconds.
 */
export const COACH_IN_FLIGHT_REASON = 'Working out this decision. It takes a moment.';

/** A reason is shown as its own sentence, so one that already ends in a full stop gets no second. */
export function asSentence(reason: string): string {
  const text = reason.trim();
  const first = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/u.test(first) ? first : `${first}.`;
}

/** The client refused the frame itself, which is the one case where an analysis did arrive. */
export function unreadableCoachReason(reason: string): string {
  return (
    `The server sent an analysis this page could not read: ${reason.trim().replace(/[.!?]$/u, '')}. ` +
    'It was refused rather than shown in part. The table itself is unaffected — it is drawn from ' +
    'separate frames.'
  );
}

export interface CoachWait {
  readonly isMyTurn: boolean;
  /** A complete sentence, or null. Server refusals of an off-turn request never reach it. */
  readonly problem: string | null;
}

/** Off the reader's turn the server refuses an analysis, so the panel says when one will come. */
export function coachWaitReason(view: Pick<PlayerView, 'seats'> | null, wait: CoachWait): string | undefined {
  if (wait.isMyTurn) return wait.problem === null ? COACH_IN_FLIGHT_REASON : asSentence(wait.problem);
  return view === null ? undefined : noAnalysisReason(view);
}

export interface CoachRetry extends CoachWait {
  readonly live: boolean;
  readonly coachOff: boolean;
  readonly inFlight: boolean;
  readonly decisionPending: boolean;
}

/** Only after a failure on the reader's own turn, the one time the server accepts the request. */
export function offersCoachRetry(retry: CoachRetry): boolean {
  const { live, isMyTurn, coachOff, problem, inFlight, decisionPending } = retry;
  return live && isMyTurn && !coachOff && problem !== null && !inFlight && !decisionPending;
}

export function noAnalysisReason(view: Pick<PlayerView, 'seats'>): string {
  const reader = view.seats.find((seat) => seat.isSelf);
  if (reader === undefined || reader.status === 'sittingOut') {
    return 'You were not dealt into this hand. The Coach returns with your next hand.';
  }
  if (reader.status === 'folded') {
    return (
      'You are out of this hand, so there is nothing left to decide. Its review will cover each ' +
      'choice you made.'
    );
  }
  if (reader.status === 'allIn') {
    return (
      'You are all in, so there is nothing left to decide. ' +
      'The hand’s review will cover how you got here.'
    );
  }
  return 'The Coach prices your next decision when it is your turn.';
}
