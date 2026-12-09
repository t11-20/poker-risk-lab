import assert from 'node:assert/strict';
import { it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { importPage, json, markup, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

it('uses the replay-specific not-found boundary for missing and malformed hand ids', async () => {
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
        await assert.rejects(
          withAnonymousRequest('/review/[handId]', () => ReviewPage({ params: Promise.resolve({ handId }) })),
          { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' },
        );
      }
      assert.equal(calls.length, 1);
    },
  );

  const { default: ReviewNotFound } = await importPage<{ default: () => ReactElement }>(
    '../src/app/review/[handId]/not-found.tsx',
  );
  const html = markup(ReviewNotFound());
  assert.match(html, /<h1[^>]*>No hand with this id<\/h1>/u);
  assert.match(html, /<a class="prl-crumb" href="\/review">Hand history<\/a>/u);
  assert.match(
    html,
    /<a class="prl-btn prl-btn--primary prl-btn--md" href="\/review">Back to your hand history<\/a>/u,
  );
});
