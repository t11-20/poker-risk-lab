import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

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
