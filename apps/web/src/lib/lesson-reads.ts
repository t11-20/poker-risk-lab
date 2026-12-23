/**
 * Records that a learner finished a lesson, and says only what was recorded. Mirrors
 * `quiz-attempts.ts` in shape and in its failure-as-a-value rule. Only a press on the control at the
 * end of a lesson posts, never a page load. The route answers 200 and stores nothing without a
 * session, so a null `completedAt` in the reply means `'anonymous'`.
 */

import type { ContentId, LessonReadRequest, LessonReadResponse } from '@prl/contracts';
import { API_PATHS, apiSend, safeFetch } from './api.ts';
import { writeToken } from './guest-session.ts';

/** `'idle'` (not claimed) is distinct from `'anonymous'` (claimed but not stored). */
export type LessonReadOutcome =
  | { readonly state: 'idle' }
  | { readonly state: 'pending' }
  /** Only the write response carries a timestamp. The curriculum list carries a flag. */
  | { readonly state: 'recorded'; readonly completedAt: string | null }
  /** No guest could be minted, so there is no session to attach a read to. */
  | { readonly state: 'anonymous' }
  | { readonly state: 'unavailable' };

export type LessonReadState = LessonReadOutcome['state'];

export function shouldFocusLessonReadStatus(outcome: LessonReadOutcome, buttonHasFocus: boolean): boolean {
  return buttonHasFocus && outcome.state === 'recorded';
}

/**
 * Only a stored read goes on. Any other answer keeps the reader here, beside the note that says why.
 * A reader who chose another way out while the answer was coming keeps that choice.
 */
export function hrefAfterReading(
  outcome: LessonReadOutcome,
  nextHref: string | null,
  choseAnotherWay: boolean,
): string | null {
  return outcome.state === 'recorded' && !choseAnotherWay ? nextHref : null;
}

/** `completed: false` is valid on the wire, and this client never sends it. */
export const LESSON_READ_BODY: LessonReadRequest = Object.freeze({ completed: true });

/** The fallback for a guest that could not be minted. */
export const LESSON_READ_GUEST_NOTE =
  'Nothing was recorded, because a guest session could not be started; pressing again is safe.';

export const LESSON_READ_CONFIRMATION = 'Read.';

/** This client only posts `completed: true`, so a null completion means no user to write a row for. */
export function outcomeFor(response: LessonReadResponse): LessonReadOutcome {
  if (response.completedAt === null) return { state: 'anonymous' };
  return { state: 'recorded', completedAt: response.completedAt };
}

/**
 * Mints a guest first when there is no session, so the read is kept (`guest-session.ts`). Sent from
 * the browser only, because a server render holds neither the CSRF token nor its paired cookie.
 */
export async function submitLessonRead(
  lessonId: ContentId,
  signal?: AbortSignal,
): Promise<LessonReadOutcome> {
  const options = signal === undefined ? {} : { signal };
  const token = await writeToken(signal);
  if (token === null) return { state: 'unavailable' };

  const recorded = await safeFetch<LessonReadResponse>(() =>
    apiSend<LessonReadResponse>('POST', API_PATHS.lessonRead(lessonId), LESSON_READ_BODY, {
      ...options,
      csrfToken: token,
    }),
  );
  if (!recorded.ok) return { state: 'unavailable' };
  return outcomeFor(recorded.data);
}

/**
 * A function so no failure sentence claims a read. `'idle'` is empty because the
 * live region is in the DOM from the first render.
 */
export function lessonReadNote(outcome: Exclude<LessonReadOutcome, { state: 'recorded' }>): string {
  switch (outcome.state) {
    case 'idle':
      return '';
    case 'pending':
      return 'Recording that you finished this lesson…';
    case 'anonymous':
      return LESSON_READ_GUEST_NOTE;
    case 'unavailable':
      // "May", because a lost answer can follow a read the server did store.
      return 'That could not be confirmed, so this lesson may still be unread; pressing again is safe.';
  }
}
