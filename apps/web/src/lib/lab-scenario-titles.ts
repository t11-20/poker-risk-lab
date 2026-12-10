/**
 * Titles and which body a Lab scenario link shows, from the catalogue the API serves. Fixture ids
 * are classified here too. The page asks `scenarioPageFor` for the document and the body, so the
 * two cannot be decided apart. Server-only: the catalogue is read with `node:fs`.
 */

import { scenarios } from '@prl/content';
import type { ScenarioResponse } from '@prl/contracts';
import { scenarioFixture } from '../fixtures/scenarios.ts';
import { API_PATHS, isApiUnavailable, isMissingResource, isRateLimited, type SafeResult } from './api.ts';

/**
 * Whether a Lab page serves its bundled copy instead of the error boundary. A 429 counts, because
 * the copy is still worth reading while the service says wait; a 404, auth failure or 500 does not.
 */
export function listFallsBackToBundle(error: unknown): boolean {
  return isApiUnavailable(error) || isRateLimited(error);
}

/** Why a bundled copy is shown. `busy` is a 429, which can say when to try again; an outage cannot. */
export type FallbackCause = 'busy' | 'unreachable';

export function fallbackCause(error: unknown): FallbackCause {
  return isRateLimited(error) ? 'busy' : 'unreachable';
}

export interface ScenarioTitle {
  readonly id: string;
  readonly title: string;
  readonly question: string;
}

export type ScenarioIdKind = 'content' | 'fixture' | 'unknown';

export function bundledScenarioTitle(id: string): ScenarioTitle | null {
  const scenario = scenarios().find((candidate) => candidate.id === id);
  if (scenario === undefined) return null;
  return { id: scenario.id, title: scenario.title, question: scenario.question };
}

/**
 * Content ids are the catalogue the API serves. Fixture ids are the six offline analyses, which are
 * not in that catalogue. Any other id this build can prove is not a scenario.
 */
export function classifyScenarioId(id: string): ScenarioIdKind {
  if (bundledScenarioTitle(id) !== null) return 'content';
  if (scenarioFixture(id) !== null) return 'fixture';
  return 'unknown';
}

/**
 * What the loader found. `live` and `sampled` carry the scenario that will be on the page; the
 * other two mean nothing was loaded.
 */
export type LoadedScenarioState =
  | { readonly state: 'live' | 'sampled'; readonly title: string; readonly question: string }
  | { readonly state: 'missing' }
  | { readonly state: 'unavailable'; readonly cause: FallbackCause };

export type ScenarioPageDecision =
  | { readonly body: 'scenario'; readonly title: string; readonly description: string }
  | { readonly body: 'not-found'; readonly title: string; readonly description?: string }
  | {
      readonly body: 'unavailable';
      readonly title: string;
      readonly description: string;
      readonly cause: FallbackCause;
    };

/**
 * Which body a scenario link shows, and the title of that page. A loaded scenario is named after
 * itself. With nothing loaded, a catalogue id keeps its name — the unavailable screen when the
 * service could not be asked, otherwise not found — and any other id is not found, so a fixture
 * title never labels a copy that is not shown.
 */
export function decideScenarioPage(id: string, loaded: LoadedScenarioState): ScenarioPageDecision {
  if (loaded.state === 'live' || loaded.state === 'sampled') {
    return { body: 'scenario', title: loaded.title, description: loaded.question };
  }
  const named = bundledScenarioTitle(id);
  if (named === null) return { body: 'not-found', title: 'Scenario not found' };
  if (loaded.state === 'unavailable') {
    return { body: 'unavailable', title: named.title, description: named.question, cause: loaded.cause };
  }
  return { body: 'not-found', title: named.title, description: named.question };
}

/** The loader's scenario, as much of it as the title needs. The page's response is wider. */
interface ScenarioCarrier {
  readonly scenario: { readonly title: string; readonly question: string };
}

/** What the page's loader returns. `R` is the response the scenario body renders unchanged. */
export type ScenarioLoad<R extends ScenarioCarrier> =
  | { readonly state: 'live'; readonly response: R }
  | {
      readonly state: 'sampled';
      readonly response: R;
      readonly detail: string;
      readonly cause: FallbackCause;
    }
  | { readonly state: 'missing' }
  | { readonly state: 'unavailable'; readonly detail: string; readonly cause: FallbackCause };

/** The document head. Description is absent, not empty, when the page has nothing to describe. */
export type ScenarioDocument = { readonly title: string; readonly description?: string };

export type ScenarioPageForResult<R extends ScenarioCarrier> =
  | {
      readonly body: 'scenario';
      readonly metadata: { readonly title: string; readonly description: string };
      readonly presentation: 'live' | 'sampled';
      readonly response: R;
      /** Why the bundled copy is shown, or null for a live scenario. */
      readonly cause: FallbackCause | null;
    }
  | {
      readonly body: 'not-found';
      readonly metadata: ScenarioDocument;
    }
  | {
      readonly body: 'unavailable';
      readonly metadata: { readonly title: string; readonly description: string };
      readonly detail: string;
      readonly cause: FallbackCause;
    };

function viewOf<R extends ScenarioCarrier>(loaded: ScenarioLoad<R>): LoadedScenarioState {
  if (loaded.state === 'live' || loaded.state === 'sampled') {
    return {
      state: loaded.state,
      title: loaded.response.scenario.title,
      question: loaded.response.scenario.question,
    };
  }
  if (loaded.state === 'unavailable') return { state: 'unavailable', cause: loaded.cause };
  return { state: loaded.state };
}

function documentFor(decision: ScenarioPageDecision): ScenarioDocument {
  if (decision.description === undefined) return { title: decision.title };
  return { title: decision.title, description: decision.description };
}

function pageFromLoad<R extends ScenarioCarrier>(
  decision: ScenarioPageDecision,
  loaded: ScenarioLoad<R> | null,
): ScenarioPageForResult<R> {
  if (decision.body === 'scenario') {
    if (loaded === null || (loaded.state !== 'live' && loaded.state !== 'sampled')) {
      throw new Error('scenario body requires a loaded scenario');
    }
    return {
      body: 'scenario',
      metadata: { title: decision.title, description: decision.description },
      presentation: loaded.state,
      response: loaded.response,
      cause: loaded.state === 'sampled' ? loaded.cause : null,
    };
  }
  if (decision.body === 'unavailable') {
    if (loaded === null || loaded.state !== 'unavailable') {
      throw new Error('unavailable body requires the unavailable load');
    }
    return {
      body: 'unavailable',
      metadata: { title: decision.title, description: decision.description },
      detail: loaded.detail,
      cause: loaded.cause,
    };
  }
  return {
    body: 'not-found',
    metadata: documentFor(decision),
  };
}

/**
 * A 404 is missing even when a fixture exists, because the API refused that id. Only an outage or a
 * 429 may show the injected fixture, and any other failure is rethrown as the same error.
 */
export function decideScenarioLoad<R extends ScenarioCarrier>(
  id: string,
  result: SafeResult<R>,
  fixtureFor: (id: string) => R | null,
): ScenarioLoad<R> {
  if (result.ok) return { state: 'live', response: result.data };
  const error = result.error;
  if (isMissingResource(error)) return { state: 'missing' };
  if (!listFallsBackToBundle(error)) throw error;
  const cause = fallbackCause(error);
  const fixture = fixtureFor(id);
  if (fixture !== null) return { state: 'sampled', response: fixture, detail: error.message, cause };
  return { state: 'unavailable', detail: error.message, cause };
}

/**
 * The page's loader. The fetch is injected so a test can see which id was requested; the fixture
 * is the copy that ships with the app, which the caller cannot swap for another lookup.
 */
export async function loadLabScenario(
  id: string,
  fetchScenario: (path: string) => SafeResult<ScenarioResponse> | Promise<SafeResult<ScenarioResponse>>,
): Promise<ScenarioLoad<ScenarioResponse>> {
  return decideScenarioLoad(id, await fetchScenario(API_PATHS.scenario(id)), scenarioFixture);
}

/**
 * Which body and which document one id gets. An id this build cannot name is not fetched: the
 * release ships one catalogue in both images, so a dead API is not asked about it.
 */
export async function scenarioPageFor<R extends ScenarioCarrier>(
  id: string,
  load: (id: string) => Promise<ScenarioLoad<R>> | ScenarioLoad<R>,
): Promise<ScenarioPageForResult<R>> {
  if (classifyScenarioId(id) === 'unknown') {
    return pageFromLoad(decideScenarioPage(id, { state: 'missing' }), null);
  }
  const loaded = await load(id);
  return pageFromLoad(decideScenarioPage(id, viewOf(loaded)), loaded);
}
