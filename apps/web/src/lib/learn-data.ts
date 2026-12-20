/**
 * Where the Learn screens get their content. Every loader tries the API and falls back to a typed
 * fixture, returning which source it used, so a screen showing sample data must say so.
 * "There is no API" (`isApiUnavailable`) or "wait" (a 429) selects the fixture. Any other failure
 * throws, and a 404 on one lesson id is `null`, a not-found page. No figure is fetched (ADR 0006), because
 * `learn-calculations.ts` computes them all.
 */

import type { ContentId, GlossaryResponse, LessonListResponse, LessonResponse } from '@prl/contracts';
import {
  LEARN_GLOSSARY_FIXTURE,
  LEARN_LESSON_LIST_FIXTURE,
  LEARN_LESSONS,
  lessonResponseFixture,
} from '@/fixtures/learn.ts';
import {
  API_PATHS,
  ApiRequestError,
  apiGet,
  isApiUnavailable,
  isContentRouteId,
  isMissingResource,
  isRateLimited,
  safeFetch,
} from './api.ts';
import type { FallbackReason } from './fallback.ts';
import { readerCallOptions } from './server-session.ts';

export const LEARN_PATH = '/learn';
export const GLOSSARY_PATH = '/learn/glossary';

export function lessonHref(lessonId: ContentId): string {
  return `${LEARN_PATH}/${encodeURIComponent(lessonId)}`;
}

export type LearnDataSource = 'api' | 'fixture';

export interface LearnData<T> {
  readonly data: T;
  readonly source: LearnDataSource;
  /** What a screen can show a reader. Null when the content is live. */
  readonly fallbackReason: FallbackReason | null;
}

function live<T>(data: T): LearnData<T> {
  return { data, source: 'api', fallbackReason: null };
}

function sampled<T>(data: T, text: string, cause: string): LearnData<T> {
  return { data, source: 'fixture', fallbackReason: { text, cause } };
}

const LESSONS_FALLBACK =
  'The content service is not reachable, so this index is listing the bundled copy of the ' +
  'curriculum. The lessons and their prerequisites are real; the read/unread marks are not yours.';

const LESSON_FALLBACK =
  'The content service is not reachable, so this lesson is the bundled copy. Every figure in it ' +
  'is still computed here, from the maths package, exactly as it would be with the API up.';

const GLOSSARY_FALLBACK =
  'The content service is not reachable, so these definitions are the bundled copy of the ' + 'glossary.';

const LESSONS_BUSY =
  'The content service is busy, so this index lists the bundled copy of the curriculum. Reload in ' +
  'about a minute. The read/unread marks are not yours.';

const LESSON_BUSY =
  'The content service is busy, so this lesson is the bundled copy. Every figure in it is still ' +
  'computed here, from the maths package. Reload in about a minute.';

const GLOSSARY_BUSY =
  'The content service is busy, so these definitions are the bundled copy of the glossary. Reload in ' +
  'about a minute.';

/** The bundled copy's notice for this failure, or null when the failure is not one it stands in for. */
function sampleText(error: ApiRequestError, offline: string, busy: string): string | null {
  if (isRateLimited(error)) return busy;
  return isApiUnavailable(error) ? offline : null;
}

export async function loadLessonList(): Promise<LearnData<LessonListResponse>> {
  const options = await readerCallOptions();
  const result = await safeFetch<LessonListResponse>(() =>
    apiGet<LessonListResponse>(API_PATHS.lessons(), options),
  );
  if (result.ok) return live(result.data);
  const text = sampleText(result.error, LESSONS_FALLBACK, LESSONS_BUSY);
  if (text === null) throw result.error;
  return sampled(LEARN_LESSON_LIST_FIXTURE, text, result.error.message);
}

/**
 * For a page that only decorates with progress: any answer the API gave means "unknown", while a defect
 * in this code still reaches the error boundary.
 */
export async function optionalProgress<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof ApiRequestError) return null;
    throw error;
  }
}

/** `null` when the API answers 404, or when there is no API and the fixture (9 of 17) lacks the body. */
export async function loadLesson(lessonId: ContentId): Promise<LearnData<LessonResponse> | null> {
  // Fastify sends a 404 past the param length cap and a 400 if the content pattern rejects the id.
  // Neither is an outage, so the request must not be made and the page gets the missing lesson.
  if (!isContentRouteId(lessonId)) return null;
  const result = await safeFetch<LessonResponse>(() => apiGet<LessonResponse>(API_PATHS.lesson(lessonId)));
  if (result.ok) return live(result.data);
  // The reader supplied this id, so "there is no such lesson" is an answer rather than a fault.
  if (isMissingResource(result.error)) return null;
  const text = sampleText(result.error, LESSON_FALLBACK, LESSON_BUSY);
  if (text === null) throw result.error;
  const fixture = lessonResponseFixture(lessonId);
  // A busy service may have the lesson, so it is not a not-found.
  if (fixture === null && isRateLimited(result.error)) throw result.error;
  if (fixture === null) return null;
  return sampled(fixture, text, result.error.message);
}

export async function loadGlossary(): Promise<LearnData<GlossaryResponse>> {
  const result = await safeFetch<GlossaryResponse>(() => apiGet<GlossaryResponse>(API_PATHS.glossary()));
  if (result.ok) return live(result.data);
  const text = sampleText(result.error, GLOSSARY_FALLBACK, GLOSSARY_BUSY);
  if (text === null) throw result.error;
  return sampled(LEARN_GLOSSARY_FIXTURE, text, result.error.message);
}

/** Derived from the fixture, so a new bundled body updates the index with no second edit. */
export const READABLE_LESSON_IDS: readonly ContentId[] = LEARN_LESSONS.map((lesson) => lesson.id);
