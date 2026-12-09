import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';

it('leaves the header budget to CSS from the first render', () => {
  const source = readFileSync(new URL('../src/components/SiteHeader.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /ResizeObserver|addEventListener\(['"]resize|data-fits-sticky/u);
});
