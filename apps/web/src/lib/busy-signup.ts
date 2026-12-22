/**
 * Waiting for a busy guest sign-up, and trying again without the reader. Only the table setup uses it.
 * A quiz answer or a lesson read is graded without a guest instead of being held up here.
 */

import { ensureSession, SignupBusyError, type TableSession } from './guest-session.ts';
import type { Scheduler } from './table-socket.ts';

/** Tries after the first one. The reader's own "Try now" spends one of these too. */
export const SIGNUP_RETRIES = 3;

export type SignupRetry =
  | {
      readonly state: 'waiting';
      /** As the server gave it, so the announced sentence does not change while the wait runs. */
      readonly seconds: number;
      readonly untilMs: number;
      /** Ends this wait early. A second press finds the wait already over and does nothing. */
      readonly tryNow: () => void;
    }
  | { readonly state: 'trying' };

export function busySentence(seconds: number): string {
  const wait = seconds === 1 ? '1 second' : `${String(seconds)} seconds`;
  return `A lot of people are joining right now. We will try again in ${wait}.`;
}

/** Each names the button the reader pressed. */
export const STILL_BUSY = {
  dealIn: 'Still busy. Wait a minute, then press “Deal me in” again.',
  private: 'Still busy. Wait a minute, then press “Start a private table” again.',
  join: 'Still busy. Wait a minute, then press “Join that table” again.',
} as const;

/** Never below 1, because a wait that has run out is replaced by the try. */
export function timeLeft(untilMs: number, nowMs: number): string {
  const seconds = Math.max(1, Math.ceil((untilMs - nowMs) / 1_000));
  return seconds === 1 ? '1 second left.' : `${String(seconds)} seconds left.`;
}

/** Without a time from the server there is nothing safe to wait for, so the refusal goes to the caller. */
export async function ensureSessionWhenBusy(
  signal: AbortSignal,
  scheduler: Scheduler,
  onRetry: (retry: SignupRetry) => void,
): Promise<TableSession> {
  for (let retriesLeft = SIGNUP_RETRIES; ; retriesLeft -= 1) {
    try {
      return await ensureSession(signal);
    } catch (cause) {
      signal.throwIfAborted();
      if (!(cause instanceof SignupBusyError) || cause.retryAfterSeconds === null || retriesLeft === 0) {
        throw cause;
      }
      await waitOut(cause.retryAfterSeconds, signal, scheduler, onRetry);
      signal.throwIfAborted();
      onRetry({ state: 'trying' });
    }
  }
}

function waitOut(
  retryAfterSeconds: number,
  signal: AbortSignal,
  scheduler: Scheduler,
  onRetry: (retry: SignupRetry) => void,
): Promise<void> {
  const seconds = Math.ceil(retryAfterSeconds);
  return new Promise((resolve, reject) => {
    const cancel = scheduler.delay(seconds * 1_000, () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
    const onAbort = (): void => {
      cancel();
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    onRetry({
      state: 'waiting',
      seconds,
      untilMs: scheduler.now() + seconds * 1_000,
      tryNow: () => {
        cancel();
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
    });
  });
}
