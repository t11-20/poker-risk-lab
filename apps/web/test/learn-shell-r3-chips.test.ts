import assert from 'node:assert/strict';
import { it } from 'node:test';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { styles } from './learn-shell-r3-support.ts';

it('uses one edge on neutral Learn chips in the intro, calculators and popovers', () => {
  const learn = styles('learn');
  for (const scope of ['.prl-learn-start', '.prl-learn-calc', '.prl-term']) {
    const selector = `${scope} .prl-chip[data-tone="neutral"]`;
    assert.equal(declarationsOf(learn, selector).get('border-color'), 'var(--prl-line)', selector);
  }
});
