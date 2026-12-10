import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const play = await importPage<{
  default(props: { searchParams: Promise<{ state: string }> }): Promise<ReactElement>;
}>('../src/app/play/page.tsx');
const render = async (state: string): Promise<string> =>
  markup(await play.default({ searchParams: Promise.resolve({ state }) }));
const handle = (html: string): string | undefined =>
  /class="prl-play__handle-word">([^<]*)</u.exec(html)?.[1];

describe('the phone Coach sheet handle', () => {
  it('names what the closed sheet holds (REGRESSION)', async () => {
    // Every state read "Show the analysis", with the assumptions caveat over "Hand over".
    assert.equal(handle(await render('decision')), 'Show the analysis');
    assert.equal(handle(await render('loading')), 'Analysis loading');
    // The finished-hand fixture carries a review link, so its handle offers the review.
    assert.equal(handle(await render('complete')), 'Hand over: review it');
    // Short enough for one line of the peek at 200% text at 390, where a 26-letter label took two.
    assert.equal(handle(await render('seated-out')), 'No analysis yet');
  });

  it('puts the assumptions note over a report only', async () => {
    assert.match(await render('decision'), /class="prl-play__handle-note"/u);
    for (const state of ['loading', 'complete', 'seated-out']) {
      assert.doesNotMatch(await render(state), /class="prl-play__handle-note"/u, state);
    }
  });
});
