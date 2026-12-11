/**
 * One element's winning declaration, resolved by specificity and source order over a comment-stripped
 * sheet. Compound selectors only: a selector with a combinator or a pseudo-element never matches, and
 * syntax it cannot read does not match either, so a test should assert the rule it expects was compared.
 */

import assert from 'node:assert/strict';

export interface CascadeElement {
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
function matchCompound(selector: string, el: CascadeElement): number | null {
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

export interface Candidate {
  readonly selector: string;
  readonly specificity: number;
  readonly at: number;
  readonly value: string;
}

/** Every declaration of `property` that matches `el`, ordered so the last one wins. */
export function candidates(css: string, el: CascadeElement, property: string): Candidate[] {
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

export function resolve(css: string, el: CascadeElement, property: string): Candidate {
  const all = candidates(css, el, property);
  const winner = all.at(-1);
  assert.ok(winner, `no rule sets ${property} on <${el.tag} class="${el.classes.join(' ')}">`);
  return winner;
}
