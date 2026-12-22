import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import type { QuizAnswer, QuizVerdict } from '../src/lib/quiz-attempts.ts';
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

const renderLesson = (cookies: Readonly<Record<string, string>> = member, id = lessonId) =>
  withReaderRequest(`/learn/${id}`, cookies, async () =>
    markup(await lesson.default({ params: Promise.resolve({ lessonId: id }) })),
  );

it('shows a read lesson on both screens from the same per-reader list', async () => {
  await withStubbedFetch(liveResponses, async (calls) => {
    const index = await withReaderRequest('/learn', member, async () => markup(await learn.default()));
    assert.match(index, />read<\/span>/u);
    const detail = await renderLesson();
    assert.match(detail, />read<\/span>/u, 'the lesson header carries the same read chip');
    assert.match(detail, /role="status"[^>]*>This lesson is marked read\./u);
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

for (const [status, code] of [
  [500, 'internal_error'],
  [429, 'rate_limited'],
] as const) {
  it(`renders the lesson when its optional progress lookup returns ${status}`, async () => {
    const answers: FetchAnswer = (call) =>
      new URL(call.url).pathname === API_PATHS.lessons()
        ? json(status, { error: { code, message: 'Progress unavailable' } })
        : liveResponses(call);

    await withStubbedFetch(answers, async (calls) => {
      const detail = await renderLesson();
      assert.match(detail, /I have finished/u);
      assert.doesNotMatch(detail, />read<\/span>/u);
      assert.ok(
        calls.some(
          ({ url, cookie }) =>
            new URL(url).pathname === API_PATHS.lessons() && cookie === 'prl_session=test-reader',
        ),
      );
      await assert.rejects(
        withReaderRequest('/learn', member, () => learn.default()),
        { status },
        'the list remains required on the curriculum index',
      );
    });
  });
}

it('does not mark a lesson read when the progress list falls back to sample flags', async () => {
  const id = 'hand-flow';
  const sample = LEARN_LESSON_LIST_FIXTURE.lessons.find((entry) => entry.id === id);
  assert.equal(sample?.completed, true, 'the fixture needs a completed lesson to exercise the source guard');
  const body = lessonResponseFixture(id);
  assert.ok(body !== null);
  const answers: FetchAnswer = ({ url }) => {
    const path = new URL(url).pathname;
    if (path === API_PATHS.lesson(id)) return json(200, body);
    if (path === API_PATHS.lessons()) return outage();
    throw new Error(`Unexpected request: ${url}`);
  };
  await withStubbedFetch(answers, async (calls) => {
    const detail = await renderLesson(member, id);
    assert.match(detail, /I have finished/u);
    assert.doesNotMatch(detail, />read<\/span>/u);
    assert.ok(
      calls.some(
        ({ url, cookie }) =>
          new URL(url).pathname === API_PATHS.lessons() && cookie === 'prl_session=test-reader',
      ),
    );
  });
});

it('keeps the quiz review actions local and the onward links in the lesson footer', () => {
  const runner = source('../src/components/QuizRunner.tsx');
  const review = runner.split('What to do with all that')[1]?.split('const answer = currentAnswer')[0] ?? '';
  assert.match(review, /Back to the first question/u);
  assert.match(review, /<ReReadLink/u);
  assert.match(review, /<Button[^>]*size="sm"/u);
  assert.match(review, /prl-btn--ghost prl-btn--sm/u);
  assert.doesNotMatch(review, /Next:|Back to the curriculum/u);

  const page = source('../src/app/learn/[lessonId]/page.tsx');
  const footer = page.split('className="prl-learn-lesson__foot"')[1] ?? '';
  assert.match(footer, /Next:/u);
  assert.match(footer, /Back to the curriculum/u);
});

it('announces the verdict and recording note together while giving them separate blocks', async () => {
  const { MultipleChoice } = await importPage<{
    MultipleChoice(props: {
      question: object;
      answer: QuizAnswer | undefined;
      server: QuizVerdict;
      onAnswer: () => void;
    }): ReactElement;
  }>('../src/components/QuizRunner.tsx');
  const question = liveLesson.quiz?.questions.find((entry) => entry.kind === 'multipleChoice');
  assert.ok(question !== undefined);
  const render = (answer: QuizAnswer | undefined) =>
    markup(
      createElement(MultipleChoice, {
        question,
        answer,
        onAnswer: () => undefined,
        server:
          answer === undefined
            ? { state: 'idle' }
            : { state: 'anonymous', correct: false, explanation: question.explanation, expected: null },
      }),
    );
  assert.match(render(undefined), /role="status"[^>]*><p class="prl-learn-quiz__verdict"><\/p><\/div>/u);
  const html = render({ kind: 'choice', index: 0 });
  assert.equal(html.match(/role="status"/gu)?.length, 1);
  assert.match(
    html,
    /role="status"[^>]*><p class="prl-learn-quiz__verdict"[^>]*>Not quite\. The lesson’s answer is marked\.[^<]+<\/p><p class="prl-note">Nothing was recorded[^<]+<\/p><\/div>/u,
  );
});

it('keeps the first lesson action and leaves its summary to the adjacent card', async () => {
  await withStubbedFetch(liveResponses, async () => {
    const anonymous = await withReaderRequest('/learn', {}, async () => markup(await learn.default()));
    assert.match(anonymous, />Read lesson 01<\/a>/u);
    assert.doesNotMatch(anonymous, /class="prl-learn-start__summary"/u);
    const known = await withReaderRequest('/learn', member, async () => markup(await learn.default()));
    assert.match(known, />Read lesson 01<\/a>/u);
    assert.match(known, /This is the earliest lesson you have not marked read/u);
    assert.doesNotMatch(known, /class="prl-learn-start__summary"/u);
  });
});

it('shows the next lesson’s summary when its card is farther down the known curriculum', async () => {
  const firstRead = {
    lessons: readList.lessons.map((summary) => ({ ...summary, completed: summary.id === 'hand-flow' })),
  };
  await withStubbedFetch(
    (call) => (new URL(call.url).pathname === API_PATHS.lessons() ? json(200, firstRead) : outage()),
    async () => {
      const known = await withReaderRequest('/learn', member, async () => markup(await learn.default()));
      assert.match(known, />Read lesson 02<\/a>/u);
      assert.match(known, /class="prl-learn-start__summary"/u);
    },
  );
});

it('states universal quiz coverage once and marks individual quizzes in a mixed curriculum', async () => {
  const draw = (list: typeof readList) =>
    withStubbedFetch(
      (call) => (new URL(call.url).pathname === API_PATHS.lessons() ? json(200, list) : outage()),
      () => withReaderRequest('/learn', {}, async () => markup(await learn.default())),
    );
  const full = await draw(readList);
  assert.equal(full.match(/Each ends with a quiz\./gu)?.length, 1);
  assert.doesNotMatch(full, /has a quiz/u);
  const mixed = await draw({
    lessons: readList.lessons.map((summary) => {
      if (summary.id !== lessonId) return summary;
      const { quizId: _quizId, ...withoutQuiz } = summary;
      return withoutQuiz;
    }),
  });
  assert.doesNotMatch(mixed, /Each ends with a quiz/u);
  assert.equal(mixed.match(/has a quiz/gu)?.length, readList.lessons.length - 1);
});

it('marks the individual prerequisite only when the reader is known to have finished it', async () => {
  await withStubbedFetch(liveResponses, async () => {
    const render = (cookies: Readonly<Record<string, string>>) =>
      withReaderRequest('/learn', cookies, async () => markup(await learn.default()));
    const known = await render(member);
    assert.doesNotMatch(known, /prl-learn-entry__prereq-note/u);
    assert.match(known, /Prerequisites are suggestions\. Every lesson is open/u);
    const prerequisites = [
      ...known.matchAll(/class="prl-learn-entry__prereq-link" href="([^"]+)">(.+?)<\/a>/gu),
    ];
    const marked = prerequisites.filter(([, , label]) => label?.includes('prl-learn-entry__prereq-mark'));
    assert.ok(marked.length > 0 && marked.length < prerequisites.length);
    for (const [, href, label] of marked) {
      assert.equal(href, lessonPath);
      assert.match(
        label ?? '',
        /aria-hidden="true">✓<\/span>.*<span class="prl-visually-hidden">, read<\/span>/u,
      );
    }
    assert.doesNotMatch(await render({}), /prl-learn-entry__prereq-mark/u);
  });
});

it('treats an API answer as unknown progress but lets a defect in the page code through', async () => {
  const { optionalProgress } = await import('../src/lib/learn-data.ts');
  const { ApiRequestError } = await import('../src/lib/api.ts');
  const refused = new ApiRequestError({ message: 'busy', status: 429, code: 'rate_limited' });
  assert.equal(await optionalProgress(() => Promise.reject(refused)), null);
  assert.equal(await optionalProgress(() => Promise.resolve('known')), 'known');
  await assert.rejects(
    optionalProgress(() => Promise.reject(new TypeError('defect'))),
    TypeError,
  );
});

it('counts an earlier recorded receipt before dropping a superseded reply, and never promises every answer', () => {
  const runner = source('../src/components/QuizRunner.tsx');
  const recorded = runner.indexOf('if (wasRecorded(verdict)) setHasRecordedAttempt(true);');
  const superseded = runner.indexOf('if (!isLatestPosted(posted.current, questionId, answerSent)) return;');
  assert.ok(recorded >= 0 && superseded > recorded, 'a receipt counts even when a newer answer replaced it');
  assert.doesNotMatch(runner, /each question you answer is kept|kept on your record/u);
});
