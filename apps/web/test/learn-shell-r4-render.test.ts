import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import {
  type FetchAnswer,
  importPage,
  json,
  markup,
  outage,
  withReaderRequest,
  withStubbedFetch,
} from './page-render.ts';

const { LEARN_LESSON_LIST_FIXTURE, lessonResponseFixture } = await import('../src/fixtures/learn.ts');
const learn = await importPage<{ default(): Promise<ReactElement> }>('../src/app/learn/page.tsx');
const lesson = await importPage<{
  default(props: { params: Promise<{ lessonId: string }> }): Promise<ReactElement>;
}>('../src/app/learn/[lessonId]/page.tsx');
const lessonId = 'pot-odds';
const lessonPath = '/learn/pot-odds';
const liveLesson = lessonResponseFixture(lessonId);
assert.ok(liveLesson !== null);
const readList = {
  lessons: LEARN_LESSON_LIST_FIXTURE.lessons.map((summary) => ({
    ...summary,
    completed: summary.id === lessonId,
  })),
};
const member = { prl_session: 'test-reader' };
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

const liveResponses: FetchAnswer = (call) => {
  const path = new URL(call.url).pathname;
  if (path === API_PATHS.lesson(lessonId)) return json(200, liveLesson);
  if (path === API_PATHS.lessons()) return json(200, readList);
  throw new Error(`Unexpected request: ${call.url}`);
};

const renderLesson = (cookies: Readonly<Record<string, string>> = member) =>
  withReaderRequest(lessonPath, cookies, async () =>
    markup(await lesson.default({ params: Promise.resolve({ lessonId }) })),
  );

it('shows a read lesson on both screens from the same per-reader list', async () => {
  await withStubbedFetch(liveResponses, async (calls) => {
    const index = await withReaderRequest('/learn', member, async () => markup(await learn.default()));
    assert.match(index, />read<\/span>/u);
    const detail = await renderLesson();
    assert.match(detail, />read<\/span>/u, 'the lesson header carries the same read chip');
    assert.match(detail, /role="status"[^>]*>[^<]*Recorded/u);
    assert.match(detail, /href="\/record">See your record<\/a>/u);
    assert.doesNotMatch(detail, /I have finished|<time/u, 'no repeat button or invented timestamp');
    const listReads = calls.filter((call) => new URL(call.url).pathname === API_PATHS.lessons());
    assert.deepEqual(
      listReads.map((call) => call.cookie),
      ['prl_session=test-reader', 'prl_session=test-reader'],
    );
    assert.ok(
      calls.every((call) => call.method === 'GET'),
      'rendering does not record a read',
    );
  });
});

it('offers the completion action when no reader or live completion can be established', async () => {
  for (const [cookies, answers] of [
    [{}, liveResponses],
    [member, () => outage()],
    [member, (call) => (new URL(call.url).pathname === API_PATHS.lessons() ? outage() : liveResponses(call))],
  ] as const satisfies readonly (readonly [Readonly<Record<string, string>>, FetchAnswer])[]) {
    await withStubbedFetch(answers, async () => {
      const detail = await renderLesson(cookies);
      assert.match(detail, /I have finished/u);
      assert.match(detail, /role="status"[^>]*><\/p>/u, 'the status is already mounted');
      assert.doesNotMatch(detail, />read<\/span>/u);
    });
  }
});

it('keeps the quiz review actions local and the onward links in the lesson footer', () => {
  const runner = source('../src/components/QuizRunner.tsx');
  const review = runner.split('What to do with all that')[1]?.split('const answer = currentAnswer')[0] ?? '';
  assert.match(review, /Back to the first question/u);
  assert.match(review, /<ReReadLink/u);
  assert.doesNotMatch(review, /Next:|Back to the curriculum/u);

  const page = source('../src/app/learn/[lessonId]/page.tsx');
  const footer = page.split('className="prl-learn-lesson__foot"')[1] ?? '';
  assert.match(footer, /Next:/u);
  assert.match(footer, /Back to the curriculum/u);
});
