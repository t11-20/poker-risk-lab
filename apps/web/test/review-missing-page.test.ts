import assert from 'node:assert/strict';
import { it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { importPage, json, markup, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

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
