/**
 * In forced colours an anchor styled as a secondary button was inked LinkText, louder than the primary
 * beside it, and an `aria-disabled` button looked enabled. The cascade is resolved here by specificity
 * and source order over base.css and components.css, because a selector-text match cannot see which
 * state rule wins.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { withMedia } from './support/css-math.ts';

const FORCED = '(forced-colors: active)';
const read = (file: string): string =>
  readFileSync(new URL(`../src/styles/${file}.css`, import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );
const sheet = (components = read('components')): string => withMedia(read('base') + components, FORCED);

interface Element {
  readonly tag: string;
  readonly classes: readonly string[];
  readonly attrs: Readonly<Record<string, string>>;
  readonly states: readonly string[];
}

/** Splits on commas outside parentheses. */
function splitList(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++;
    else if (list[i] === ')') depth--;
    else if (list[i] === ',' && depth === 0) {
      parts.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts.filter((part) => part !== '');
}

/** Specificity as one number, or null when the compound cannot match. Combinators never match here. */
function matchCompound(selector: string, el: Element): number | null {
  let rest = selector.trim();
  let specificity = 0;
  const tag = /^([a-z][a-z0-9-]*|\*)/u.exec(rest);
  if (tag !== null) {
    if (tag[1] !== '*' && tag[1] !== el.tag) return null;
    if (tag[1] !== '*') specificity += 1;
    rest = rest.slice(tag[0].length);
  }
  while (rest !== '') {
    const cls = /^\.([a-z0-9_-]+)/iu.exec(rest);
    if (cls !== null) {
      if (!el.classes.includes(cls[1] ?? '')) return null;
      specificity += 100;
      rest = rest.slice(cls[0].length);
      continue;
    }
    const attr = /^\[([a-z-]+)(?:="([^"]*)")?\]/u.exec(rest);
    if (attr !== null) {
      const value = el.attrs[attr[1] ?? ''];
      if (value === undefined || (attr[2] !== undefined && value !== attr[2])) return null;
      specificity += 100;
      rest = rest.slice(attr[0].length);
      continue;
    }
    const not = /^:not\(/u.exec(rest);
    if (not !== null) {
      let depth = 1;
      let end = not[0].length;
      while (depth > 0 && end < rest.length) {
        if (rest[end] === '(') depth++;
        if (rest[end] === ')') depth--;
        end++;
      }
      const args = splitList(rest.slice(not[0].length, end - 1));
      if (args.some((arg) => matchCompound(arg, el) !== null)) return null;
      specificity += Math.max(...args.map((arg) => specificityOf(arg)));
      rest = rest.slice(end);
      continue;
    }
    const pseudo = /^:([a-z-]+)/u.exec(rest);
    if (pseudo !== null && !rest.startsWith('::')) {
      if (!el.states.includes(pseudo[1] ?? '')) return null;
      specificity += 100;
      rest = rest.slice(pseudo[0].length);
      continue;
    }
    return null;
  }
  return specificity;
}

function specificityOf(compound: string): number {
  const classes = [...compound.matchAll(/\.[a-z0-9_-]+|\[[^\]]+\]|:(?!:)[a-z-]+/giu)].length;
  return classes * 100 + (/^[a-z]/u.test(compound) ? 1 : 0);
}

interface Candidate {
  readonly selector: string;
  readonly specificity: number;
  readonly at: number;
  readonly value: string;
}

/** Every declaration of `property` that matches `el`, ordered so the last one wins. */
function candidates(css: string, el: Element, property: string): Candidate[] {
  const found: Candidate[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const declarations = new Map<string, string>();
    for (const declaration of (match[2] ?? '').split(';')) {
      const [name = '', ...value] = declaration.split(':');
      if (value.length > 0) declarations.set(name.trim(), value.join(':').replace(/\s+/gu, ' ').trim());
    }
    let value = declarations.get(property);
    const border = declarations.get('border');
    if (value === undefined && border !== undefined && property.startsWith('border-')) {
      const tokens = border.split(' ');
      value = property === 'border-width' ? tokens[0] : tokens.at(-1);
    }
    if (value === undefined) continue;
    for (const selector of splitList(match[1] ?? '')) {
      if (/[\s>+~]/u.test(selector.replace(/\([^)]*\)/gu, '')) || selector.includes('::')) continue;
      const specificity = matchCompound(selector, el);
      if (specificity !== null) found.push({ selector, specificity, at: match.index ?? 0, value });
    }
  }
  return found.sort((a, b) => a.specificity - b.specificity || a.at - b.at);
}

function resolve(css: string, el: Element, property: string): Candidate {
  const all = candidates(css, el, property);
  const winner = all.at(-1);
  assert.ok(winner, `no rule sets ${property} on <${el.tag} class="${el.classes.join(' ')}">`);
  return winner;
}

const anchor = (variant: string, ...states: string[]): Element => ({
  tag: 'a',
  classes: ['prl-btn', `prl-btn--${variant}`, 'prl-btn--md'],
  attrs: { href: '/learn' },
  states,
});
const button = (variant: string, attrs: Record<string, string>, ...states: string[]): Element => ({
  tag: 'button',
  classes: ['prl-btn', `prl-btn--${variant}`, 'prl-btn--md'],
  attrs,
  states,
});
const label = (el: Element): string =>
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
    const restOnly = read('components').replace(
      /a\.prl-btn:not\(\[aria-disabled="true"\]\),\s*a\.prl-btn:not\(\[aria-disabled="true"\]\):hover,\s*a\.prl-btn:not\(\[aria-disabled="true"\]\):active\s*\{/u,
      'a.prl-btn:not([aria-disabled="true"]) {',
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
  });
});
