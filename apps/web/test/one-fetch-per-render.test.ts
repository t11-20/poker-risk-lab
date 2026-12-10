/**
 * A dynamic route's title and body must come from one answer per resource. Two loads can disagree: the
 * tab can name the live lesson while the body falls back to the bundled copy. The legends reads are
 * independent, so all of them must be in flight before the first answer returns.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { API_PATHS, type LearnFromProfileResponse, type LessonResponse } from '@prl/contracts';
import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import {
  type FetchCall,
  importPage,
  json,
  markup,
  outage,
  serverCache,
  withAnonymousRequest,
  withRequest,
  withStubbedFetch,
} from './page-render.ts';

interface RoutePage<P> {
  generateMetadata(props: P): Promise<Metadata>;
  default(props: P): Promise<ReactElement>;
}

type LessonProps = { readonly params: Promise<{ readonly lessonId: string }> };
type ProfileProps = {
  readonly params: Promise<{ readonly profileId: string }>;
  readonly searchParams: Promise<Record<string, string>>;
};

// After page-render.ts, whose hooks resolve the `@/` imports inside these modules.
const { lessonResponseFixture } = await import('../src/fixtures/learn.ts');
const { LEARN_LESSONS } = await import('../src/fixtures/learn-lessons.ts');
const { LEGEND_PROFILES_FIXTURE, learnFromFixture } = await import('../src/fixtures/legends.ts');

const lessonPage = await importPage<RoutePage<LessonProps>>('../src/app/learn/[lessonId]/page.tsx');
const profilePage = await importPage<RoutePage<ProfileProps>>('../src/app/legends/[profileId]/page.tsx');

const path = (call: FetchCall): string => new URL(call.url).pathname;

/** generateMetadata then the page, inside one request, as Next renders a route. */
function render<P>(page: RoutePage<P>, props: () => P): Promise<{ title: unknown; html: string }> {
  return withAnonymousRequest('/test-render', async () => {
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
    assert.deepEqual(calls.map(path), [LESSON_PATH], 'the lesson was requested more than once');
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

  it('links to the quiz exactly once, and only when the lesson has a quiz', async () => {
    assert.ok(LIVE_ANSWER.quiz !== null, 'the fixture must have a quiz');
    for (const quiz of [LIVE_ANSWER.quiz, null]) {
      const { html } = await withStubbedFetch(
        (call) => (path(call) === LESSON_PATH ? json(200, { ...LIVE_ANSWER, quiz }) : outage()),
        () => render(lessonPage, lessonProps),
      );
      const count = quiz === null ? 0 : 1;
      assert.equal((html.match(/href="#lesson-quiz"/gu) ?? []).length, count, 'Quiz jump links');
      assert.equal((html.match(/id="lesson-quiz"/gu) ?? []).length, count, 'Quiz targets');
      if (quiz !== null) assert.match(html, /href="#lesson-quiz"><span[^>]*>Quiz<\/span>/u);
    }
  });

  it('uses the shared opener and titles a missing lesson the same way in the tab and heading', async () => {
    const missing = 'no-such-lesson';
    const { title, html } = await withStubbedFetch(outage, () =>
      render(lessonPage, () => ({ params: Promise.resolve({ lessonId: missing }) })),
    );
    assert.equal(title, 'Lesson not found');
    assert.match(
      html,
      /<header class="prl-page-head">[\s\S]*?<h1[^>]*>Lesson not found<\/h1>[\s\S]*?<\/header>/u,
    );
  });
});

const PROFILE = LEGEND_PROFILES_FIXTURE.profiles[0];
assert.ok(PROFILE !== undefined, 'no bundled profile to render');
const PROFILE_ID = PROFILE.id;
const LEARN = learnFromFixture(PROFILE_ID);
assert.ok(LEARN !== null, `${PROFILE_ID} has no bundled learn copy`);
const LEARN_ANSWER: LearnFromProfileResponse = LEARN;
const PROFILES_PATH = API_PATHS.legendProfiles();

function profileProps(profileId: string): () => ProfileProps {
  return () => ({ params: Promise.resolve({ profileId }), searchParams: Promise.resolve({}) });
}

/** Live profile and learn answers; stats answers as `stats` says. */
function legendsAnswer(profileId: string, stats: () => Response | Error) {
  return (call: FetchCall): Response | Error => {
    const p = path(call);
    if (p === PROFILES_PATH) return json(200, LEGEND_PROFILES_FIXTURE);
    if (p === API_PATHS.legendProfile(profileId)) return json(200, LEARN_ANSWER);
    if (p === API_PATHS.legendProfileStats(profileId)) return stats();
    return outage();
  };
}

const NOT_FOUND = /<header class="prl-page-head">[\s\S]*?<h1[^>]*>Profile not found<\/h1>/u;
const apiError = (status: number, code: string): Response =>
  json(status, { error: { code, message: `${code} message`, requestId: 'req_test' } });

describe('/legends/[profileId] loads each resource once, all at once', () => {
  it('asks for the list, the profile and its stats once each for the title and the body', async () => {
    const calls = await withStubbedFetch(legendsAnswer(PROFILE_ID, outage), async (calls) => {
      const { title } = await render(profilePage, profileProps(PROFILE_ID));
      assert.equal(title, PROFILE.disclosure.archetypeName);
      return calls;
    });
    assert.deepEqual(
      calls.map(path).sort(),
      [PROFILES_PATH, API_PATHS.legendProfile(PROFILE_ID), API_PATHS.legendProfileStats(PROFILE_ID)].sort(),
      'a resource was requested more than once',
    );
  });

  it('sends the list, profile and stats requests before any of them is answered', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = legendsAnswer(PROFILE_ID, outage);
    await withStubbedFetch(
      async (call) => {
        await held;
        return answer(call);
      },
      async (calls) => {
        const page = profilePage.default(profileProps(PROFILE_ID)());
        for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
        const sent = calls.map(path);
        release();
        await page;
        assert.deepEqual(
          [...sent].sort(),
          [
            PROFILES_PATH,
            API_PATHS.legendProfile(PROFILE_ID),
            API_PATHS.legendProfileStats(PROFILE_ID),
          ].sort(),
          'a read waited for another read it does not need',
        );
      },
    );
  });

  for (const [label, stats] of [
    ['an outage', outage],
    ['a server fault', () => apiError(500, 'internal')],
    ['a refusal', () => apiError(400, 'validation_failed')],
  ] as const) {
    it(`renders not-found for a profile the list lacks, whatever stats answers (${label})`, async () => {
      const unknown = 'not-a-modelled-style';
      const { html, title } = await withStubbedFetch(
        (call) => {
          const p = path(call);
          if (p === PROFILES_PATH) return json(200, LEGEND_PROFILES_FIXTURE);
          if (p === API_PATHS.legendProfile(unknown)) return apiError(404, 'not_found');
          if (p === API_PATHS.legendProfileStats(unknown)) return stats();
          return outage();
        },
        () => render(profilePage, profileProps(unknown)),
      );
      assert.equal(title, 'Profile not found');
      assert.match(html, NOT_FOUND, 'a missing profile did not render the not-found screen');
    });
  }

  it('renders not-found, and nothing of the profile, when the API says a listed one is gone', async () => {
    const { html, title } = await withStubbedFetch(
      (call) => {
        const p = path(call);
        if (p === PROFILES_PATH) return json(200, LEGEND_PROFILES_FIXTURE);
        if (p === API_PATHS.legendProfile(PROFILE_ID)) return apiError(404, 'not_found');
        if (p === API_PATHS.legendProfileStats(PROFILE_ID)) return apiError(500, 'internal');
        return outage();
      },
      () => render(profilePage, profileProps(PROFILE_ID)),
    );
    assert.equal(title, 'Profile not found');
    assert.match(html, NOT_FOUND, 'a profile the API calls missing was drawn');
    assert.ok(!html.includes(PROFILE.disclosure.archetypeName), 'the not-found screen shows the profile');
  });

  it('throws the list fault, and leaves no read it never awaited unhandled, when every read fails', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      await withStubbedFetch(
        (call) => {
          const p = path(call);
          if (p === PROFILES_PATH) return apiError(500, 'list_fault');
          if (p === API_PATHS.legendProfile(PROFILE_ID)) return apiError(500, 'learn_fault');
          if (p === API_PATHS.legendProfileStats(PROFILE_ID)) return apiError(500, 'stats_fault');
          return outage();
        },
        () => assert.rejects(profilePage.default(profileProps(PROFILE_ID)()), /list_fault/u),
      );
      for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    assert.deepEqual(unhandled, [], 'a read the page never awaited was left unhandled');
  });

  it('sends no profile or stats request for an id the API would refuse', async () => {
    const malformed = 'Not An Id!';
    const { calls, html } = await withStubbedFetch(legendsAnswer(malformed, outage), async (calls) => ({
      calls,
      html: (await render(profilePage, profileProps(malformed))).html,
    }));
    assert.match(html, NOT_FOUND);
    assert.deepEqual(
      calls.map(path).filter((p) => p !== PROFILES_PATH),
      [],
      'a malformed id reached the API',
    );
  });
});
