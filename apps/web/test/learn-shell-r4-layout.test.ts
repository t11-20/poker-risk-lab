import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ruleValue } from '../../../packages/ui/test/support/css-math.ts';
import { styles } from './learn-shell-r3-support.ts';

it('shares the four Home card rows at desktop widths and keeps the links touch-sized', () => {
  const wide = styles('home', '(min-width: 56.25em)');
  const narrow = styles('home', '(min-width: 37.5em)', '(width < 56.25em)');
  assert.equal(ruleValue(wide, '.prl-home__ways', 'grid-template-rows'), 'repeat(4, auto)');
  assert.equal(ruleValue(wide, '.prl-home__way', 'grid-row'), 'span 4');
  assert.equal(ruleValue(wide, '.prl-home__way', 'grid-template-rows'), 'subgrid');
  assert.equal(ruleValue(narrow, '.prl-home__way', 'grid-template-rows'), undefined);
  for (const layout of [narrow, wide]) {
    assert.equal(ruleValue(layout, '.prl-home__way-link a', 'min-block-size'), 'var(--prl-target-min)');
  }
});
