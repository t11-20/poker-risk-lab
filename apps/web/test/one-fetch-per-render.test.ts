/**
 * A dynamic route's title and body must come from one answer per resource. Two loads can disagree: the
 * tab can name the live lesson while the body falls back to the bundled copy. The legends reads are
 * independent, so all of them must be in flight before the first answer returns.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { API_PATHS, type LessonResponse } from '@prl/contracts';
import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import {
  type FetchCall,
  importPage,
  json,
  markup,
  outage,
  serverCache,
  withRequest,
  withStubbedFetch,
} from './page-render.ts';

interface RoutePage<P> {
  generateMetadata(props: P): Promise<Metadata>;
  default(props: P): Promise<ReactElement>;
}

type LessonProps = { readonly params: Promise<{ readonly lessonId: string }> };

// After page-render.ts, whose hooks resolve the `@/` imports inside these modules.
const { lessonResponseFixture } = await import('../src/fixtures/learn.ts');
const { LEARN_LESSONS } = await import('../src/fixtures/learn-lessons.ts');

const lessonPage = await importPage<RoutePage<LessonProps>>('../src/app/learn/[lessonId]/page.tsx');

const path = (call: FetchCall): string => new URL(call.url).pathname;

/** generateMetadata then the page, inside one request, as Next renders a route. */
function render<P>(page: RoutePage<P>, props: () => P): Promise<{ title: unknown; html: string }> {
  return withRequest(async () => {
    const metadata = await page.generateMetadata(props());
    return { title: metadata.title, html: markup(await page.default(props())) };
  });
}

describe('the harness memoises cache() per request, as Next does', () => {
  it('runs a cached function once within a request and again in the next one', async () => {
    let runs = 0;
    const once = serverCache((id: string) => {
      runs += 1;
      return Promise.resolve(id);
    });
    await withRequest(() => Promise.all([once('a'), once('a')]));
    assert.equal(runs, 1, 'two calls in one request ran twice');
    await withRequest(() => once('a'));
    assert.equal(runs, 2, 'a second request reused the first one’s answer');
    await once('a');
    assert.equal(runs, 3, 'a call outside any request was memoised');
  });
});

const LESSON = LEARN_LESSONS[0];
assert.ok(LESSON !== undefined, 'no bundled lesson to render');
const LESSON_ID = LESSON.id;
const LESSON_PATH = API_PATHS.lesson(LESSON_ID);
const LIVE_LESSON = lessonResponseFixture(LESSON_ID);
assert.ok(LIVE_LESSON !== null, `${LESSON_ID} has no bundled body`);
const LIVE_TITLE = 'A title only the live API serves';
const LIVE_ANSWER: LessonResponse = { ...LIVE_LESSON, lesson: { ...LIVE_LESSON.lesson, title: LIVE_TITLE } };

describe('/learn/[lessonId] loads its lesson once per render', () => {
  const lessonProps = (): LessonProps => ({ params: Promise.resolve({ lessonId: LESSON_ID }) });

  it('asks the API for the lesson once for the title and the body together', async () => {
    const { calls, title } = await withStubbedFetch(
      (call) => (path(call) === LESSON_PATH ? json(200, LIVE_ANSWER) : outage()),
      async (calls) => ({ calls, title: (await render(lessonPage, lessonProps)).title }),
    );
    assert.equal(title, LIVE_TITLE);
    assert.deepEqual(
      calls.map(path).filter((p) => p === LESSON_PATH),
      [LESSON_PATH],
      'the lesson was requested more than once',
    );
  });

  it('never titles the tab with the live lesson while the body is the bundled copy', async () => {
    let answered = 0;
    const { title, html } = await withStubbedFetch(
      (call) => {
        if (path(call) !== LESSON_PATH) return outage();
        answered += 1;
        return answered === 1 ? json(200, LIVE_ANSWER) : outage();
      },
      () => render(lessonPage, lessonProps),
    );
    assert.equal(title, LIVE_TITLE);
    assert.ok(html.includes(LIVE_TITLE), 'the body is not the lesson the title names');
    assert.ok(!html.includes('This lesson is the bundled copy'), 'the body fell back under a live title');
  });
});
