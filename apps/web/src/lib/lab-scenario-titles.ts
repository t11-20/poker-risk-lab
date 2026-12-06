/**
 * Titles and the Lab page's choice of body, from the same `@prl/content` catalogue the API serves.
 * The six offline analyses carry different ids and are classified here too. Server-only: the
 * catalogue is read with `node:fs`.
 */

import { scenarios } from '@prl/content';
import { scenarioFixture } from '../fixtures/scenarios.ts';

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

/** Content catalogue only. A fixture id has no row here, so this says "not found" for one. */
export function scenarioPageMetadata(id: string): { readonly title: string; readonly description?: string } {
  const found = bundledScenarioTitle(id);
  if (found === null) return { title: 'Scenario not found' };
  return { title: found.title, description: found.question };
}

/**
 * What the loader found. `live` and `sampled` carry the scenario that will be on the page; the
 * other two mean nothing was loaded.
 */
export type LoadedScenarioState =
  | { readonly state: 'live' | 'sampled'; readonly title: string; readonly question: string }
  | { readonly state: 'missing' }
  | { readonly state: 'unavailable' };

export type ScenarioPageDecision =
  | { readonly body: 'scenario'; readonly title: string; readonly description: string }
  | { readonly body: 'not-found'; readonly title: string; readonly description?: string }
  | { readonly body: 'unavailable'; readonly title: string; readonly description: string };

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
  if (named === null) return { body: 'not-found', title: scenarioPageMetadata(id).title };
  if (loaded.state === 'unavailable') {
    return { body: 'unavailable', title: named.title, description: named.question };
  }
  return { body: 'not-found', title: named.title, description: named.question };
}
