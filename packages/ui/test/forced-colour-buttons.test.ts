/**
 * In forced colours an anchor styled as a secondary button was inked LinkText, louder than the primary
 * beside it, and an `aria-disabled` button looked enabled. The cascade is resolved over base.css and
 * components.css, because a selector-text match cannot see which state rule wins.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { type CascadeElement, candidates, resolve } from './support/css-cascade.ts';
import { withMedia } from './support/css-math.ts';

const FORCED = '(forced-colors: active)';
const read = (file: string): string =>
  readFileSync(new URL(`../src/styles/${file}.css`, import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );
const sheet = (components = read('components')): string => withMedia(read('base') + components, FORCED);

const anchor = (variant: string, ...states: string[]): CascadeElement => ({
  tag: 'a',
  classes: ['prl-btn', `prl-btn--${variant}`, 'prl-btn--md'],
  attrs: { href: '/learn' },
  states,
});
const button = (variant: string, attrs: Record<string, string>, ...states: string[]): CascadeElement => ({
  tag: 'button',
  classes: ['prl-btn', `prl-btn--${variant}`, 'prl-btn--md'],
  attrs,
  states,
});
const label = (el: CascadeElement): string =>
  `<${el.tag} ${el.classes.at(1)}${Object.keys(el.attrs)
    .filter((name) => name !== 'href')
    .map((name) => ` ${name}`)
    .join('')}>${el.states.map((state) => `:${state}`).join('')}`;

describe('a button in forced colours', () => {
  const css = sheet();

  for (const variant of ['primary', 'secondary', 'ghost']) {
    for (const states of [[], ['hover'], ['active']]) {
      const el = anchor(variant, ...states);
      it(`inks ${label(el)} ButtonText, as a <button> of that variant is`, () => {
        const won = resolve(css, el, 'color');
        assert.equal(
          won.value,
          'ButtonText',
          `${label(el)} resolves to ${won.value} via \`${won.selector}\``,
        );
      });
    }
  }

  it('out-ranks the secondary hover rule rather than missing it', () => {
    const all = candidates(css, anchor('secondary', 'hover'), 'color');
    assert.ok(
      all.some((rule) => rule.selector.startsWith('.prl-btn--secondary:hover') && rule !== all.at(-1)),
      `the hover rule was not in the comparison: ${all.map((rule) => rule.selector).join(' | ')}`,
    );
  });

  it('loses the hover form when only the at-rest anchor rule is kept (NEGATIVE CONTROL)', () => {
    const rest = 'a.prl-btn:not([aria-disabled="true"])';
    const restOnly = read('components').replace(
      `${rest},\n  ${rest}:hover,\n  ${rest}:active {`,
      `${rest} {`,
    );
    assert.notEqual(restOnly, read('components'), 'the anchor rule was not found to cut down');
    const won = resolve(sheet(restOnly), anchor('secondary', 'hover'), 'color');
    assert.notEqual(won.value, 'ButtonText');
  });

  for (const [variant, attrs, states] of [
    ['secondary', { 'aria-disabled': 'true' }, []],
    ['secondary', { 'aria-disabled': 'true' }, ['hover']],
    ['primary', { 'aria-disabled': 'true' }, []],
    ['primary', { disabled: '' }, ['disabled']],
    ['ghost', { 'aria-disabled': 'true' }, []],
  ] as const) {
    const el = button(variant, attrs, ...states);
    it(`greys ${label(el)} as the platform greys a native disabled button`, () => {
      for (const property of ['color', 'border-color']) {
        const won = resolve(css, el, property);
        assert.equal(won.value, 'GrayText', `${property} resolves to ${won.value} via \`${won.selector}\``);
      }
    });
  }

  it('leads the row with a 2px Highlight edge on an available primary, and drops it when disabled', () => {
    const primary = button('primary', {});
    assert.equal(resolve(css, primary, 'border-color').value, 'Highlight');
    assert.equal(resolve(css, primary, 'border-width').value, '2px');
    assert.equal(resolve(css, button('secondary', {}), 'border-width').value, '1px');
    assert.equal(resolve(css, button('primary', { 'aria-disabled': 'true' }), 'border-width').value, '1px');
    assert.equal(resolve(css, button('primary', { disabled: '' }, 'disabled'), 'border-width').value, '1px');
  });
});
