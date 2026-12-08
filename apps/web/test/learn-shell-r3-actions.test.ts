import assert from 'node:assert/strict';
import { it } from 'node:test';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { PHONE, styles } from './learn-shell-r3-support.ts';

it('gives the next lesson its own row and lets all lesson and home actions fill a phone', () => {
  const desktopFoot = declarationsOf(styles('learn'), '.prl-learn-lesson__foot');
  assert.equal(desktopFoot.get('display'), 'grid');
  assert.equal(desktopFoot.get('grid-template-columns'), 'repeat(2, auto)');
  assert.equal(desktopFoot.get('justify-content'), 'start');
  assert.equal(desktopFoot.get('justify-items'), 'start');
  assert.equal(
    declarationsOf(styles('learn'), '.prl-learn-lesson__foot > .prl-btn--primary').get('grid-column'),
    '1 / -1',
  );
  const phoneFoot = declarationsOf(styles('learn', PHONE), '.prl-learn-lesson__foot');
  assert.equal(phoneFoot.get('grid-template-columns'), 'minmax(0, 1fr)');
  assert.equal(phoneFoot.get('justify-items'), 'stretch');
  assert.equal(
    declarationsOf(styles('home', PHONE), '.prl-home__actions > .prl-btn').get('flex'),
    '1 1 100%',
  );
});
