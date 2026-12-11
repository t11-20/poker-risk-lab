/**
 * Between 900 and 1279px an uncapped lesson sheet left its prose filling half of every full-width box.
 * `test:layout` cannot see this: nothing overlaps, and its widths never sample the 900-999px band.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { declarationsOf, mediaBlocks, ruleValue } from '../../../packages/ui/test/support/css-math.ts';
import { read, styles } from './learn-shell-r3-support.ts';

const TABLET = ['(min-width: 37.5em)', '(min-width: 48em)', '(width < 62.5em)'];
const BAND = [...TABLET, '(min-width: 56.25em)', '(56.25em <= width < 62.5em)'];
const WIDE = ['(min-width: 37.5em)', '(min-width: 48em)', '(min-width: 56.25em)', '(min-width: 62.5em)'];

it('lays out the sticky contents rail beside the sheet from 62.5em', () => {
  const wide = styles('learn', ...WIDE);
  assert.equal(
    ruleValue(wide, '.prl-learn-lesson__layout', 'grid-template-columns'),
    'var(--prl-learn-rail) minmax(0, 1fr)',
  );
  assert.equal(ruleValue(wide, '.prl-learn-contents', 'position'), 'sticky');
  assert.match(ruleValue(wide, '.prl-learn-lesson', 'width') ?? '', /var\(--prl-learn-rail\)/u);
  for (const narrower of [styles('learn', ...TABLET), styles('learn', ...BAND)]) {
    assert.equal(ruleValue(narrower, '.prl-learn-lesson__layout', 'grid-template-columns'), 'minmax(0, 1fr)');
    assert.equal(ruleValue(narrower, '.prl-learn-contents', 'position'), undefined);
  }
});

it('caps the sheet at the measure and its gutters only from 56.25em up to the rail', () => {
  const band = ruleValue(styles('learn', ...BAND), '.prl-learn-lesson', 'width') ?? '';
  assert.match(
    band,
    /^min\( var\(--prl-container\), calc\(var\(--prl-measure\) \+ 2 \* var\(--prl-learn-sheet-x\)/u,
  );
  assert.doesNotMatch(band, /--prl-learn-rail/u);
  assert.equal(ruleValue(styles('learn', ...TABLET), '.prl-learn-lesson', 'width'), 'var(--prl-container)');
});

it('leaves nothing of the rail in an 80em block', () => {
  const sheet = read('../src/styles/learn.css').replace(/\/\*[\s\S]*?\*\//gu, '');
  assert.ok(mediaBlocks(sheet).length > 0, 'read no @media block');
  const at80 = mediaBlocks(sheet)
    .filter((block) => block.condition === '(min-width: 80em)')
    .map((block) => block.body)
    .join('');
  for (const selector of ['.prl-learn-lesson', '.prl-learn-lesson__layout', '.prl-learn-contents']) {
    assert.deepEqual([...declarationsOf(at80, selector).keys()], [], `${selector} still set at 80em`);
  }
});
