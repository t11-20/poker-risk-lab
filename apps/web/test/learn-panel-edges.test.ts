/**
 * The lesson's end panels share the sheet's text edge, the home lists keep their own spacing inside a
 * subgrid row, and the finish panel's empty live region takes no space while staying mounted.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';

const sheet = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const learn = sheet('../src/styles/learn.css');
const home = sheet('../src/styles/home.css');

it('pads the panels after the lesson sheet to the sheet’s own inline edge', () => {
  const panel = declarationsOf(learn, '.prl-learn-lesson__body > .prl-panel');
  assert.equal(panel.get('padding-inline'), 'var(--prl-learn-sheet-x)');
});

it('starts each home list at the top of its subgrid row instead of stretching its gaps', () => {
  assert.equal(declarationsOf(home, '.prl-home__way-points').get('align-content'), 'start');
});

it('collapses the finish panel’s empty status line without unmounting it', () => {
  assert.equal(
    declarationsOf(learn, '.prl-learn-read__actions').get('--prl-stack-gap'),
    'var(--prl-space-0)',
  );
  const spoken = declarationsOf(learn, '.prl-learn-read__status:not(:empty)');
  assert.equal(spoken.get('margin-block-start'), 'var(--prl-space-6)');
  assert.doesNotMatch(learn, /\.prl-learn-read__status[^{]*\{[^}]*display:\s*none/u);
});
