import assert from 'node:assert/strict';
import { it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { importPage, json, markup, outage, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

it('server-renders the missing-hand heading and history links for missing and malformed ids', async () => {
  const { default: ReviewPage } = await importPage<{
    default: (props: { params: Promise<{ handId: string }> }) => Promise<ReactElement>;
  }>('../src/app/review/[handId]/page.tsx');
  const missing = 'hand-missing';
  await withStubbedFetch(
    (call) => {
      assert.equal(new URL(call.url).pathname, API_PATHS.hand(missing));
      return json(404, { error: { code: 'hand_not_found', message: 'No such hand', requestId: 'probe' } });
    },
    async (calls) => {
      for (const handId of [missing, '!']) {
        const page = await withAnonymousRequest('/review/[handId]', () =>
          ReviewPage({ params: Promise.resolve({ handId }) }),
        );
        const html = markup(page);
        assert.match(html, /<h1[^>]*>No hand with this id<\/h1>/u);
        assert.match(html, /<a class="prl-crumb" href="\/review">Hand history<\/a>/u);
        assert.match(
          html,
          /<a class="prl-btn prl-btn--primary prl-btn--md" href="\/review">Back to your hand history<\/a>/u,
        );
      }
      assert.equal(calls.length, 1);
    },
  );
});

it('offers a table first when signed out and preserves retry actions for temporary failures', async () => {
  const { default: ReviewPage } = await importPage<{
    default: (props: { params: Promise<{ handId: string }> }) => Promise<ReactElement>;
  }>('../src/app/review/[handId]/page.tsx');
  const handId = 'hand-unavailable';
  for (const [answer, signedOut] of [
    [json(401, { error: { code: 'not_authenticated', message: 'Sign in first', requestId: 'probe' } }), true],
    [json(401, { error: { code: 'session_expired', message: 'Session expired', requestId: 'probe' } }), true],
    [json(429, { error: { code: 'rate_limited', message: 'Try later', requestId: 'probe' } }), false],
    [outage(), false],
  ] as const) {
    const html = await withStubbedFetch(
      () => answer,
      () =>
        withAnonymousRequest('/review/[handId]', async () =>
          markup(await ReviewPage({ params: Promise.resolve({ handId }) })),
        ),
    );
    const nav = /<nav[^>]*>(.*?)<\/nav>/u.exec(html)?.[1] ?? '';
    const actions = [...nav.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([^<]+)<\/a>/gu)].map((link) =>
      link.slice(1),
    );
    assert.deepEqual(
      actions,
      signedOut
        ? [
            ['/play', 'Open a table'],
            ['/review', 'All hands'],
          ]
        : [
            [`/review/${handId}`, 'Try this hand again'],
            ['/review', 'All hands'],
            ['/lab', 'Scenario Lab'],
          ],
    );
    if (signedOut) assert.match(nav, /class="prl-btn prl-btn--primary prl-btn--md" href="\/play"/u);
  }
});
