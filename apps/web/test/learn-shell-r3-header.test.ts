import assert from 'node:assert/strict';
import { it } from 'node:test';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { NARROW, read, styles } from './learn-shell-r3-support.ts';

it('fits narrow header controls together without reducing the home link’s target', () => {
  const nav = styles('nav', NARROW);
  assert.equal(declarationsOf(nav, ':root').get('--prl-pill-gap'), 'var(--prl-space-2)');
  assert.equal(declarationsOf(nav, '.prl-shell__units').get('gap'), 'var(--prl-space-1)');
  assert.equal(
    declarationsOf(nav, '.prl-pillbar .prl-units__value').get('padding-inline'),
    'var(--prl-space-2)',
  );
  assert.equal(declarationsOf(nav, '.prl-pillbar__brand').get('min-inline-size'), 'var(--prl-target-min)');
  assert.equal(
    declarationsOf(nav, '.prl-shell__header-inner.prl-container').get('width'),
    'calc(100% - 2 * var(--prl-space-4))',
  );
});

it('keeps the scroll padding based on the measured border-box height of the sticky header', () => {
  const header = read('../src/components/SiteHeader.tsx');
  assert.match(header, /new ResizeObserver\(measure\)/u);
  assert.match(header, /header\.getBoundingClientRect\(\)\.height/u);
  assert.match(header, /setProperty\('--prl-pillbar-h'/u);
  assert.match(header, /observer\.disconnect\(\)/u);
});
