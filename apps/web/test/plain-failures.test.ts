/**
 * What a reader is told when the app's server cannot be reached. The technical half ("could not reach the
 * API at http://…: fetch failed") used to be printed on nine pages, with the server's address in it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime.js';
import { createElement, type ReactElement } from 'react';
import { type ApiRequestError, apiGet, apiSend, failedWrite, safeFetch } from '../src/lib/api.ts';
import {
  type FetchAnswer,
  importPage,
  json,
  markup,
  outage,
  withAnonymousRequest,
  withStubbedFetch,
} from './page-render.ts';

const TECHNICAL = /\bAPI\b|https?:|localhost|127\.0\.0|ECONN|fetch failed|\bstatus \d|\bJSON\b|CSRF|\/api\//u;

const router = {
  back: () => undefined,
  forward: () => undefined,
  refresh: () => undefined,
  push: () => undefined,
  replace: () => undefined,
  prefetch: () => undefined,
  bfcacheId: 'plain-failures',
};

/** Keeps the server log out of the test output, and lets a test read it. */
function serverLog(t: TestContext): () => string {
  const spy = t.mock.method(console, 'error', () => undefined);
  return () => spy.mock.calls.map((call) => String(call.arguments[0])).join('\n');
}

const html = (status: number): Response =>
  new Response('<html>Bad gateway</html>', { status, headers: { 'content-type': 'text/html' } });

describe('the message on a failed request', () => {
  for (const [name, answer, logged] of [
    ['nothing answers', outage, /could not reach the API at .*ECONNREFUSED/u],
    ['a proxy answers for the API', () => html(502), /a GET got status 502 with no error envelope/u],
    ['the answer is not JSON', () => html(200), /a GET got status 200 with a body that is not JSON/u],
  ] as const) {
    it(`is for the reader, and the technical half goes to the server log, when ${name}`, async (t) => {
      const log = serverLog(t);
      const result = await withStubbedFetch(answer, () => safeFetch(() => apiGet('/api/v1/me/progress')));
      assert.ok(!result.ok);
      assert.doesNotMatch(result.error.message, TECHNICAL);
      assert.match(result.error.message, /[Tt]ry again.*\.$/u);
      assert.match(log(), logged);
      // An id in a path identifies a hand or a reader, and the log is kept.
      assert.doesNotMatch(log(), /me\/progress/u);
    });
  }

  it('keeps the API’s own words, which are already for the reader', async () => {
    const error = { code: 'rate_limited', message: 'Give it a moment.', requestId: 'req-1' };
    const result = await withStubbedFetch(
      () => json(429, { error }),
      () => safeFetch(() => apiGet('/api/v1/me/progress')),
    );
    assert.equal(result.ok ? null : result.error.message, 'Give it a moment.');
  });
});

describe('a page whose server is down', () => {
  const none = Promise.resolve({});
  for (const [route, file, props, said] of [
    ['/record', 'record', {}, 'Your record could not be fetched'],
    ['/learn', 'learn', { searchParams: none }, 'this is the bundled copy'],
    [
      '/learn/pot-odds',
      'learn/[lessonId]',
      { params: { lessonId: 'pot-odds' } },
      'this lesson is the bundled',
    ],
    ['/learn/glossary', 'learn/glossary', { searchParams: none }, 'these definitions are the bundled copy'],
    ['/legends', 'legends', { searchParams: none }, 'No figure here is live'],
    [
      '/legends/calling-station',
      'legends/[profileId]',
      { params: { profileId: 'calling-station' }, searchParams: none },
      'there is no measured figure to show',
    ],
    ['/legends/compare', 'legends/compare', { searchParams: none }, 'this is a bundled sample spot'],
    [
      '/legends/hand-review',
      'legends/hand-review',
      { searchParams: Promise.resolve({ hand: 'hand-1' }) },
      'could not be reached',
    ],
    [
      '/lab/rk-low-spr-commit-top-pair',
      'lab/[scenarioId]',
      { params: { scenarioId: 'rk-low-spr-commit-top-pair' }, searchParams: none },
      'its analysis could not be loaded',
    ],
    ['/review/hand-1', 'review/[handId]', { params: { handId: 'hand-1' } }, 'It is safe to try again'],
  ] as const) {
    it(`says so on ${route} without a technical word`, async (t) => {
      const log = serverLog(t);
      const { default: Page } = await importPage<{ default(props: object): Promise<ReactElement> }>(
        `../src/app/${file}/page.tsx`,
      );
      const awaited = 'params' in props ? { ...props, params: Promise.resolve(props.params) } : props;
      const down: FetchAnswer = () => outage();
      const page = await withStubbedFetch(down, () =>
        withAnonymousRequest(route, async () =>
          markup(createElement(AppRouterContext.Provider, { value: router }, await Page(awaited))),
        ),
      );
      const text = page
        .replace(/<script[\s\S]*?<\/script>/gu, '')
        .replace(/<[^>]*>/gu, ' ')
        .replace(/\s+/gu, ' ');
      assert.ok(text.includes(said), text.slice(0, 600));
      assert.doesNotMatch(text, TECHNICAL);
      assert.match(log(), /could not reach the API at/u, 'the page asked nothing of the server');
    });
  }
});

describe('a write that failed', () => {
  const REFUSED = 'Nothing was deleted.';
  const UNANSWERED = 'Your account may or may not be deleted.';
  const said = (error: ApiRequestError): string => failedWrite(error, REFUSED, UNANSWERED);

  it('says nothing changed only when the API itself refused it', async (t) => {
    serverLog(t);
    const post = (answer: FetchAnswer) =>
      withStubbedFetch(answer, () => safeFetch(() => apiSend('POST', API_PATHS.accountDelete(), {})));
    const refusal = { code: 'conflict', message: 'You are in a hand.', requestId: 'req-1' };
    const refused = await post(() => json(409, { error: refusal }));
    assert.equal(refused.ok ? '' : said(refused.error), 'You are in a hand. Nothing was deleted.');
    for (const unanswered of [await post(outage), await post(() => html(502)), await post(() => html(200))]) {
      assert.equal(unanswered.ok ? '' : said(unanswered.error), UNANSWERED);
    }
  });

  it('is asked by both buttons that write', () => {
    for (const file of ['app/record/DeleteAccount.tsx', 'components/UnitsReset.tsx']) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
      assert.match(source, /message: failedWrite\(\s*result\.error,/u, file);
      assert.doesNotMatch(source, /error\.message/u, file);
    }
  });
});
