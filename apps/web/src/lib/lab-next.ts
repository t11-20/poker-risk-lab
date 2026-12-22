/**
 * Where "Next scenario" goes, and the lesson behind a scenario. The live `GET /content/scenarios` list
 * or the bundled `@prl/content` one, in the Lab index's level order. Server-only, because the whole
 * bundle has no business in a client chunk.
 */

import { lessonsInReadingOrder, scenarios } from '@prl/content';
import { inLevelOrder } from './lab-labels.ts';

/** Null for the last one, an unknown id or an empty list. A missing button, never a guessed destination. */
export function nextScenarioHref(
  id: string,
  live: readonly { readonly id: string; readonly difficulty: string }[] | null,
): string | null {
  const ordered = inLevelOrder(live ?? scenarios());
  const at = ordered.findIndex((candidate) => candidate.id === id);
  if (at < 0) return null;
  const next = ordered[at + 1];
  return next === undefined ? null : `/lab/${encodeURIComponent(next.id)}`;
}

/** The first lesson in reading order on the same topic, or null when no lesson teaches it. */
export function lessonForTopic(topic: string): { readonly href: string; readonly title: string } | null {
  const lesson = lessonsInReadingOrder().find((candidate) => candidate.topic === topic);
  return lesson === undefined
    ? null
    : { href: `/learn/${encodeURIComponent(lesson.id)}`, title: lesson.title };
}
