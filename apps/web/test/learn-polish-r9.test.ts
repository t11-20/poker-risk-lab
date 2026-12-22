/** A one-line rail link sat 6px from the top of its 44px box and 20px from the bottom. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { conditionPaths, declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';

const learn = readFileSync(new URL('../src/styles/learn.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);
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
