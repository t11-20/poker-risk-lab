/**
 * A one-line rail link sat 6px from the top of its 44px box and 20px from the bottom, and two of the
 * curriculum's three head figures carried a paragraph margin the third did not.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { conditionPaths, declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';

const learn = readFileSync(new URL('../src/styles/learn.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);
const base = readFileSync(new URL('../../../packages/ui/src/styles/base.css', import.meta.url), 'utf8');
// Every condition learn.css declares, nested ones with their enclosers, so an override in any block shows.
const paths = [[], ...conditionPaths(learn)];

it('centres a short rail label in the target floor and keeps the index on the first line', () => {
  assert.ok(paths.length > 2, 'learn.css declared no conditions to read');
  for (const media of paths) {
    const link = declarationsOf(withMedia(learn, ...media), '.prl-learn-contents__link');
    assert.equal(link.get('align-content'), 'center', `at ${media.join(' ') || 'every size'}`);
    assert.equal(link.get('align-items'), 'start', `at ${media.join(' ') || 'every size'}`);
  }
});

it('drops the paragraph margin under a head figure’s note, so the figures’ gap alone spaces them', () => {
  // The margin it cancels, so a base.css change that drops it leaves this rule pointless, not wrong.
  assert.match(base, /\np\s*\{[^}]*margin-block-end:\s*var\(--prl-space-6\)/u);
  for (const media of paths) {
    const note = declarationsOf(withMedia(learn, ...media), '.prl-learn-page__figures .prl-metric__note');
    assert.equal(note.get('margin-block-end'), 'var(--prl-space-0)', `at ${media.join(' ') || 'every size'}`);
  }
});
