/**
 * On a phone the Coach, its sections and the boxes in them each spent a border and padding, which left
 * section text about 250px of 390. Outside /play and /review the Coach drops its own box there.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { declarationsOf, withMedia } from './support/css-math.ts';

const css = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

const PHONE = '(20em <= width < 37.5em)';
const SCOPE = ':is(.prl-legend-page, .prl-spot-editor, .prl-stage)';
/** `declarationsOf` splits a selector list at commas, so the scope's own commas are folded first. */
const folded = (sheet: string): string => sheet.replaceAll(SCOPE, '.scope');

describe('the Coach on a phone, outside the table and the replay', () => {
  const phone = folded(withMedia(css, PHONE));

  it('drops its own side padding, side edges and panel fill', () => {
    const coach = declarationsOf(phone, '.scope .prl-coach');
    assert.equal(coach.get('padding-inline'), '0');
    assert.equal(coach.get('border-inline'), '0');
    assert.equal(coach.get('border-radius'), '0');
    assert.equal(coach.get('background-color'), 'transparent');
  });

  it('keeps each section a box, with a narrower inset', () => {
    assert.equal(
      declarationsOf(phone, '.scope .prl-coach__section').get('padding-inline'),
      'var(--prl-space-5)',
    );
  });

  it('applies at no other width', () => {
    assert.equal(declarationsOf(folded(withMedia(css)), '.scope .prl-coach').size, 0);
  });
});
