import assert from 'node:assert/strict';
import { it } from 'node:test';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { styles } from './learn-shell-r3-support.ts';

it('uses sentence-case legal metadata at the standard label size', () => {
  const label = declarationsOf(styles('legal'), '.prl-legal__meta dt');
  assert.equal(label.get('font-size'), 'var(--prl-type-label)');
  assert.equal(label.get('letter-spacing'), 'var(--prl-tracking-label)');
  assert.equal(label.has('text-transform'), false);
});
