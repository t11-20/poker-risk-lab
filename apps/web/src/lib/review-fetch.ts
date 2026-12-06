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
 * Which screen one hand id gets. An id outside the hand route's pattern is a 400, or a 414 past the
 * router's cap; neither means the hand was looked up, so the injected fetch is not called.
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
