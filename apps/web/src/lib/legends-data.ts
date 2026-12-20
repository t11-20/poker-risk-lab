/**
 * AI Legends data loaders. Each tries the API and falls back to a typed fixture, and returns which
 * source it used, so a screen cannot show sample numbers as live. API paths come from `API_PATHS` in
 * `@prl/contracts`, and web routes and query parameters from `legend-links.ts`.
 */

import type {
  CompareProfilesRequest,
  CompareProfilesResponse,
  ComparisonRefusal,
  HandComparison,
  LearnFromProfileResponse,
  LegendDifficulty,
  LegendProfileCardDto,
  LegendProfilesResponse,
  ProfileStatsResponse,
} from '@prl/contracts';
import { COMPARISON_REFUSALS, MAX_COMPARE_TRIALS } from '@prl/contracts';
import {
  COMPARE_FIXTURE,
  COMPARE_SITUATION_FIXTURE,
  HAND_COMPARISON_FIXTURE,
  LEGEND_PROFILES_FIXTURE,
  learnFromFixture,
} from '@/fixtures/legends.ts';
import {
  API_PATHS,
  type ApiCallOptions,
  ApiRequestError,
  apiGet,
  apiSend,
  EXPENSIVE_READ_TIMEOUT_MS,
  isApiUnavailable,
  isMissingResource,
  isRateLimited,
  isResourceRouteId,
  isSignedOut,
  safeFetch,
  serverCsrfHandshake,
} from './api.ts';
import type { FallbackReason } from './fallback.ts';

export type LegendDataSource = 'api' | 'fixture';

/** Never data without its source. */
export interface LegendData<T> {
  readonly data: T;
  readonly source: LegendDataSource;
  readonly fallbackReason: FallbackReason | null;
}

function live<T>(data: T): LegendData<T> {
  return { data, source: 'api', fallbackReason: null };
}

function sampled<T>(data: T, text: string, cause: string): LegendData<T> {
  return { data, source: 'fixture', fallbackReason: { text, cause } };
}

const PROFILES_FALLBACK =
  'The live profiles could not be loaded, so these are the sample copies that ship with the app. ' +
  'The traits and disclaimers are real, but treat no figure here as live.';

const PROFILES_BUSY =
  'The profile service is busy, so these are the sample copies that ship with the app. Reload in ' +
  'about a minute. The traits and disclaimers are real, but treat no figure here as live.';

/** The bundled copy's notice for this failure, or null when the failure is not one it stands in for. */
function sampleText(error: ApiRequestError, offline: string, busy: string): string | null {
  if (isRateLimited(error)) return busy;
  return isApiUnavailable(error) ? offline : null;
}

export async function loadLegendProfiles(): Promise<LegendData<LegendProfilesResponse>> {
  const result = await safeFetch<LegendProfilesResponse>(() =>
    apiGet<LegendProfilesResponse>(API_PATHS.legendProfiles()),
  );
  if (result.ok) return live(result.data);
  const text = sampleText(result.error, PROFILES_FALLBACK, PROFILES_BUSY);
  if (text === null) throw result.error;
  return sampled(LEGEND_PROFILES_FIXTURE, text, result.error.message);
}

/** Null turns into a 404. */
export function findProfile(
  profiles: readonly LegendProfileCardDto[],
  profileId: string,
): LegendProfileCardDto | null {
  return profiles.find((profile) => profile.id === profileId) ?? null;
}

const LEARN_FALLBACK =
  'The profile service could not be reached, so the sections below use sample data that ships with ' +
  'the app, not your own play.';

const LEARN_BUSY =
  'The profile service is busy, so the sections below use sample data that ships with the app, not ' +
  'your own play. Reload in about a minute.';

/** Null only when the profile is missing from the fixture too, which the page turns into a 404. */
export async function loadLearnFromProfile(
  profileId: string,
): Promise<LegendData<LearnFromProfileResponse> | null> {
  // The profile route answers 404 past the router's length cap and 400 for ids rejected by PATTERNS.ID.
  // Check locally so either input reaches the page's missing state.
  if (!isResourceRouteId(profileId)) return null;
  const result = await safeFetch<LearnFromProfileResponse>(() =>
    apiGet<LearnFromProfileResponse>(API_PATHS.legendProfile(profileId)),
  );
  if (result.ok) return live(result.data);
  // The reader typed this id, so "no such profile" is data, not a fault.
  if (isMissingResource(result.error)) return null;
  const text = sampleText(result.error, LEARN_FALLBACK, LEARN_BUSY);
  if (text === null) throw result.error;
  const fixture = learnFromFixture(profileId);
  // A busy service may have the profile, so it is not a not-found.
  if (fixture === null && isRateLimited(result.error)) throw result.error;
  if (fixture === null) return null;
  return sampled(fixture, text, result.error.message);
}

const COMPARE_FALLBACK =
  'The comparison service could not be reached, so this is a sample spot that ships with the app. ' +
  'Its maths adds up, but it was not worked out for the styles you picked.';

const COMPARE_BUSY =
  'The comparison service is busy, so this is a sample spot that ships with the app. Reload in about ' +
  'a minute. The sample’s maths adds up, but it was not worked out for the styles you picked.';

export type CompareSituation = NonNullable<CompareProfilesRequest['situation']>;

export const COMPARE_SITUATION: CompareSituation = COMPARE_SITUATION_FIXTURE;

/**
 * The server's maximum, 40. A larger value is rejected as `invalid_request`. The page states that the
 * widest 95% interval over forty trials is about 15 points.
 */
const COMPARE_TRIALS = MAX_COMPARE_TRIALS;

/**
 * What one comparison request came to, before a page decides what to show for it. `error` is any
 * answer that is neither busy nor an outage; a caller with a reader-supplied id treats a 404 in it.
 */
export type ComparisonOutcome =
  | { readonly kind: 'ok'; readonly data: CompareProfilesResponse }
  | { readonly kind: 'busy'; readonly detail: string }
  | { readonly kind: 'unreachable'; readonly detail: string }
  | { readonly kind: 'error'; readonly error: ApiRequestError };

/**
 * A `POST` because it carries a whole situation, but a pure read, so a server render calls it.
 * `serverCsrfHandshake()` completes the double-submit for the render itself, anonymously, without
 * relaxing the check or touching the reader's credentials.
 */
export async function requestComparison(
  spot: Pick<CompareProfilesRequest, 'scenarioId' | 'situation'>,
  profileIds: readonly string[],
  difficulty: LegendDifficulty,
): Promise<ComparisonOutcome> {
  const request: CompareProfilesRequest = { ...spot, profileIds, difficulty, trials: COMPARE_TRIALS };
  const handshake = await serverCsrfHandshake();
  // A 429 on the handshake or the POST is the service being busy, not unreachable.
  if (handshake.outcome === 'rate_limited') return { kind: 'busy', detail: handshake.error.message };
  if (handshake.outcome !== 'ready') {
    return {
      kind: 'unreachable',
      detail: 'the API did not issue a CSRF token, so the comparison could not be requested',
    };
  }
  const result = await safeFetch<CompareProfilesResponse>(() =>
    apiSend<CompareProfilesResponse>('POST', API_PATHS.legendCompare(), request, {
      csrfToken: handshake.handshake.csrfToken,
      cookie: handshake.handshake.cookie,
    }),
  );
  if (result.ok) return { kind: 'ok', data: result.data };
  if (isRateLimited(result.error) || isShedding(result.error)) {
    return { kind: 'busy', detail: result.error.message };
  }
  if (isApiUnavailable(result.error)) return { kind: 'unreachable', detail: result.error.message };
  return { kind: 'error', error: result.error };
}

/**
 * A 503 that carries the API's own envelope came from a running API refusing for load: its cap on
 * comparisons, its calculation queue or its feature gate. A 503 without one is a proxy with no API behind it.
 */
function isShedding(error: ApiRequestError): boolean {
  return error.code === 'service_unavailable' && error.requestId !== null;
}

/** The bundled sample spot's comparison. Its fallback is the sample, which the page labels. */
export async function loadProfileComparison(input: {
  readonly profileIds: readonly string[];
  readonly difficulty: LegendDifficulty;
  readonly situation: CompareSituation;
}): Promise<LegendData<CompareProfilesResponse>> {
  const outcome = await requestComparison({ situation: input.situation }, input.profileIds, input.difficulty);
  if (outcome.kind === 'ok') return live(outcome.data);
  if (outcome.kind === 'busy') return sampled(COMPARE_FIXTURE, COMPARE_BUSY, outcome.detail);
  if (outcome.kind === 'unreachable') return sampled(COMPARE_FIXTURE, COMPARE_FALLBACK, outcome.detail);
  throw outcome.error;
}

const STATS_FALLBACK =
  'The measurement service could not be reached. This section shows a measured run of the model, and ' +
  'without the service there is no figure to show.';

const STATS_BUSY =
  'The measurement service is busy. This section shows a measured run of the model, so there is no ' +
  'figure to show until it answers. Reload in about a minute.';

/**
 * Not a `LegendData<T>`, because a measurement has no honest bundled stand-in, unlike the authored
 * material the other loaders fall back to. The shape has room for an absence and none for an invention.
 */
export type ProfileStatsData =
  | { readonly stats: ProfileStatsResponse; readonly unavailableReason: null }
  | { readonly stats: null; readonly unavailableReason: FallbackReason };

export async function loadProfileStats(profileId: string): Promise<ProfileStatsData> {
  const result = await safeFetch<ProfileStatsResponse>(() =>
    apiGet<ProfileStatsResponse>(API_PATHS.legendProfileStats(profileId)),
  );
  if (result.ok) return { stats: result.data, unavailableReason: null };
  // A 404 has already become the page's not-found screen. Anything else that is not an outage is a fault.
  const text = isMissingResource(result.error)
    ? STATS_FALLBACK
    : sampleText(result.error, STATS_FALLBACK, STATS_BUSY);
  if (text === null) throw result.error;
  return { stats: null, unavailableReason: { text, cause: result.error.message } };
}

/**
 * Every failure is its own sentence and never falls back to the worked example, so a reader never sees
 * somebody else's hand as their own. The sample lives only at `/legends/hand-review/demo`.
 */
export type HandComparisonProblem =
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'not-comparable'; readonly reason: string }
  | { readonly kind: 'busy' }
  | { readonly kind: 'unavailable'; readonly detail: string };

export type HandComparisonResult =
  | { readonly ok: true; readonly comparison: HandComparison }
  | { readonly ok: false; readonly problem: HandComparisonProblem };

const NOT_COMPARABLE_REASONS: Readonly<Record<ComparisonRefusal, string>> = {
  'hand-in-progress':
    'This hand is still being played. A review shows what every seat could see, so it waits until ' +
    'the hand is over.',
  'hand-interrupted':
    'This hand was interrupted before it finished, so it never reached a result and nobody won the ' +
    'pot. A review needs a hand played to the end.',
  'no-legend-in-hand':
    'No seat in this hand was played by one of the modelled styles, so there is nothing to compare against. ' +
    'Start a table from an AI Legends profile to get a hand to review.',
  'not-reproducible':
    'The saved record of this hand cannot be replayed step by step, so no figure here could be ' +
    'trusted. Nothing is shown rather than a guess.',
};

/** A refusal this build does not know falls back to the server's own message, never to another's sentence. */
export function notComparableReason(named: unknown, fallback: string): string {
  const known = COMPARISON_REFUSALS.find((refusal) => refusal === named);
  return known === undefined ? fallback : NOT_COMPARABLE_REASONS[known];
}

/**
 * The session travels via `readerCallOptions`, because the route is scoped to a seat the caller held.
 * Without it the API answers `not_authenticated`, reported as `signed-out`, never as "no such hand".
 */
export async function loadHandComparison(
  handId: string,
  options: ApiCallOptions = {},
): Promise<HandComparisonResult> {
  const result = await safeFetch<HandComparison>(() =>
    apiGet<HandComparison>(API_PATHS.legendHandComparison(handId), {
      ...options,
      // It prices every action not taken, so it is an expensive read.
      timeoutMs: EXPENSIVE_READ_TIMEOUT_MS,
    }),
  );
  if (result.ok) return { ok: true, comparison: result.data };

  const error = result.error;
  if (isSignedOut(error)) return { ok: false, problem: { kind: 'signed-out' } };
  if (isMissingResource(error)) return { ok: false, problem: { kind: 'not-found' } };
  if (error instanceof ApiRequestError && error.code === 'hand_not_comparable') {
    const reason = notComparableReason(error.fields?.['hand'], error.message);
    return { ok: false, problem: { kind: 'not-comparable', reason } };
  }
  if (isRateLimited(error)) return { ok: false, problem: { kind: 'busy' } };
  return { ok: false, problem: { kind: 'unavailable', detail: error.message } };
}

/** Only for `/legends/hand-review/demo`. Never a fallback, because a reader could not tell. */
export function demoHandComparison(): HandComparison {
  return HAND_COMPARISON_FIXTURE;
}

/** Three styles that disagree, because columns that agree teach the opposite of what the page is for. */
export const DEFAULT_COMPARE_PROFILE_IDS: readonly string[] = [
  'reading-pressure-specialist',
  'patient-technician',
  'disciplined-specialist',
];
