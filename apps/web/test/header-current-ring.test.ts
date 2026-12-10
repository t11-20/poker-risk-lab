/**
 * The current tab's fill is 1.2:1 against the track, so a line-strong ring marks it, drawn by a
 * pseudo-element because a border moves widths and a box-shadow deletes the focus halo.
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
const cta = '.prl-pillbar__cta';
const themes = ['.prl-shell__theme', '.prl-sheet__foot'];

it('rings the current tab with a line-strong edge that takes no space', () => {
  assert.equal(declarationsOf(nav, current).get('position'), 'relative');
  for (const property of ['border', 'border-width', 'border-style']) {
    assert.equal(declarationsOf(nav, current).get(property), undefined, `the tab itself sets ${property}`);
  }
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

for (const theme of themes) {
  const word = `${theme} .prl-theme__word`;
  const chosen = `${theme} .prl-theme__input:checked + .prl-theme__word`;

  it(`insets the chosen theme fill and adds a ring in ${theme}`, () => {
    assert.equal(declarationsOf(nav, word).get('position'), 'relative');
    assert.equal(declarationsOf(nav, word).get('isolation'), 'isolate');
    assert.equal(declarationsOf(nav, chosen).get('background-color'), 'transparent');
    const plate = declarationsOf(nav, `${word}::before`);
    assert.equal(plate.get('content'), '""');
    assert.equal(plate.get('position'), 'absolute');
    assert.equal(plate.get('inset'), 'calc(var(--prl-space-1) + 1px)');
    assert.equal(plate.get('z-index'), '-1');
    const fill = declarationsOf(nav, `${chosen}::before`);
    assert.equal(fill.get('border'), '1px solid var(--prl-line-strong)');
    assert.equal(fill.get('background-color'), 'var(--prl-surface-active)');
    const hover = declarationsOf(nav, `${theme} .prl-theme__option:hover .prl-theme__word::before`);
    assert.equal(hover.get('background-color'), 'var(--prl-surface-hover)');
  });

  it(`marks the chosen theme with an inset ring in forced colors in ${theme}`, () => {
    assert.equal(declarationsOf(forced, chosen).get('color'), 'CanvasText');
    const ring = declarationsOf(forced, `${chosen}::before`);
    assert.equal(ring.get('border'), '2px solid Highlight');
    assert.equal(ring.get('background-color'), 'transparent');
  });
}

it('gives the current destination a forced-color fill and Play a separate button edge', () => {
  assert.equal(declarationsOf(forced, `${current}::after`).get('display'), 'none');
  assert.equal(declarationsOf(forced, cta).get('border-color'), 'ButtonText');
  // Once the header is stuck, its (0,3,0) pill-group edge would replace Play's button edge.
  const stuck = '.prl-shell__header[data-stuck="true"]';
  assert.equal(declarationsOf(forced, `${stuck} ${cta}`).get('border-color'), 'ButtonText');
  assert.equal(
    declarationsOf(forced, `${stuck} ${cta}[aria-current="page"]`).get('border-color'),
    'Highlight',
  );
  const currentPlay = `${cta}[aria-current="page"]`;
  for (const selector of [current, currentPlay]) {
    const tab = declarationsOf(forced, selector);
    assert.equal(tab.get('background-color'), 'Highlight');
    assert.equal(tab.get('color'), 'HighlightText');
    assert.equal(tab.get('forced-color-adjust'), 'none');
    assert.equal(declarationsOf(forced, `${selector}:focus-visible`).get('outline-color'), 'HighlightText');
  }
  assert.equal(declarationsOf(forced, `${currentPlay}:not(:focus-visible)`).get('outline'), 'none');
  const count = declarationsOf(forced, `${current} .prl-nav__count`);
  assert.equal(count.get('color'), 'HighlightText');
  assert.equal(count.get('border-color'), 'HighlightText');
});
