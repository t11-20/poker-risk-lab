/**
 * `/record` opens with the next lesson and the next scenario. The lesson has to be the one `/learn`
 * offers, so the two pages are rendered from the same finished ids and compared.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lessonsInReadingOrder, scenarios } from '@prl/content';
import { API_PATHS, type ProgressResponse } from '@prl/contracts';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime.js';
import { createElement, type ReactElement } from 'react';
import { type RecordUpNext, recordUpNext } from '../src/lib/record-links.ts';
import {
  importPage,
  json,
  markup,
  outage,
  withAnonymousRequest,
  withReaderRequest,
  withStubbedFetch,
} from './page-render.ts';

const LESSONS = lessonsInReadingOrder();
const LESSON_IDS = LESSONS.map((lesson) => lesson.id);
const SCENARIOS = scenarios();
const SCENARIO_IDS = SCENARIOS.map((scenario) => scenario.id);
const INTRO_IDS = SCENARIOS.filter((scenario) => scenario.difficulty === 'intro').map(({ id }) => id);
const DONE = 'You have read every lesson. Play a hand or replay one.';

const progressOf = (finished: Partial<ProgressResponse> = {}): ProgressResponse => ({
  handsPlayed: 0,
  lessonsCompleted: [],
  quizQuestionsAnswered: 0,
  scenariosAttempted: [],
  topicsTouched: [],
  unitsNetLifetime: 0,
  ...finished,
});

const nextOf = (finished: Partial<ProgressResponse>): RecordUpNext => recordUpNext(progressOf(finished));

const router = {
  back: () => undefined,
  forward: () => undefined,
  refresh: () => undefined,
  push: () => undefined,
  replace: () => undefined,
  prefetch: () => undefined,
  bfcacheId: 'record',
};

async function renderRecord(response: Response | Error): Promise<string> {
  const { default: RecordPage } = await importPage<{ default(): Promise<ReactElement> }>(
    '../src/app/record/page.tsx',
  );
  return withStubbedFetch(
    (call) => (new URL(call.url).pathname === API_PATHS.progress() ? response : outage()),
    () =>
      withAnonymousRequest('/record', async () =>
        markup(createElement(AppRouterContext.Provider, { value: router }, await RecordPage())),
      ),
  );
}

/** The lesson behind the primary button on `/learn` for a reader who finished `read`. */
async function learnStart(read: readonly string[]): Promise<string | undefined> {
  const { default: LearnPage } = await importPage<{ default(): Promise<ReactElement> }>(
    '../src/app/learn/page.tsx',
  );
  const lessons = LESSONS.map(({ id, title, summary, topic, difficulty, ...lesson }) => ({
    id,
    title,
    summary,
    topic,
    difficulty,
    estimatedMinutes: lesson.estimatedMinutes,
    readingOrder: lesson.readingOrder,
    prerequisites: lesson.prerequisites,
    completed: read.includes(id),
  }));
  const html = await withStubbedFetch(
    (call) => (new URL(call.url).pathname === API_PATHS.lessons() ? json(200, { lessons }) : outage()),
    () => withReaderRequest('/learn', { prl_session: 'test-reader' }, async () => markup(await LearnPage())),
  );
  return /<a[^>]*href="(\/learn\/[^"]+)"[^>]*>Read lesson \d+<\/a>/u.exec(html)?.[1];
}

describe('what the record offers next', () => {
  it('is the lesson /learn offers, for a reader who is part of the way through', async () => {
    const parts = [
      [],
      LESSON_IDS.slice(0, 1),
      // Read out of order, so the next lesson is not the one after the last finished.
      [LESSON_IDS[0], LESSON_IDS[2], LESSON_IDS[5]].filter((id) => id !== undefined),
      LESSON_IDS.slice(0, -1),
    ];
    const offered = new Set<string>();
    for (const lessonsCompleted of parts) {
      const lesson = nextOf({ lessonsCompleted }).lesson;
      assert.ok(lesson?.href, `nothing offered after ${lessonsCompleted.length} lesson(s)`);
      assert.equal(lesson.href, await learnStart(lessonsCompleted), `after ${lessonsCompleted.join(', ')}`);
      offered.add(lesson.href);
    }
    assert.equal(offered.size, 3, 'the cases above no longer tell the lessons apart');
  });

  it('is an Intro scenario while one is left, then any other', () => {
    assert.ok(INTRO_IDS.length > 1 && INTRO_IDS.length < SCENARIOS.length, 'no level left to tell apart');
    assert.notEqual(
      SCENARIOS[0]?.difficulty,
      'intro',
      'the first scenario is Intro, so order proves nothing',
    );
    assert.equal(nextOf({}).scenario?.href, `/lab/${INTRO_IDS[0]}`);
    assert.equal(
      nextOf({ scenariosAttempted: INTRO_IDS.slice(0, 1) }).scenario?.href,
      `/lab/${INTRO_IDS[1]}`,
    );
    const core = SCENARIOS.find((scenario) => scenario.difficulty === 'core');
    assert.equal(nextOf({ scenariosAttempted: INTRO_IDS }).scenario?.label, core?.title);
  });

  it('ignores a finished id this build has never heard of', () => {
    assert.deepEqual(
      nextOf({ lessonsCompleted: ['retired-lesson'], scenariosAttempted: ['retired-scenario'] }),
      nextOf({}),
    );
  });

  it('has nothing left once everything is finished', () => {
    assert.deepEqual(nextOf({ lessonsCompleted: LESSON_IDS, scenariosAttempted: SCENARIO_IDS }), {
      lesson: null,
      scenario: null,
    });
  });
});

describe('the record page opens with "Up next"', () => {
  const section = (html: string): string =>
    /<h2[^>]*>Up next<\/h2>([\s\S]*?)<\/section>/u.exec(html)?.[1] ?? '';

  it('links both, by title, above the counts', async () => {
    const html = await renderRecord(json(200, progressOf({ lessonsCompleted: LESSON_IDS.slice(0, 1) })));
    const next = nextOf({ lessonsCompleted: LESSON_IDS.slice(0, 1) });
    const links = [...section(html).matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/gu)];
    assert.deepEqual(
      links.map(([, href, label]) => [href, label]),
      [
        [next.lesson?.href, `Lesson: ${next.lesson?.label}`],
        [
          next.scenario?.href,
          `Scenario: ${markup(createElement('i', null, next.scenario?.label)).slice(3, -4)}`,
        ],
      ],
    );
    assert.ok(html.indexOf('Up next') < html.indexOf('What you have covered'), 'the counts come first');
    assert.match(html, /prl-page-head__standfirst">Nothing here is scored\.<\/p>/u);
  });

  it('leaves out a finished half, and says so when both are finished', async () => {
    const lessonsDone = section(await renderRecord(json(200, progressOf({ lessonsCompleted: LESSON_IDS }))));
    assert.match(lessonsDone, />Scenario: /u);
    assert.doesNotMatch(lessonsDone, />Lesson: |every lesson/u);

    const all = section(
      await renderRecord(
        json(200, progressOf({ lessonsCompleted: LESSON_IDS, scenariosAttempted: SCENARIO_IDS })),
      ),
    );
    assert.equal(all.replace(/<[^>]*>/gu, ''), DONE);
    assert.match(all, /href="\/play"/u);
    assert.match(all, /href="\/review"/u);
  });

  it('is absent when the record is signed out or unavailable', async () => {
    const signedOut = json(401, {
      error: { code: 'not_authenticated', message: 'No session.', requestId: 'req-1' },
    });
    for (const [state, answer, shown] of [
      ['signed out', signedOut, 'This browser has no record yet'],
      ['unavailable', outage(), 'Your record could not be fetched'],
    ] as const) {
      const html = await renderRecord(answer);
      assert.ok(html.includes(shown), `${state} did not render`);
      assert.doesNotMatch(html, /Up next/u, state);
    }
  });
});

describe('the record page keeps the reader’s data controls together', () => {
  it('puts reset and delete under one "Your data" heading, outside any panel', async () => {
    const html = await renderRecord(json(200, progressOf()));
    const data = html.slice(html.indexOf('>Your data</h2>'));
    assert.ok(html.includes('>Your data</h2>'), 'no "Your data" heading');
    assert.match(data, /<h3[^>]*>Reset your units<\/h3>/u);
    assert.match(data, /<h3[^>]*>Delete your account<\/h3>/u);
    assert.doesNotMatch(data, /class="prl-panel/u, 'a control is still boxed');
  });

  it('passes no panel a number or a label above its title', async () => {
    const html = await renderRecord(json(200, progressOf()));
    assert.match(html, /prl-panel__title/u, 'no panel rendered, so this read nothing');
    assert.doesNotMatch(html, /prl-panel__(?:index|eyebrow)/u);
  });
});
