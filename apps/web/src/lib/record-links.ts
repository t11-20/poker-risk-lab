/**
 * `/record`'s three lists as titles and topic names, not ids and slugs, and what to do next. Resolved
 * against `@prl/content`, the bundle the API also serves. An id the bundle lacks (a retired scenario)
 * prints as itself, unlinked. Server-only, because the whole bundle has no business in a client chunk.
 */

import { lessonById, lessonsInReadingOrder, scenarioById, scenarios } from '@prl/content';
import type { Lesson, ProgressResponse, Scenario } from '@prl/contracts';
import { DIFFICULTY_ORDER } from './lab-labels.ts';
import { buildCurriculum, topicLabel } from './learn-curriculum.ts';

export interface RecordEntry {
  readonly label: string;
  /** Null when there is no page for it. */
  readonly href: string | null;
}

export interface RecordLists {
  readonly topics: readonly RecordEntry[];
  readonly lessons: readonly RecordEntry[];
  readonly scenarios: readonly RecordEntry[];
}

/** Null when every one is finished. */
export interface RecordUpNext {
  readonly lesson: RecordEntry | null;
  readonly scenario: RecordEntry | null;
}

// `lessonHref` in `lib/learn-data.ts`, spelled out because that module reads the session cookie.
function lessonEntry(lesson: Pick<Lesson, 'id' | 'title'>): RecordEntry {
  return { label: lesson.title, href: `/learn/${encodeURIComponent(lesson.id)}` };
}

function scenarioEntry(scenario: Pick<Scenario, 'id' | 'title'>): RecordEntry {
  return { label: scenario.title, href: `/lab/${encodeURIComponent(scenario.id)}` };
}

/** The lesson `/learn` would offer this reader, and the easiest scenario they have not tried. */
export function recordUpNext(progress: ProgressResponse): RecordUpNext {
  const lessons = lessonsInReadingOrder();
  const { startHere } = buildCurriculum(
    lessons.map((lesson) => ({ ...lesson, completed: progress.lessonsCompleted.includes(lesson.id) })),
    { bundledOrder: lessons.map((lesson) => lesson.id), completionKnown: true },
  );
  const untried = scenarios().filter((scenario) => !progress.scenariosAttempted.includes(scenario.id));
  const [scenario] = DIFFICULTY_ORDER.flatMap((level) =>
    untried.filter((candidate) => candidate.difficulty === level),
  );
  return {
    lesson: startHere === null ? null : lessonEntry(startHere.summary),
    scenario: scenario === undefined ? null : scenarioEntry(scenario),
  };
}

/** In the API's order, never re-sorted, because a reordered list reads as a ranking. */
export function recordLists(progress: ProgressResponse): RecordLists {
  return {
    // `/learn` carries no anchor per topic, so a topic is an unlinked name.
    topics: progress.topicsTouched.map((topic) => ({ label: topicLabel(topic), href: null })),
    lessons: progress.lessonsCompleted.map((id) => {
      const lesson = lessonById(id);
      return lesson === null ? { label: id, href: null } : lessonEntry(lesson);
    }),
    scenarios: progress.scenariosAttempted.map((id) => {
      const scenario = scenarioById(id);
      return scenario === null ? { label: id, href: null } : scenarioEntry(scenario);
    }),
  };
}
