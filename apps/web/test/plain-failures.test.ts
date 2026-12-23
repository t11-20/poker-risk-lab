/**
 * What a reader is told when the app's server cannot be reached. The technical half ("could not reach the
 * API at http://…: fetch failed") used to be printed on nine pages, with the server's address in it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime.js';
import { createElement, type ReactElement } from 'react';
import { type DeletionAnswer, pressDelete } from '../src/lib/account-deletion.ts';
import { apiGet, safeFetch } from '../src/lib/api.ts';
import { refusalSentence } from '../src/lib/use-live-table.ts';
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

/** As undici throws it, with the reason in `cause`. */
const refusedConnection = (): Error =>
  new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });

describe('the message on a failed request', () => {
  for (const [name, answer, logged] of [
    ['nothing answers', refusedConnection, /could not reach the API at .*: TypeError ECONNREFUSED$/u],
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

  it('keeps a header the runtime quotes back out of the log', async (t) => {
    const log = serverLog(t);
    const quoted = 'Headers.append: "prl_session=SECRET\\n[api] forged" is an invalid header value.';
    const result = await withStubbedFetch(
      () => new TypeError(quoted),
      () => safeFetch(() => apiGet('/api/v1/me/progress')),
    );
    assert.ok(!result.ok && !result.error.message.includes('SECRET'));
    assert.match(log(), /could not reach the API at \S+: TypeError$/u);
  });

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

describe('a press on "Permanently delete my account"', () => {
  type Post = () => Response | Error;
  const refusal = (status: number, code: string): Post => {
    const error = { code, message: 'The API’s own words.', requestId: 'req-1' };
    return () => json(status, { error });
  };
  const signedIn = { user: { id: 'usr_1' }, csrfToken: 'token' };
  const signedOut = { user: null, csrfToken: 'token' };

  async function press(unsure: boolean, session: object | null, post: Post): Promise<DeletionAnswer> {
    const answer: FetchAnswer = (call) => {
      if (call.method === 'POST') return post();
      return session === null ? outage() : json(200, session);
    };
    return await withStubbedFetch(answer, () => pressDelete(unsure));
  }

  const committed = refusal(500, 'internal_error');
  const blocked = refusal(409, 'account_deletion_blocked');
  for (const [name, unsure, session, post, kind] of [
    ['the answer is lost', false, signedIn, outage, 'unsure'],
    ['a proxy answers for the API', false, signedIn, () => html(502), 'unsure'],
    ['a proxy refuses for the API', false, signedIn, () => html(403), 'unsure'],
    ['the API fails, which it can do after the erasure', false, signedIn, committed, 'unsure'],
    ['the API refuses', false, signedIn, blocked, 'refused'],
    ['the API refuses a stale page', false, signedIn, refusal(403, 'csrf_failed'), 'refused'],
    ['the first press finds no session', false, signedOut, refusal(401, 'not_authenticated'), 'refused'],
    ['nothing could be sent', false, null, outage, 'refused'],
    ['nothing could be sent after a lost answer', true, null, outage, 'unsure'],
    ['a lost answer is followed by a dead session', true, signedOut, outage, 'gone'],
    ['the session dies between the two calls', true, signedIn, refusal(401, 'session_expired'), 'gone'],
    ['a lost answer is followed by a rate limit', true, signedIn, refusal(429, 'rate_limited'), 'unsure'],
    ['a lost answer is followed by a refusal that found the account', true, signedIn, blocked, 'refused'],
    ['the second press does the deleting', true, signedIn, () => json(200, { deleted: {} }), 'deleted'],
  ] as const) {
    it(`is ${kind} when ${name}`, async (t) => {
      serverLog(t);
      const answer = await press(unsure, session, post);
      assert.equal(answer.kind, kind);
      if (answer.kind !== 'refused') return;
      // After a reload this page no longer knows of an earlier press, so it may not speak for one.
      assert.doesNotMatch(answer.message, /nothing was deleted|exactly as it was/iu);
      if (post === blocked) assert.equal(answer.message, 'The API’s own words.');
      else assert.match(answer.message, /this press deleted nothing/iu);
    });
  }

  it('says it cannot tell, and remembers that until a press settles it', () => {
    const source = readFileSync(new URL('../src/app/record/DeleteAccount.tsx', import.meta.url), 'utf8');
    assert.match(
      source,
      /const answer = await pressDelete\(unsure\.current\);\s*unsure\.current = answer\.kind === 'unsure';/u,
    );
    assert.match(source, /answer\.kind === 'refused' \? answer\.message : UNSURE/u);
    assert.match(source, /cannot tell whether your account was deleted/u);
    // "Keep my account" closes the form, and must not forget the press that went unanswered.
    assert.equal(source.match(/unsure\.current = /gu)?.length, 1);
  });

  it('says an earlier press did it, where the counts were lost', () => {
    const source = readFileSync(new URL('../src/app/record/DeleteAccount.tsx', import.meta.url), 'utf8');
    assert.match(
      source,
      /deletion\.outcome === null \? \(\s*<p className="prl-prose">\s*An earlier press went through, but its answer was lost/u,
    );
  });
});

describe('what else a failure may say', () => {
  it('claims nothing about the units after a failed reset, which can fail half done', () => {
    const source = readFileSync(new URL('../src/components/UnitsReset.tsx', import.meta.url), 'utf8');
    assert.match(source, /state: 'failed', message: result\.error\.message/u);
    assert.doesNotMatch(source, /[Nn]othing (?:was )?changed/u);
  });

  it('is never a developer’s error at the table', (t) => {
    const log = serverLog(t);
    const said = refusalSentence(new Error('the guest endpoint answered without a user'));
    assert.equal(said, 'Something went wrong. Try again.');
    assert.match(log(), /the guest endpoint answered without a user/u);
  });
});
