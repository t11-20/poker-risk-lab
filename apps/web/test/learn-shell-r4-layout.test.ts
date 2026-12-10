import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ruleValue, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { PHONE, read, styles } from './learn-shell-r3-support.ts';

it('shares the four Home card rows at desktop widths and keeps the links touch-sized', () => {
  const wide = styles('home', '(min-width: 56.25em)');
  const narrow = styles('home', '(min-width: 37.5em)', '(width < 56.25em)');
  assert.equal(ruleValue(wide, '.prl-home__ways', 'grid-template-rows'), 'repeat(4, auto)');
  assert.equal(ruleValue(wide, '.prl-home__way', 'grid-row'), 'span 4');
  assert.equal(ruleValue(wide, '.prl-home__way', 'grid-template-rows'), 'subgrid');
  assert.equal(ruleValue(narrow, '.prl-home__way', 'grid-template-rows'), undefined);
  for (const layout of [narrow, wide]) {
    assert.equal(ruleValue(layout, '.prl-home__way-link a', 'min-block-size'), 'var(--prl-target-min)');
    assert.equal(ruleValue(layout, '.prl-home__way-link a', 'max-inline-size'), '100%');
  }
});

it('aligns the wide curriculum figures to the title without laying them out beside narrow text', () => {
  const wide = styles('learn', '(min-width: 62.5em)');
  const narrow = styles('learn');
  const figures = '.prl-learn-page__figures';
  assert.equal(ruleValue(wide, figures, 'grid-row'), '2 / span 7');
  assert.equal(ruleValue(wide, figures, 'align-self'), 'start');
  assert.equal(ruleValue(narrow, figures, 'grid-row'), undefined);
});

it('wraps the curriculum figures by content below the rail, so the last never sits alone', () => {
  const below = styles('learn', '(width < 62.5em)');
  const figures = '.prl-learn-page__figures';
  assert.equal(ruleValue(below, figures, 'display'), 'flex');
  assert.equal(ruleValue(below, figures, 'flex-wrap'), 'wrap');
  assert.equal(ruleValue(below, `${figures} > *`, 'flex'), '1 1 var(--prl-space-15)');
  assert.equal(ruleValue(styles('learn', '(min-width: 62.5em)'), figures, 'display'), undefined);
});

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
