import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

it('puts both chooser actions together in the empty state', async () => {
  const { default: Chooser } = await importPage<{
    default(props: { searchParams: Promise<object> }): Promise<ReactElement>;
  }>('../src/app/legends/hand-review/page.tsx');
  const html = markup(await Chooser({ searchParams: Promise.resolve({}) }));
  const actions = /<div class="prl-btn-row">([\s\S]*?)<\/div>/u.exec(html)?.[1] ?? '';
  assert.match(actions, /href="\/legends\/hand-review\/demo">See the worked example</u);
  assert.match(actions, /href="\/review">Open your hand history</u);
});

it('pairs the caveats within each Legends decision', async () => {
  const { default: Demo } = await importPage<{
    default(): ReactElement;
  }>('../src/app/legends/hand-review/demo/page.tsx');
  const demo = markup(Demo());
  const groups = demo.split('<div class="prl-legend-decision__caveats">').slice(1);
  assert.equal(groups.length, 3);
  for (const group of groups) {
    assert.match(group, /^<[^>]*class="prl-assumptions"[\s\S]*?class="prl-uncertainty"/u);
  }
});
