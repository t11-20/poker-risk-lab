import assert from 'node:assert/strict';
import { it } from 'node:test';
import { API_PATHS, type ProgressResponse } from '@prl/contracts';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime.js';
import { createElement, type ReactElement } from 'react';
import { importPage, json, markup, outage, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

it('offers replay alongside the progress figures when the learner has finished a hand', async () => {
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
  const render = (handsPlayed: number) => {
    const progress: ProgressResponse = {
      handsPlayed,
      lessonsCompleted: [],
      quizQuestionsAnswered: 0,
      scenariosAttempted: [],
      topicsTouched: [],
      unitsNetLifetime: 0,
    };
    return withStubbedFetch(
      (call) => (new URL(call.url).pathname === API_PATHS.progress() ? json(200, progress) : outage()),
      () =>
        withAnonymousRequest('/record', async () =>
          markup(createElement(AppRouterContext.Provider, { value: router }, await RecordPage())),
        ),
    );
  };

  const played = await render(1);
  const link = /<a[^>]*href="\/review"[^>]*>Replay your hands<\/a>/u;
  const figures = played.slice(played.indexOf('prl-record__figures'), played.indexOf('prl-record__lists'));
  assert.ok(link.test(figures));
  assert.doesNotMatch(await render(0), link);
});
