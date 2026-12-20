import {
  type ApiRequestError,
  isApiUnavailable,
  isMissingResource,
  isRateLimited,
  isResourceRouteId,
  isSignedOut,
  type SafeResult,
} from './api.ts';

/** Each cause needs its own sentence on screen. */
export type ReviewFallbackCause = 'unreachable' | 'signedOut' | 'busy';

export type ReviewState<R> =
  | { readonly state: 'live'; readonly review: R }
  /** The bundled copy carries this hand. Labelled on the page. */
  | {
      readonly state: 'sampled';
      readonly review: R;
      readonly cause: ReviewFallbackCause;
      readonly detail: string;
    }
  /** A 404, or an id the hand route will not look up. The only route to the not-found body. */
  | { readonly state: 'missing' }
  | { readonly state: 'unavailable'; readonly cause: ReviewFallbackCause; readonly detail: string };

/**
 * Skip fetching ids the API refuses before looking up the hand. The router sends a 404 past the
 * param length cap, and schema validation sends a 400 if the pattern rejects the id.
 */
export async function decideReview<R>(
  handId: string,
  fetchReview: (id: string) => Promise<SafeResult<R>>,
  fixtureFor: (id: string) => R | null,
): Promise<ReviewState<R>> {
  if (!isResourceRouteId(handId)) return { state: 'missing' };
  const result = await fetchReview(handId);
  if (result.ok) return { state: 'live', review: result.data };

  const error: ApiRequestError = result.error;
  // The API also answers 404 for somebody else's hand. To this reader it does not exist.
  if (isMissingResource(error)) return { state: 'missing' };
  // The per-session limit on this expensive read said to wait, which a reload shortly will do.
  if (isRateLimited(error)) return fallback(handId, 'busy', error, fixtureFor);
  // Anything else is a defect, for the error boundary with its request id.
  if (!isSignedOut(error) && !isApiUnavailable(error)) throw error;

  const cause: ReviewFallbackCause = isSignedOut(error) ? 'signedOut' : 'unreachable';
  return fallback(handId, cause, error, fixtureFor);
}

function fallback<R>(
  handId: string,
  cause: ReviewFallbackCause,
  error: ApiRequestError,
  fixtureFor: (id: string) => R | null,
): ReviewState<R> {
  const fixture = fixtureFor(handId);
  if (fixture !== null) return { state: 'sampled', review: fixture, cause, detail: error.message };
  return { state: 'unavailable', cause, detail: error.message };
}

/** Why the hand list shows its sample hands, or null when the failure is not one they stand in for. */
export function historyFallbackOf(error: unknown): 'busy' | 'unavailable' | null {
  if (isRateLimited(error)) return 'busy';
  return isApiUnavailable(error) ? 'unavailable' : null;
}

export function historySampleNote(cause: 'busy' | 'unavailable'): string {
  return cause === 'busy'
    ? 'The hand history service is busy, so these are sample hands. Reload in about a minute.'
    : 'The hand history service is unavailable, so these are sample hands.';
}
