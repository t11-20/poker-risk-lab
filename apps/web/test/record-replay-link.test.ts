import assert from 'node:assert/strict';
import { it } from 'node:test';
import { API_PATHS, type ProgressResponse } from '@prl/contracts';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime.js';
import { createElement, type ReactElement } from 'react';
import { importPage, json, markup, outage, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

async function renderRecord(response: Response): Promise<string> {
  const { default: RecordPage } = await importPage<{ default: () => Promise<ReactElement> }>(
    '../src/app/record/page.tsx',
  );
  const unexpectedNavigation = () => {
    throw new Error('The record navigated during server rendering');
  };
  const router = {
    back: unexpectedNavigation,
    forward: unexpectedNavigation,
    refresh: unexpectedNavigation,
    push: unexpectedNavigation,
    replace: unexpectedNavigation,
    prefetch: unexpectedNavigation,
    bfcacheId: 'record',
  };
  return withStubbedFetch(
    (call) => (new URL(call.url).pathname === API_PATHS.progress() ? response : outage()),
    () =>
      withAnonymousRequest('/record', async () =>
        markup(createElement(AppRouterContext.Provider, { value: router }, await RecordPage())),
      ),
  );
}

it('offers replay alongside the progress figures when the learner has finished a hand', async () => {
  const render = (handsPlayed: number) => {
    const progress: ProgressResponse = {
      handsPlayed,
      lessonsCompleted: [],
      quizQuestionsAnswered: 0,
      scenariosAttempted: [],
      topicsTouched: [],
      unitsNetLifetime: 0,
    };
    return renderRecord(json(200, progress));
  };

  const played = await render(1);
  const link = /<a[^>]*href="\/review"[^>]*>Replay your hands<\/a>/u;
  const figures = played.slice(played.indexOf('prl-record__figures'), played.indexOf('prl-record__lists'));
  assert.ok(link.test(figures));
  assert.match(played, /<button[^>]*>Reset my units to the starting amount<\/button>/u);
  assert.doesNotMatch(await render(0), link);
});

it('puts the reset button after what it does, and before what it leaves alone', async () => {
  // The panel shows in every state but signed out, the failed read included.
  const page = await renderRecord(json(503, {}));
  const order = ['Resetting them puts your balance back', 'Reset my units to', 'It does not erase anything'];
  const at = order.map((text) => page.indexOf(text));
  assert.ok(!at.includes(-1), `missing: ${at.join(', ')}`);
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
  );
});

it('offers a working route to the table in the Reset panel when signed out', async () => {
  const page = await renderRecord(
    json(401, { error: { code: 'not_authenticated', message: 'No session.', requestId: 'req-1' } }),
  );
  const panel = /id="reset-units"[^>]*>([\s\S]*?)<\/section>/u.exec(page)?.[1];
  assert.ok(panel, 'the signed-out reader still gets the Reset panel');
  assert.match(panel, /<a[^>]*href="\/play"[^>]*>Open a table<\/a>/u);
  assert.doesNotMatch(panel, /<button\b/u);
});
