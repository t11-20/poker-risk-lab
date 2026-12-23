/**
 * The learner's own record from `GET /me/progress`, and what `/record` may claim about it.
 * Counted, never scored (`routes/progress.ts`). Nothing here divides a count into a percentage or
 * compares readings into a trend, and `unitsNetLifetime` keeps its sign. `loadRecord` reports a
 * missing session as its own state, not an outage.
 */

import { API_PATHS, type ProgressResponse } from '@prl/contracts';
import { apiGet, isApiUnavailable, isSignedOut, safeFetch } from './api.ts';

export const RECORD_PATH = '/record';

/** The reset sits far down the page on a phone, so a link that promises it opens there. */
export const RESET_ID = 'reset-units';
export const RESET_PATH = `${RECORD_PATH}#${RESET_ID}`;

/** Fixed order, reading to table play. Never sorted by size, which would make a leaderboard of one. */
export type RecordFigureName =
  | 'lessonsCompleted'
  | 'scenariosAttempted'
  | 'quizQuestionsAnswered'
  | 'handsPlayed'
  | 'unitsNetLifetime';

export const RECORD_FIGURES: readonly RecordFigureName[] = [
  'lessonsCompleted',
  'scenariosAttempted',
  'quizQuestionsAnswered',
  'handsPlayed',
  'unitsNetLifetime',
];

export const RECORD_LABELS: Readonly<Record<RecordFigureName, string>> = {
  lessonsCompleted: 'Lessons finished',
  scenariosAttempted: 'Scenarios tried',
  quizQuestionsAnswered: 'Quiz questions answered',
  handsPlayed: 'Hands played',
  unitsNetLifetime: 'Units, net, all time',
};

/** What was actually counted. Each sentence is the definition, not a description of the label. */
export const RECORD_EXPLANATIONS: Readonly<Record<RecordFigureName, string>> = {
  lessonsCompleted:
    'Lessons you read to the end. Opening one does not count. Re-reading one does not undo it.',
  scenariosAttempted: 'Scenarios where you chose an action. Each counts once.',
  quizQuestionsAnswered: 'Different questions you answered, right or wrong. Repeats count once.',
  handsPlayed:
    'Seats you held in hands that finished. A hand still in progress has not been played yet, which is also why it contributes nothing to the net figure on this page.',
  unitsNetLifetime:
    'All your hand results added up, in free practice units. It is not money or a balance. Short runs swing a lot, so this does not show how well you play.',
};

export type RecordState =
  | { readonly state: 'ready'; readonly progress: ProgressResponse }
  /** No session. The page says so and offers the way to get one, rather than showing zeroes. */
  | { readonly state: 'signedOut' }
  /** The service could not be reached. Zeroes here would be a lie about a real record. */
  | { readonly state: 'unavailable' };

/**
 * No fixture fallback, unlike every other read here, because a sample record would be invented history
 * under the reader's name. `options` comes from `lib/server-session.ts`.
 */
export async function loadRecord(options: Parameters<typeof apiGet>[1] = {}): Promise<RecordState> {
  const result = await safeFetch<ProgressResponse>(() =>
    apiGet<ProgressResponse>(API_PATHS.progress(), options),
  );
  if (result.ok) return { state: 'ready', progress: result.data };
  if (isSignedOut(result.error)) return { state: 'signedOut' };
  if (isApiUnavailable(result.error)) return { state: 'unavailable' };
  // A 404 or 500 is a defect, not a fact about the reader, so it is not folded into a state.
  throw result.error;
}
