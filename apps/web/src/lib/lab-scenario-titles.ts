/**
 * A scenario's title and question by id, from `scenarios()` in `@prl/content`, the list the routes
 * and the API both use. The offline fixtures carry different ids. Server-only, because it reads the
 * bundle with `node:fs`.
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
 * Content ids are the catalogue `generateStaticParams` enumerates. Fixture ids are the six offline
 * analyses, which are not in that catalogue. Any other id the build can prove is not a scenario.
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
 * Title of the document. `shown` is a copy the page is actually rendering; without one, the content
 * catalogue's title stands, and an id it does not carry is "not found".
 */
export function scenarioDocumentTitle(
  id: string,
  shown: { readonly title: string; readonly question: string } | null,
): { readonly title: string; readonly description?: string } {
  if (shown !== null) return { title: shown.title, description: shown.question };
  return scenarioPageMetadata(id);
}
