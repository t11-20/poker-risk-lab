import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ruleValue, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { PHONE, read, styles } from './learn-shell-r3-support.ts';

it('draws the contents start bar in forced colours only on the current link', () => {
  const forced = styles('learn', '(forced-colors: active)');
  const link = '.prl-learn-contents__link';
  assert.equal(
    ruleValue(forced, `${link}:not([aria-current="true"])`, 'border-inline-start-color'),
    'Canvas',
  );
  assert.equal(ruleValue(forced, `${link}[aria-current="true"]`, 'border-inline-start-color'), 'Highlight');
});

it('wraps footer links on phones while keeping their touch target size', () => {
  const sheet = read('../src/app/globals.css').replace(/\/\*[\s\S]*?\*\//gu, '');
  const phone = withMedia(sheet, PHONE);
  const tablet = withMedia(sheet, '(min-width: 37.5em)');
  assert.equal(ruleValue(phone, '.prl-footer__list', 'display'), 'flex');
  assert.equal(ruleValue(phone, '.prl-footer__list', 'flex-wrap'), 'wrap');
  assert.equal(ruleValue(tablet, '.prl-footer__list', 'display'), 'grid');
  assert.equal(ruleValue(phone, '.prl-footer__inner', 'grid-template-columns'), 'minmax(0, 1fr)');
  assert.equal(ruleValue(phone, '.prl-footer__item', 'min-inline-size'), '0');
  assert.equal(ruleValue(phone, '.prl-footer__link', 'min-height'), 'var(--prl-target-min)');
});
