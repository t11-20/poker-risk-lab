import assert from 'node:assert/strict';
import { it } from 'node:test';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { PHONE, styles } from './learn-shell-r3-support.ts';

it('lets the lesson-end and home actions fill a phone', () => {
  for (const [file, selector] of [
    ['learn', '.prl-learn-read .prl-btn'],
    ['home', '.prl-home__actions > .prl-btn'],
  ] as const) {
    assert.equal(declarationsOf(styles(file, PHONE), selector).get('flex'), '1 1 100%', selector);
  }
});
