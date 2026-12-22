/**
 * The session a write is made under. The proxy mints a guest only on a full page load, so a reader who
 * arrived by client navigation has none, and a quiz answer, lesson read or Lab choice mints one here.
 * Only a press reaches this, never a page view, prefetch or crawl.
 */

import type { SessionResponse } from '@prl/contracts';
import { API_PATHS } from '@prl/contracts';
import { ApiRequestError, apiGet, apiSend, fetchSession } from './api.ts';

export interface TableSession {
  readonly user: NonNullable<SessionResponse['user']>;
  readonly csrfToken: string;
}

/** Sign-up is busy, so no guest was made. A screen that shows this says so in its own words. */
export class SignupBusyError extends Error {
  override readonly name = 'SignupBusyError';
  readonly retryAfterSeconds: number | null;

  constructor(retryAfterSeconds: number | null) {
    super('signup-busy');
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The sign-up on its way, shared so that two presses close together never send two. */
let signingUp: Promise<TableSession> | null = null;
/** Counts finished sign-ups, so a session read that began before one is not believed after it. */
let signedUp = 0;

/**
 * Reads the session, minting a guest if there is none. The anonymous read supplies the CSRF token
 * that `POST /auth/guest` requires.
 */
export async function ensureSession(signal?: AbortSignal): Promise<TableSession> {
  const session = await (signingUp ?? readOrSignUp(signal));
  signal?.throwIfAborted();
  return session;
}

async function readOrSignUp(signal: AbortSignal | undefined): Promise<TableSession> {
  const options = signal === undefined ? {} : { signal };
  const before = signedUp;
  const current = await apiGet<SessionResponse>(API_PATHS.session(), options);
  if (current.user !== null && current.csrfToken !== null) {
    return { user: current.user, csrfToken: current.csrfToken };
  }
  if (signedUp !== before) return await readOrSignUp(signal);
  if (current.csrfToken === null) {
    throw new Error('the session endpoint returned no CSRF token, so no mutation can be made');
  }
  signingUp ??= signUp(current.csrfToken).finally(() => {
    signingUp = null;
  });
  return await signingUp;
}

/** Takes no signal: once sent, the server may have made the guest, and the next press needs that answer. */
async function signUp(csrfToken: string): Promise<TableSession> {
  let created: SessionResponse;
  try {
    created = await apiSend<SessionResponse>('POST', API_PATHS.guest(), {}, { csrfToken });
  } catch (cause) {
    if (cause instanceof ApiRequestError && cause.status === 429) {
      throw new SignupBusyError(cause.retryAfterSeconds);
    }
    throw cause;
  }
  if (created.user === null || created.csrfToken === null) {
    throw new Error('the guest endpoint answered without a user');
  }
  signedUp += 1;
  return { user: created.user, csrfToken: created.csrfToken };
}

let minting: Promise<TableSession | null> | null = null;

/**
 * One mint shared by every caller, so two quick answers make one guest. It takes no signal, because
 * one caller leaving must not cancel the mint another is waiting on. Null when minting failed.
 */
function sharedSession(): Promise<TableSession | null> {
  minting ??= ensureSession()
    .catch(() => null)
    .finally(() => {
      minting = null;
    });
  return minting;
}

/**
 * The CSRF token for a learner's write. When no guest can be minted (offline, or rate limited) it
 * falls back to the anonymous token, so the server still grades and the page says nothing was kept.
 */
export async function writeToken(signal?: AbortSignal): Promise<string | null> {
  const session = await sharedSession();
  if (session !== null) return session.csrfToken;
  if (signal?.aborted === true) return null;
  const anonymous = await fetchSession(signal === undefined ? {} : { signal });
  return anonymous.ok ? anonymous.data.csrfToken : null;
}
