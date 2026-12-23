/**
 * The typed fetch wrapper. Every request the web client makes goes through here.
 * Always `credentials: 'include'`, so a second origin never tempts anyone into a token in storage.
 * `x-csrf-token` on mutations only, never on a read. Failures carry the contract's `ErrorCode`, so
 * screens never branch on message text. Every call has a deadline, because these run in server renders.
 * No retries (a retried mutation is a duplicate) and no response re-validation (the API validates).
 */

import type { ApiError, DeleteAccountResponse, ErrorCode, SessionResponse } from '@prl/contracts';
import { ACCOUNT_DELETE_CONFIRMATION, API_PATHS, PATTERNS } from '@prl/contracts';

/** Re-exported, never re-declared, so the client cannot drift from the API's `/api/v1/…` prefix. */
export { API_PATHS, API_PREFIX } from '@prl/contracts';

/**
 * Empty in the browser, so requests go same-origin. The session cookie is `__Host-` with no `Domain`
 * and is only sent back to the host that set it. Absolute on the server, where `fetch` cannot resolve a
 * relative URL. `PRL_API_ORIGIN` has no `NEXT_PUBLIC_` prefix so it is read at boot, not inlined at build.
 */
export const API_ORIGIN =
  typeof window === 'undefined' ? (process.env['PRL_API_ORIGIN'] ?? 'http://localhost:3001') : '';

/** For reads answered from the database or content. Short, because every screen can render a fixture. */
export const REQUEST_TIMEOUT_MS = 4_000;

/**
 * For endpoints that compute their answer. A hand review re-runs the Coach within the API's
 * `DEFAULT_ANALYSIS_BUDGET_MS`, which also cuts its last task short, so this covers that budget and the
 * network; `y1-review-deadline.test.ts` holds the two apart. Not the default, or a hung API would hold
 * every page this long.
 */
export const EXPENSIVE_READ_TIMEOUT_MS = 15_000;

const MUTATING_METHODS: readonly string[] = ['POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * `'transport'` is not an `ErrorCode`. It means no usable answer arrived (no handler was reached, or the
 * body failed mid-read), so callers can fall back.
 */
export class ApiRequestError extends Error {
  override readonly name = 'ApiRequestError';
  readonly status: number;
  readonly code: ErrorCode | 'transport';
  readonly requestId: string | null;
  readonly fields: Readonly<Record<string, string>> | null;
  /** Seconds until a refused caller may try again, or null when the answer did not say. */
  readonly retryAfterSeconds: number | null;

  constructor(input: {
    readonly message: string;
    readonly status: number;
    readonly code: ErrorCode | 'transport';
    readonly requestId?: string | null;
    readonly fields?: Readonly<Record<string, string>> | null;
    readonly retryAfterSeconds?: number | null;
  }) {
    super(input.message);
    this.status = input.status;
    this.code = input.code;
    this.requestId = input.requestId ?? null;
    this.fields = input.fields ?? null;
    this.retryAfterSeconds = input.retryAfterSeconds ?? null;
  }
}

/**
 * True when nothing routed the request (`'transport'`) or the API said it cannot serve (503, 501, 5xx).
 * A 404 is deliberately excluded, because counting it hides a wrong path behind fixtures.
 * Single-resource callers use `isMissingResource`.
 */
export function isApiUnavailable(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return false;
  if (error.code === 'transport') return true;
  if (error.code === 'service_unavailable') return true;
  return error.status === 501 || error.status >= 502;
}

/**
 * Only for a path carrying a reader-supplied id. Never for a collection, where a 404 can only mean a
 * routing failure (`apps/api/test/web-api-paths.test.ts` checks every path resolves).
 */
export function isMissingResource(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 404;
}

/**
 * A 429 `rate_limited`. Not an outage: the service answered, and said to wait. A page with a
 * bundled sample shows it instead of the error boundary.
 */
export function isRateLimited(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 429 && error.code === 'rate_limited';
}

const CONTENT_ROUTE_ID = new RegExp(PATTERNS.CONTENT_ID);
const RESOURCE_ROUTE_ID = new RegExp(PATTERNS.ID);

/**
 * Fastify routes a path param past `maxParamLength` to the 404 handler before the schema runs.
 * The cap matches `PATTERNS.ID`. `PATTERNS.CONTENT_ID` allows longer ids.
 */
function routedParamMaxLength(): number {
  const bound = /\{0,(\d+)\}\$$/u.exec(PATTERNS.ID)?.[1];
  if (bound === undefined) throw new Error('PATTERNS.ID no longer states its length bound');
  return 1 + Number(bound);
}

const ROUTED_PARAM_MAX = routedParamMaxLength();

export function isContentRouteId(id: string): boolean {
  return id.length <= ROUTED_PARAM_MAX && CONTENT_ROUTE_ID.test(id);
}

export function isResourceRouteId(id: string): boolean {
  return RESOURCE_ROUTE_ID.test(id);
}

/**
 * Both 401 codes. `not_authenticated` is no usable cookie, `session_expired` is a cookie this deployment
 * signed whose session is gone. Matching only the first would send old cookies to the error boundary.
 * This picks which screen to draw and decides no trust.
 */
export function isSignedOut(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return false;
  return error.code === 'not_authenticated' || error.code === 'session_expired';
}

/**
 * A 400 `invalid_request` naming only the cursor, so `/review?cursor=zzz` is a screen, not a 500.
 * Kept this narrow so a 400 on any other field still reaches the boundary.
 */
export function isRejectedCursor(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return false;
  if (error.status !== 400 || error.code !== 'invalid_request') return false;
  const fields = error.fields;
  return fields !== null && CURSOR_FIELDS.some((field) => Object.hasOwn(fields, field));
}

/**
 * `query.cursor` is the route's refusal of a cursor it did not mint. `querystring.cursor` is the schema's,
 * from `fieldsFromValidation` prefixing Fastify's `validationContext`.
 */
const CURSOR_FIELDS: readonly string[] = ['query.cursor', 'querystring.cursor'];

function readApiError(body: unknown): ApiError['error'] | null {
  if (typeof body !== 'object' || body === null) return null;
  const envelope = (body as { readonly error?: unknown }).error;
  if (typeof envelope !== 'object' || envelope === null) return null;
  const { code, message, requestId, fields, retryAfterSeconds } = envelope as {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly requestId?: unknown;
    readonly fields?: unknown;
    readonly retryAfterSeconds?: unknown;
  };
  if (typeof code !== 'string' || typeof message !== 'string' || typeof requestId !== 'string') {
    return null;
  }
  const parsed: ApiError['error'] = {
    code: code as ErrorCode,
    message,
    requestId,
    ...(typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? { retryAfterSeconds }
      : {}),
  };
  if (typeof fields === 'object' && fields !== null) {
    return { ...parsed, fields: fields as Readonly<Record<string, string>> };
  }
  return parsed;
}

export interface ApiCallOptions {
  /** Mutations only. */
  readonly csrfToken?: string;
  /**
   * The reader's session cookie as one `name=value` pair, for a server render only.
   * It cannot reach another host (every URL is `API_ORIGIN` plus an `API_PATHS` path), it is ignored
   * where `window` exists, and its only producer `readerCallOptions` puts in the session cookie alone.
   */
  readonly cookie?: string;
  /** Defaults to `no-store`. */
  readonly cache?: RequestCache;
  readonly timeoutMs?: number;
  /** Composed with the timeout, never replacing it, so cancelling does not also drop the deadline. */
  readonly signal?: AbortSignal;
}

/** `AbortSignal.any` so neither the deadline nor the caller's signal can disable the other. */
function abortSignalFor(options: ApiCallOptions): AbortSignal {
  const deadline = AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  if (options.signal === undefined) return deadline;
  return AbortSignal.any([deadline, options.signal]);
}

/**
 * The API answers an unregistered route and a missing id with the same envelope, so this prints the
 * path for the developer. Development only.
 */
function warnOnNotFound(method: string, path: string): void {
  if (process.env.NODE_ENV === 'production') return;
  console.error(
    `[api] ${method} ${path} → 404. Nothing is registered at that path, or the id in it does not exist. ` +
      'Every path this client emits must come from API_PATHS in @prl/contracts, and ' +
      'apps/api/test/web-api-paths.test.ts asserts each one resolves — so a 404 here is a client bug ' +
      'until that test says otherwise.',
  );
}

/** Screens print `ApiRequestError.message`, so these are for the reader. `logFailure` keeps the rest. */
const NO_ANSWER = 'The app could not reach its server. Check your connection and try again.';
const UNREADABLE_ANSWER = 'The server sent an answer the app could not read. Try again in a moment.';

/** Server renders only, because a browser logs its own failed requests. No path, which can hold an id. */
function logFailure(what: string): void {
  if (typeof window === 'undefined') console.error(`[api] ${what}`);
}

/** `init` is built conditionally because `exactOptionalPropertyTypes` rejects `{ body: undefined }`. */
async function call<T>(method: string, path: string, body: unknown, options: ApiCallOptions): Promise<T> {
  return (await callWithHeaders<T>(method, path, body, options)).data;
}

async function callWithHeaders<T>(
  method: string,
  path: string,
  body: unknown,
  options: ApiCallOptions,
): Promise<{ readonly data: T; readonly headers: Headers }> {
  const url = `${API_ORIGIN}${path}`;
  const headers: Record<string, string> = { accept: 'application/json' };
  const mutating = MUTATING_METHODS.includes(method);
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (mutating && options.csrfToken !== undefined) headers['x-csrf-token'] = options.csrfToken;
  // Server renders only. Gated on `window`, not an option, so no call site can opt a browser into it.
  if (options.cookie !== undefined && typeof window === 'undefined') headers['cookie'] = options.cookie;

  const init: RequestInit = {
    method,
    headers,
    credentials: 'include',
    cache: options.cache ?? 'no-store',
    signal: abortSignalFor(options),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };

  // In a browser the target is the page's own origin and whatever routes the API prefix there.
  const target = API_ORIGIN === '' ? 'this origin' : API_ORIGIN;
  const failure = (cause: unknown): string =>
    cause instanceof Error ? cause.message : 'unknown transport failure';

  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (cause) {
    // No handler was reached, so there is no code or request id.
    logFailure(`could not reach the API at ${target}: ${failure(cause)}`);
    throw new ApiRequestError({ message: NO_ANSWER, status: 0, code: 'transport' });
  }

  if (response.status === 204) {
    notifyMutationAccepted(mutating);
    return { data: undefined as T, headers: response.headers };
  }

  // The deadline and the reader's signal still run while the body streams, and a raw DOMException
  // escapes `safeFetch`, whose callers render its value and do not catch.
  let text: string;
  try {
    text = await response.text();
  } catch (cause) {
    logFailure(`the API at ${target} stopped sending its response: ${failure(cause)}`);
    throw new ApiRequestError({ message: NO_ANSWER, status: 0, code: 'transport' });
  }
  let parsed: unknown = null;
  if (text !== '') {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (response.status === 404) warnOnNotFound(method, path);

  if (!response.ok) {
    const envelope = readApiError(parsed);
    if (envelope === null) {
      logFailure(`a ${method} got status ${response.status} with no error envelope`);
      throw new ApiRequestError({
        message: UNREADABLE_ANSWER,
        status: response.status,
        code: 'internal_error',
      });
    }
    throw new ApiRequestError({
      message: envelope.message,
      status: response.status,
      code: envelope.code,
      requestId: envelope.requestId,
      fields: envelope.fields ?? null,
      retryAfterSeconds: envelope.retryAfterSeconds ?? null,
    });
  }

  if (parsed === null) {
    logFailure(`a ${method} got status ${response.status} with a body that is not JSON`);
    throw new ApiRequestError({
      message: UNREADABLE_ANSWER,
      status: response.status,
      code: 'internal_error',
    });
  }
  // After the last throw, so nothing that failed is announced as having happened.
  notifyMutationAccepted(mutating);
  return { data: parsed as T, headers: response.headers };
}

export function apiGet<T>(path: string, options: ApiCallOptions = {}): Promise<T> {
  return call<T>('GET', path, undefined, options);
}

/** The CSRF token is never defaulted. Without one the server answers `csrf_failed`, visibly. */
export function apiSend<T>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  options: ApiCallOptions = {},
): Promise<T> {
  return call<T>(method, path, body, options);
}

/**
 * A handled call as a value. Rendering a fallback is the normal path here, and a throw in a server
 * component takes the whole route to `error.tsx`. Mutations the reader asked for keep the throwing form.
 */
export type SafeResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ApiRequestError };

/** Catches only `ApiRequestError`. Any other error is a client bug and must stay loud. */
export async function safeFetch<T>(run: () => Promise<T>): Promise<SafeResult<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (cause) {
    if (cause instanceof ApiRequestError) return { ok: false, error: cause };
    throw cause;
  }
}

/**
 * What a failed write may say it did. Only the API's own refusal, which carries a request id, proves that
 * nothing changed: a request that got no answer may still have been carried out.
 */
export function failedWrite(error: ApiRequestError, refused: string, unanswered: string): string {
  return error.requestId === null ? unanswered : `${error.message} ${refused}`;
}

/** No query string. The cookie identifies the session, and identity in a URL ends up in logs. */
export function fetchSession(options: ApiCallOptions = {}): Promise<SafeResult<SessionResponse>> {
  return safeFetch<SessionResponse>(() => apiGet<SessionResponse>(API_PATHS.session(), options));
}

/**
 * The confirmation phrase is supplied here so the body cannot drift from the contract. The reader's
 * own consent is checked first in `DeleteAccount.tsx`. Non-throwing, since 401, 409 and transport
 * failure are all screens.
 */
export function deleteAccount(csrfToken: string): Promise<SafeResult<DeleteAccountResponse>> {
  return safeFetch<DeleteAccountResponse>(() =>
    apiSend<DeleteAccountResponse>(
      'POST',
      API_PATHS.accountDelete(),
      { confirm: ACCOUNT_DELETE_CONFIRMATION },
      { csrfToken },
    ),
  );
}

/**
 * A module-level set, not a `CustomEvent`, so page scripts cannot dispatch it and no event name can be
 * mistyped. Browser only.
 */
const mutationListeners = new Set<() => void>();

/**
 * Fires after any accepted mutation so the shell re-reads `GET /auth/session`. It carries no figure,
 * so the session endpoint stays the one authority for units. Reads do not fire it, so there is no loop.
 */
function notifyMutationAccepted(mutating: boolean): void {
  if (!mutating) return;
  // Module state is per process, so on the server one request's listeners could fire for another's.
  if (typeof window === 'undefined') return;
  for (const listener of [...mutationListeners]) listener();
}

/**
 * A settled hand moves units over the socket, which HTTP never sees. The caller
 * says only that the session may have moved.
 */
export function notifySessionChanged(): void {
  notifyMutationAccepted(true);
}

/** A no-op unsubscribe on the server, so callers need no `typeof window` guard. */
export function subscribeToAcceptedMutations(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

/** `__Host-` prefixed in production, plain outside. */
const CSRF_COOKIE_NAMES: readonly string[] = ['__Host-prl_csrf', 'prl_csrf'];

/**
 * A CSRF pair this process mints for itself, for endpoints that are reads wearing a POST
 * (`POST /api/v1/legends/compare`). The handshake is not a user credential.
 * Never combine it with the reader's cookies. Forwarding the reader's CSRF secret would let a render
 * act as them, which is the forgery the check exists to prevent.
 */
export interface ServerCsrfHandshake {
  readonly csrfToken: string;
  /** The secret cookie the token was derived from, as one `name=value` pair. */
  readonly cookie: string;
}

/**
 * `unavailable` is no usable pair: the browser, a transport failure, a non-429 error, or a
 * response that did not set this deployment's CSRF cookie. A 429 stays `rate_limited`, because
 * folding it into "no pair" makes a busy service look unreachable.
 */
export type ServerCsrfHandshakeResult =
  | { readonly outcome: 'ready'; readonly handshake: ServerCsrfHandshake }
  | { readonly outcome: 'rate_limited'; readonly error: ApiRequestError }
  | { readonly outcome: 'unavailable' };

/** Only the API's own CSRF cookie names are accepted. */
export async function serverCsrfHandshake(options: ApiCallOptions = {}): Promise<ServerCsrfHandshakeResult> {
  if (typeof window !== 'undefined') return { outcome: 'unavailable' };
  const result = await safeFetch(() =>
    callWithHeaders<SessionResponse>('GET', API_PATHS.session(), undefined, options),
  );
  if (!result.ok) {
    if (isRateLimited(result.error)) return { outcome: 'rate_limited', error: result.error };
    return { outcome: 'unavailable' };
  }
  const token = result.data.data.csrfToken;
  if (token === null) return { outcome: 'unavailable' };
  for (const raw of result.data.headers.getSetCookie()) {
    const pair = raw.split(';', 1)[0] ?? '';
    const name = pair.slice(0, pair.indexOf('='));
    if (CSRF_COOKIE_NAMES.includes(name)) {
      return { outcome: 'ready', handshake: { csrfToken: token, cookie: pair } };
    }
  }
  return { outcome: 'unavailable' };
}
