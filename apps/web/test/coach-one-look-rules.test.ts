/**
 * One Coach wherever it is hosted: the ruled rows Play had are the component's own, and the hosts that
 * span the page share a row between the assumptions and the certainty note.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  atRuleBodies,
  declarationsOf,
  ruleValue as value,
} from '../../../packages/ui/test/support/css-math.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...path: string[]): string =>
  readFileSync(join(here, ...path), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const components = read('..', '..', '..', 'packages', 'ui', 'src', 'styles', 'components.css');
const play = read('..', 'src', 'styles', 'play.css');
const lab = read('..', 'src', 'styles', 'lab.css');
const legends = read('..', 'src', 'styles', 'legends.css');
const editor = read('..', 'src', 'styles', 'spot-editor.css');

describe('the Coach has one look', () => {
  it('rules a supporting figure as a row in every host, not a box in a box (REGRESSION)', () => {
    // The replay, the Lab and compare drew each figure as a card in a grey section in the panel.
    const row = '.prl-coach__section .prl-stat';
    assert.equal(value(components, row, 'border'), '0');
    assert.equal(value(components, row, 'border-block-start'), 'var(--prl-hairline)');
    assert.equal(value(components, row, 'background-color'), 'transparent');
    assert.equal(value(components, '.prl-coach__section', 'background-color'), 'var(--prl-surface-raised)');
    assert.equal(
      value(components, '.prl-coach__section--equity', 'background-color'),
      'var(--prl-surface-inset)',
    );
    assert.equal(value(components, '.prl-coach .prl-metric__note', 'margin'), '0');
    assert.equal(value(components, '.prl-coach .prl-metric__delta', 'margin'), '0');
  });

  it('keeps label over value in the shared rows, never a bare auto track', () => {
    assert.equal(value(components, '.prl-stat__pair', 'grid-template-columns'), 'minmax(0, 1fr)');
    for (const [name, sheet] of Object.entries({ components, play, lab, legends, editor })) {
      assert.doesNotMatch(sheet, /prl-stat__pair[^{]*\{[^}]*1fr\) auto/u, name);
    }
  });

  it('leaves Play only its rail sizes, so the two cannot drift apart again', () => {
    assert.doesNotMatch(play, /\.prl-play[^{},]*\.prl-stat(?:__pair)?\s*[,{]/u);
    assert.equal(value(play, '.prl-play .prl-coach__section', 'background-color'), undefined);
  });
});

describe('the Coach where it spans the page', () => {
  // `declarationsOf` splits a selector list at its commas, which would cut the `:is()` in two.
  const pairedRow = (body: string, page: string): boolean =>
    new RegExp(
      `\\${page} \\.prl-coach > :is\\(\\.prl-assumptions, \\.prl-uncertainty\\) \\{\\s*grid-column: auto;`,
      'u',
    ).test(body);

  it('pairs the assumptions and the certainty note in the Lab (REGRESSION)', () => {
    // Each was a 1,206px box around a 60ch column at 1440.
    const wide = atRuleBodies(lab, '@container prl-stage (min-width: 64rem)');
    assert.equal(
      declarationsOf(wide, '.prl-stage .prl-coach').get('grid-template-columns'),
      'repeat(2, minmax(0, 1fr))',
    );
    assert.equal(declarationsOf(wide, '.prl-stage .prl-coach > *').get('grid-column'), '1 / -1');
    assert.ok(pairedRow(wide, '.prl-stage'));
  });

  it('pairs them on /legends/compare too', () => {
    const wide = atRuleBodies(legends, '@media (min-width: 64em)');
    assert.equal(
      declarationsOf(wide, '.prl-legend-page .prl-coach').get('grid-template-columns'),
      'repeat(2, minmax(0, 1fr))',
    );
    assert.equal(declarationsOf(wide, '.prl-legend-page .prl-coach > *').get('grid-column'), '1 / -1');
    assert.ok(pairedRow(wide, '.prl-legend-page'));
  });

  it('keeps the boxes a full row at every width in Play', () => {
    assert.doesNotMatch(play, /\.prl-coach\s*\{[^}]*repeat\(2/u);
  });
});

describe('Coach titles', () => {
  it('set the Lab and editor Coach titles at Play’s heading size (REGRESSION)', () => {
    assert.equal(value(lab, '.prl-stage .prl-coach__title', 'font-size'), 'var(--prl-type-heading)');
    assert.equal(value(editor, '.prl-spot-editor .prl-coach__title', 'font-size'), 'var(--prl-type-heading)');
    assert.equal(value(play, '.prl-play .prl-coach__title', 'font-size'), 'var(--prl-type-heading)');
  });

  it('sets the table heading inside the Lab’s situation panel at the panel title size', () => {
    assert.equal(value(lab, '.prl-stage .prl-table__heading', 'font-size'), 'var(--prl-type-heading)');
  });

  it('leaves compare’s Coach title a peer of its sibling section headings', () => {
    assert.doesNotMatch(legends, /prl-coach__title/u);
  });
});

describe('the phone lobby', () => {
  it('gives back the closed sheet’s room when the sheet is hidden (REGRESSION)', () => {
    // A `:has()` nested in `:has()` is invalid CSS, so the whole rule would be dropped.
    const phone = atRuleBodies(play, '@media (width < 37.5em)');
    const rule = /(\.prl-play:has\([^{]*\))\s*\{\s*padding-block-end: var\(--prl-space-8\);/u.exec(phone);
    // Not the peek variable: `--prl-space-0` is a unitless 0, and `calc(0 + 2.5rem)` is invalid.
    assert.ok(rule, 'no rule gives back the sheet peek on a phone');
    const selector = rule[1] ?? '';
    assert.equal(selector.match(/:has\(/gu)?.length, 1, `nested :has() in ${selector}`);
    const states = [...selector.matchAll(/\[data-state="([^"]+)"\]/gu)].map((match) => match[1]);
    assert.deepEqual(states, ['idle', 'undealt', 'error']);
    assert.match(selector, /> \.prl-play__coach\s*> \.prl-play__coach-body\s*> \.prl-empty/u);
  });
});
