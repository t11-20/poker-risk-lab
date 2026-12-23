/**
 * `/record`'s lists as titles and topic names, not ids and slugs, and what to do next. Resolved against
 * `@prl/content`, the bundle the API also serves. An id the bundle lacks (a retired scenario)
 * prints as itself, unlinked. Server-only, because the whole bundle has no business in a client chunk.
 */

import { lessonById, lessonsInReadingOrder, quizForLesson, scenarioById, scenarios } from '@prl/content';
import type { Lesson, ProgressResponse, Scenario } from '@prl/contracts';
import { inLevelOrder } from './lab-labels.ts';
import { buildCurriculum, topicLabel } from './learn-curriculum.ts';
import { LESSON_QUIZ_ID } from './lesson-contents.ts';
import { QUIZ_PLACE_PARAM } from './quiz-place.ts';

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

/** At most `LOOK_AGAIN_SHOWN` of each. `more` is a yes or no, because a number left reads as a score. */
export interface RecordAnotherLook {
  readonly quizQuestions: readonly RecordEntry[];
  readonly scenarios: readonly RecordEntry[];
  readonly more: boolean;
}

const LOOK_AGAIN_SHOWN = 3;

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
  const [scenario] = inLevelOrder(scenarios()).filter(
    (candidate) => !progress.scenariosAttempted.includes(candidate.id),
  );
  return {
    lesson: startHere === null ? null : lessonEntry(startHere.summary),
    scenario: scenario === undefined ? null : scenarioEntry(scenario),
  };
}

/**
 * Walks the bundle, not the ids, so the order is the reader's own and an id with no page drops out: it
 * could never be answered again, so it would never leave. A decision question has no answer to match, and
 * neither has a scenario chips cannot judge, which may still hold a miss from before it said so.
 */
export function recordAnotherLook(progress: ProgressResponse): RecordAnotherLook {
  const unmatched = progress.worthAnotherLook ?? { quizQuestions: [], scenarios: [] };
  const questions = lessonsInReadingOrder().flatMap((lesson) => {
    const quiz = quizForLesson(lesson.id);
    if (quiz === null) return [];
    const missed = unmatched.quizQuestions.filter((item) => item.quizId === quiz.id);
    return quiz.questions.flatMap((question, at) => {
      if (question.kind === 'decision' || !missed.some((item) => item.questionId === question.id)) return [];
      const place = String(at + 1);
      const { label, href } = lessonEntry(lesson);
      return [
        {
          label: `${label}, question ${place}`,
          href: `${href}?${QUIZ_PLACE_PARAM}=${place}#${LESSON_QUIZ_ID}`,
        },
      ];
    });
  });
  const spots = inLevelOrder(scenarios()).filter(
    ({ id, beyondTheCount }) => beyondTheCount === undefined && unmatched.scenarios.includes(id),
  );
  return {
    quizQuestions: questions.slice(0, LOOK_AGAIN_SHOWN),
    scenarios: spots.slice(0, LOOK_AGAIN_SHOWN).map(scenarioEntry),
    more: questions.length > LOOK_AGAIN_SHOWN || spots.length > LOOK_AGAIN_SHOWN,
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
