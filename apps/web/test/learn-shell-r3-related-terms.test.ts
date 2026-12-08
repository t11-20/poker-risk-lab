import assert from 'node:assert/strict';
import { it } from 'node:test';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { styles } from './learn-shell-r3-support.ts';

it('draws both related-term lists as 44px tiles', () => {
  const learn = styles('learn');
  for (const link of ['.prl-learn-terms__list a', '.prl-term__related-link']) {
    const declarations = declarationsOf(learn, link);
    assert.equal(declarations.get('border'), '1px solid var(--prl-line)', link);
    assert.equal(declarations.get('min-block-size'), 'var(--prl-target-min)', link);
    assert.equal(declarations.get('text-decoration'), 'none', link);
  }
});
