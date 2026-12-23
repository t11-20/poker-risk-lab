/**
 * "Worth another look" on `/record` (ADR 0016): what is listed, where each link goes, and what it never
 * says. Then the line on how long a guest record can be reached, held to the API's session constants.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { lessonsInReadingOrder, quizForLesson, scenarios } from '@prl/content';
import { API_PATHS, type ProgressResponse, type WorthAnotherLook } from '@prl/contracts';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime.js';
import { createElement, type ReactElement } from 'react';
import { firstShowing } from '../src/lib/first-showing.ts';
import { parseQuizPlace } from '../src/lib/quiz-place.ts';
import { recordAnotherLook } from '../src/lib/record-links.ts';
import { importPage, json, markup, outage, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

/** Every quiz question in reading order, with the lesson it belongs to and its place in the quiz. */
const QUESTIONS = lessonsInReadingOrder().flatMap((lesson) => {
  const quiz = quizForLesson(lesson.id);
  return (quiz?.questions ?? []).map((question, at) => ({
    lesson,
    kind: question.kind,
    place: at + 1,
    total: quiz?.questions.length ?? 0,
    ids: { quizId: quiz?.id ?? '', questionId: question.id },
  }));
});
const ANSWERABLE = QUESTIONS.filter((question) => question.kind !== 'decision');
const DECISIONS = QUESTIONS.filter((question) => question.kind === 'decision');
const SCENARIOS = scenarios();

const BEFORE_ADR_0016: ProgressResponse = {
  handsPlayed: 0,
  lessonsCompleted: [],
  quizQuestionsAnswered: 0,
  scenariosAttempted: [],
  topicsTouched: [],
  unitsNetLifetime: 0,
};
const progressOf = (look: Partial<WorthAnotherLook>): ProgressResponse => ({
  ...BEFORE_ADR_0016,
  worthAnotherLook: { quizQuestions: [], scenarios: [], ...look },
});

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

const signedOut = (): Response =>
  json(401, { error: { code: 'not_authenticated', message: 'No session.', requestId: 'req-1' } });

const textOf = (html: string): string =>
  html
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&#x27;/gu, "'")
    .replace(/\s+/gu, ' ')
    .trim();

/** The panel's markup, or null when the page has none. */
function panelOf(html: string): string | null {
  const at = html.indexOf('>Worth another look</h2>');
  if (at < 0) return null;
  return html.slice(at + 1, html.indexOf('</section>', at));
}

const CAPPED = 'More appear as these leave.';

describe('what is worth another look', () => {
  it('has both kinds of question to tell apart', () => {
    assert.ok(ANSWERABLE.length > 4 && DECISIONS.length > 0 && SCENARIOS.length > 4);
  });

  it('lists quiz questions in reading order and Lab spots in level order, whatever order they came in', () => {
    const picked = [ANSWERABLE[0], ANSWERABLE[9], ANSWERABLE.at(-1)].filter((q) => q !== undefined);
    const intro = SCENARIOS.filter((scenario) => scenario.difficulty === 'intro').slice(0, 2);
    const advanced = SCENARIOS.filter((scenario) => scenario.difficulty === 'advanced').slice(0, 1);
    const look = recordAnotherLook(
      progressOf({
        quizQuestions: picked.map((question) => question.ids).reverse(),
        scenarios: [...advanced, ...intro].map((scenario) => scenario.id),
      }),
    );
    assert.deepEqual(
      look.quizQuestions.map((entry) => entry.label),
      picked.map(({ lesson, place }) => `${lesson.title}, question ${place}`),
    );
    assert.deepEqual(
      look.scenarios,
      [...intro, ...advanced].map(({ id, title }) => ({ label: title, href: `/lab/${id}` })),
    );
    assert.equal(look.more, false);
  });

  it('opens the one question, by the place the quiz itself reads', () => {
    for (const question of ANSWERABLE) {
      const [entry] = recordAnotherLook(progressOf({ quizQuestions: [question.ids] })).quizQuestions;
      const url = new URL(entry?.href ?? '', 'http://localhost');
      assert.equal(url.pathname, `/learn/${question.lesson.id}`);
      assert.equal(url.search, `?question=${question.place}`);
      assert.equal(url.hash, '#lesson-quiz');
      assert.equal(parseQuizPlace(url.search, question.total), question.place - 1);
    }
  });

  it('drops what has no answer to match or no page to open, before it counts to three', () => {
    const kept = ANSWERABLE.slice(0, 3).map((question) => question.ids);
    const look = recordAnotherLook(
      progressOf({
        quizQuestions: [
          ...DECISIONS.map((question) => question.ids),
          { quizId: 'retired-quiz', questionId: 'retired-q1' },
          { quizId: ANSWERABLE[0]?.ids.quizId ?? '', questionId: 'retired-q9' },
          // A real question under a quiz id no lesson carries.
          { quizId: 'quiz-without-a-lesson', questionId: ANSWERABLE[4]?.ids.questionId ?? '' },
          ...kept,
        ],
        scenarios: ['retired-1', 'retired-2', 'retired-3', SCENARIOS[0]?.id ?? ''],
      }),
    );
    assert.equal(look.quizQuestions.length, 3);
    assert.ok(look.quizQuestions.every((entry) => entry.href !== null));
    assert.deepEqual(
      look.scenarios.map((entry) => entry.label),
      [SCENARIOS[0]?.title],
    );
    assert.equal(look.more, false, 'a dropped item was counted as one more to come');
  });

  it('drops a scenario chips cannot judge, whose old miss no answer can clear', () => {
    const beyond = SCENARIOS.filter((scenario) => scenario.beyondTheCount !== undefined);
    assert.ok(beyond.length > 0, 'no scenario to drop');
    const look = recordAnotherLook(progressOf({ scenarios: beyond.map((scenario) => scenario.id) }));
    assert.deepEqual(look, { quizQuestions: [], scenarios: [], more: false });
  });

  it('holds each list to three and says only that there are more', () => {
    const quizQuestions = ANSWERABLE.slice(0, 4).map((question) => question.ids);
    const four = SCENARIOS.slice(0, 4).map((scenario) => scenario.id);
    for (const look of [{ quizQuestions }, { scenarios: four }, { quizQuestions, scenarios: four }]) {
      const listed = recordAnotherLook(progressOf(look));
      assert.equal(listed.quizQuestions.length, look.quizQuestions === undefined ? 0 : 3);
      assert.equal(listed.scenarios.length, look.scenarios === undefined ? 0 : 3);
      assert.equal(listed.more, true);
    }
  });

  it('is nothing at all from an API that does not send it', () => {
    assert.ok(!('worthAnotherLook' in BEFORE_ADR_0016));
    assert.deepEqual(recordAnotherLook(BEFORE_ADR_0016), { quizQuestions: [], scenarios: [], more: false });
  });
});

describe('the panel', () => {
  // The rule of 2 and 4 has figures in its title, so the digit check has something to tell apart.
  const figures = ANSWERABLE.find((question) => question.lesson.id === 'rule-of-2-and-4');
  const quizQuestions = [ANSWERABLE[0], ANSWERABLE[1], figures, ANSWERABLE.at(-1)]
    .filter((question) => question !== undefined)
    .map((question) => question.ids);
  const four = SCENARIOS.slice(0, 4).map((scenario) => scenario.id);

  it('sits between "Up next" and the counts, with the two lists and why each item is there', async () => {
    const look = progressOf({ quizQuestions: quizQuestions.slice(0, 2), scenarios: four.slice(0, 1) });
    const html = await renderRecord(json(200, look));
    const at = html.indexOf('>Worth another look</h2>');
    assert.ok(html.indexOf('>Up next</h2>') < at && at < html.indexOf('>What you have covered</h2>'));
    const [first, second] = recordAnotherLook(look).quizQuestions;
    const [spot] = recordAnotherLook(look).scenarios;
    assert.equal(
      textOf(panelOf(html) ?? ''),
      `Worth another look Quiz questions Your answer did not match the lesson’s. ${first?.label} ` +
        `${second?.label} Lab scenarios Your choice was not the one the analysis leaned towards. That is one ` +
        `reading, not the only answer. ${spot?.label} Each leaves this list once your answer matches.`,
    );
    assert.match(panelOf(html) ?? '', /<a[^>]*href="\/learn\/[a-z0-9-]+\?question=2#lesson-quiz"/u);
  });

  it('leaves out the half with nothing in it', async () => {
    const quiz = panelOf(await renderRecord(json(200, progressOf({ quizQuestions }))));
    assert.match(quiz ?? '', /Quiz questions/u);
    assert.doesNotMatch(quiz ?? '', /Lab scenarios|analysis/u);
    const lab = panelOf(await renderRecord(json(200, progressOf({ scenarios: four }))));
    assert.match(lab ?? '', /Lab scenarios/u);
    assert.doesNotMatch(lab ?? '', /Quiz questions/u);
  });

  it('gives no figure but a question’s place, and no mark, when either list is cut short', async () => {
    const panel = panelOf(await renderRecord(json(200, progressOf({ quizQuestions, scenarios: four }))));
    assert.ok(panel !== null, 'no panel');
    assert.ok(panel.includes(CAPPED));
    assert.equal(panel.match(/<li>/gu)?.length, 6);
    let text = textOf(panel);
    assert.ok(text.includes(`${figures?.lesson.title}, question ${figures?.place}`));
    for (const { title } of [...lessonsInReadingOrder(), ...SCENARIOS]) text = text.replaceAll(title, '');
    assert.doesNotMatch(text.replace(/, question \d+/gu, ''), /\d/u);
    assert.doesNotMatch(panel, /\b(?:wrong|incorrect|correct|score[ds]?|mistakes?|missed|failed)\b/iu);
    assert.doesNotMatch(panel, /prl-(?:badge|chip|callout)|caution|warning/u);
    // The rule in large-text-css.test.ts that lets a long title break at 300% reaches only these lists.
    const lists = [...panel.matchAll(/<ul class="prl-record__next">[\s\S]*?<\/ul>/gu)].join('');
    assert.equal(lists.match(/<a /gu)?.length, 6);
    assert.equal(panel.match(/<a /gu)?.length, 6);
  });

  it('says nothing is left by not being there', async () => {
    for (const [state, answer, shown] of [
      ['new', json(200, progressOf({})), '>Up next</h2>'],
      ['all retired', json(200, progressOf({ scenarios: ['retired-1'] })), '>Up next</h2>'],
      ['an older API', json(200, BEFORE_ADR_0016), '>What you have covered</h2>'],
      ['signed out', signedOut(), 'This browser has no record yet'],
      ['unavailable', outage(), 'Your record could not be fetched'],
    ] as const) {
      const html = await renderRecord(answer);
      assert.ok(html.includes(shown), `${state} did not render`);
      assert.equal(panelOf(html), null, state);
      assert.ok(!html.includes(CAPPED), state);
    }
  });
});

describe('coming back to the page', () => {
  it('reads the record again only when the same render is shown a second time', () => {
    assert.equal(firstShowing('one'), true);
    assert.equal(firstShowing('two'), true);
    assert.equal(firstShowing('one'), false);
    const source = readFileSync(new URL('../src/app/record/FreshOnReturn.tsx', import.meta.url), 'utf8');
    assert.match(source, /if \(firstShowing\(renderId\)\) return;/u);
    assert.match(source, /return whenOnline\(\(\) => router\.refresh\(\)\);/u);
    const page = readFileSync(new URL('../src/app/record/page.tsx', import.meta.url), 'utf8');
    assert.match(page, /<FreshOnReturn renderId=\{crypto\.randomUUID\(\)\} \/>/u);
  });
});

const api = (path: string): string => readFileSync(new URL(`../../api/src/${path}`, import.meta.url), 'utf8');

/** Read as text, because an import would pull the API's module graph into a web test. */
function days(source: string, name: string): number {
  const product = new RegExp(String.raw`\bconst ${name} = ([0-9* ]+);`, 'u').exec(source)?.[1];
  assert.ok(product !== undefined, `${name} is no longer a product of number literals`);
  return product.split('*').reduce((total, factor) => total * Number(factor), 1) / 86_400;
}

describe('how long a guest record can be reached', () => {
  const longest = days(api('auth/session.ts'), 'SESSION_ABSOLUTE_TTL_SECONDS');
  const shortest = days(api('repositories/sessions.ts'), 'SESSION_TTL_SECONDS');
  const refreshAfter = Number(
    /\bconst SESSION_REFRESH_AFTER = ([0-9.]+);/u.exec(api('auth/session.ts'))?.[1],
  );
  // A visit just before the refresh point moves nothing, so only what is left of the window is a safe gap.
  const safeGap = shortest * (1 - refreshAfter);
  const gap = safeGap === 7 ? 'a week' : `${safeGap} days`;
  const line =
    'A guest record is tied to this browser. Come back every few days and it lasts up to ' +
    `${longest} days from when it starts. A gap of more than ${gap} can end it, and ${shortest} days away ` +
    'always does. Clearing this site’s cookies ends it at once. How long things are kept';

  it('is the first thing under "Your data", in every state, with the code’s own figures', async () => {
    assert.ok(longest > shortest && shortest > safeGap && safeGap > 0);
    for (const answer of [json(200, progressOf({})), signedOut(), outage()]) {
      const html = await renderRecord(answer);
      const data = html.slice(html.indexOf('>Your data</h2>') + 1);
      assert.ok(textOf(data).startsWith(`Your data ${line} Reset your units`), textOf(data).slice(0, 300));
      assert.match(data, /<a[^>]*href="\/privacy"[^>]*>How long things are kept<\/a>/u);
    }
  });
});
