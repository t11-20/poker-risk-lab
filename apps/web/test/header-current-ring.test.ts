/**
 * The current tab's fill measured 1.17:1 (light) and 1.20:1 (dark) against the nav track, so weight
 * alone said where you were, while the Lab count's inverted chip at 13:1 was the loudest mark in the
 * nav. The current tab and the chosen theme word now carry a 1px `--prl-line-strong` ring (3.38:1 or
 * more against the fill and the track), drawn by a pseudo-element so no width moves and no rule sets
 * the `box-shadow` that is the focus halo. The count is an outlined tag.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';

const sheet = (path: string, ...media: string[]): string =>
  withMedia(readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, ''), ...media);
const nav = sheet('../src/styles/nav.css');
const forced = sheet('../src/styles/nav.css', '(forced-colors: active)');
const current = '.prl-nav--pill .prl-nav__link[aria-current="page"]';
const chosen = '.prl-shell__theme .prl-theme__input:checked + .prl-theme__word';

it('rings the current tab with a line-strong edge that takes no space', () => {
  assert.equal(declarationsOf(nav, current).get('position'), 'relative');
  const ring = declarationsOf(nav, `${current}::after`);
  assert.equal(ring.get('content'), '""');
  assert.equal(ring.get('position'), 'absolute');
  assert.equal(ring.get('inset'), '0');
  assert.equal(ring.get('border'), '1px solid var(--prl-line-strong)');
  assert.equal(ring.get('border-radius'), 'inherit');
  assert.equal(ring.get('pointer-events'), 'none');
});

it('leaves hover as the plain fill, so only the current tab is ringed', () => {
  assert.equal(declarationsOf(nav, '.prl-nav--pill .prl-nav__link:hover::after').size, 0);
  assert.doesNotMatch(nav, /\.prl-nav__link:hover::after/u);
});

it('makes the Lab count an outlined tag in secondary ink, the same width as before', () => {
  const count = declarationsOf(nav, '.prl-nav__count');
  assert.equal(count.get('background-color'), 'transparent');
  assert.equal(count.get('color'), 'var(--prl-text-secondary)');
  assert.equal(count.get('border'), '1px solid var(--prl-line)');
  // The 1px border comes out of the padding, so the chip and the tab keep their width.
  assert.equal(count.get('padding-inline'), 'calc(var(--prl-space-3) - 1px)');
});

it('insets the chosen theme fill 3px inside the switch, like the current tab, with the same ring', () => {
  assert.equal(declarationsOf(nav, '.prl-shell__theme .prl-theme__word').get('position'), 'relative');
  assert.equal(declarationsOf(nav, '.prl-shell__theme .prl-theme__word').get('isolation'), 'isolate');
  assert.equal(declarationsOf(nav, chosen).get('background-color'), 'transparent');
  const plate = declarationsOf(nav, '.prl-shell__theme .prl-theme__word::before');
  assert.equal(plate.get('content'), '""');
  assert.equal(plate.get('position'), 'absolute');
  assert.equal(plate.get('inset'), 'calc(var(--prl-space-1) + 1px)');
  assert.equal(plate.get('z-index'), '-1');
  const fill = declarationsOf(nav, `${chosen}::before`);
  assert.equal(fill.get('border'), '1px solid var(--prl-line-strong)');
  assert.equal(fill.get('background-color'), 'var(--prl-surface-active)');
  // Hover is inset too, or the hovered word would fill to the edge the chosen one stops short of.
  const hover = declarationsOf(nav, '.prl-shell__theme .prl-theme__option:hover .prl-theme__word::before');
  assert.equal(hover.get('background-color'), 'var(--prl-surface-hover)');
});

it('hands forced colours back to the Highlight edge and fill, with no second ring', () => {
  assert.equal(declarationsOf(forced, `${current}::after`).get('display'), 'none');
  assert.equal(declarationsOf(forced, '.prl-shell__theme .prl-theme__word::before').get('display'), 'none');
  assert.equal(declarationsOf(forced, chosen).get('background-color'), 'Highlight');
});
