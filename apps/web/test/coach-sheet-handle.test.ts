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
    assert.equal(handle(await render('complete')), 'Hand over');
  });

  it('puts the assumptions note over a report only', async () => {
    assert.match(await render('decision'), /class="prl-play__handle-note"/u);
    for (const state of ['loading', 'complete', 'undealt']) {
      assert.doesNotMatch(await render(state), /class="prl-play__handle-note"/u, state);
    }
  });
});
