/**
 * What a reader can see, and the ways a page names an age. Shared by the legal pages and the entry
 * notice so a render is judged the same way as those pages.
 */

import assert from 'node:assert/strict';
import { findAll, hasClass, type MarkupElement } from '../../../packages/ui/test/support/markup-tree.ts';

/** Whitespace collapsed, so a formatter reflow cannot change what a sentence matches. */
const flat = (source: string): string => source.replace(/\s+/gu, ' ');

export const VISUALLY_HIDDEN_CLASS = 'prl-visually-hidden';

const inlineStyle = (property: string, value: string): RegExp =>
  new RegExp(String.raw`(?:^|;)\s*${property}\s*:\s*${value}\s*(?:!important\s*)?(?:;|$)`, 'iu');

/** A closed `<details>` still shows its `<summary>`, so text there is on the page. */
function inSummaryOf(element: MarkupElement, details: MarkupElement): boolean {
  for (
    let node: MarkupElement | null = element;
    node !== null && node !== details;
    node = node.parentElement
  ) {
    if (node.tag === 'summary' && node.parentElement === details) return true;
  }
  return false;
}

function concealment(ancestor: MarkupElement, textElement: MarkupElement): string | null {
  const style = ancestor.attributes.get('style') ?? '';
  if (ancestor.hasAttribute('hidden')) return 'is hidden';
  if (ancestor.attributes.get('aria-hidden') === 'true') return 'is hidden from the a11y tree';
  if (inlineStyle('display', 'none').test(style)) return 'has display: none';
  if (inlineStyle('visibility', 'hidden').test(style)) return 'has visibility: hidden';
  if (hasClass(ancestor, VISUALLY_HIDDEN_CLASS)) return 'is visually hidden';
  if (ancestor.tag === 'noscript' || ancestor.tag === 'template') {
    return `is inside <${ancestor.tag}>, which is not shown`;
  }
  if (ancestor.tag === 'details' && !ancestor.hasAttribute('open') && !inSummaryOf(textElement, ancestor)) {
    return 'is inside a closed <details>';
  }
  return null;
}

function isConcealed(element: MarkupElement): boolean {
  for (
    let node: MarkupElement | null = element;
    node !== null && node.tag !== '#root';
    node = node.parentElement
  ) {
    // A closed `<details>` conceals its body, not itself, so the walk can still reach the summary.
    if (node === element && node.tag === 'details' && !node.hasAttribute('open')) continue;
    if (concealment(node, element) !== null) return true;
  }
  return false;
}

export function visibleDisclosure(root: MarkupElement, text: string, name: string): MarkupElement {
  const containsText = (element: MarkupElement): boolean => flat(element.inner).includes(text);
  const [element] = findAll(
    root,
    (candidate) =>
      candidate.tag !== '#root' && containsText(candidate) && !candidate.children.some(containsText),
  );
  assert.ok(element, `${name} is missing from the render`);
  for (let ancestor: MarkupElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    const reason = concealment(ancestor, element);
    assert.equal(reason, null, `${name} inside <${ancestor.tag}> ${reason ?? 'is visible'}`);
  }
  return element;
}

/** Prose a reader can see. A concealed subtree is not part of it, so a hidden age is not a naming. */
export function visibleProse(root: MarkupElement): string {
  const parts: string[] = [];
  const walk = (element: MarkupElement): void => {
    if (element.tag !== '#root' && isConcealed(element)) return;
    if (element.children.length === 0) {
      if (element.tag !== '#root' && element.inner.trim() !== '') parts.push(element.inner);
      return;
    }
    let cursor = 0;
    for (const child of element.children) {
      const open = element.inner.indexOf(`<${child.tag}`, cursor);
      if (open > cursor) parts.push(element.inner.slice(cursor, open));
      walk(child);
      const close = open === -1 ? -1 : element.inner.indexOf(`</${child.tag}>`, open);
      cursor = close === -1 ? element.inner.length : close + child.tag.length + 3;
    }
    if (cursor < element.inner.length) parts.push(element.inner.slice(cursor));
  };
  walk(root);
  return flat(parts.join(' '))
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

const ageWords =
  'twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|' +
  String.raw`twenty(?:[- ]one|(?![- ]one\b))`;
const ageNumber = String.raw`(?:\d{1,3}|${ageWords})`;
// A bare comparison is ambiguous outside a likely threshold range or when it counts a named unit.
const bareThreshold = `(?:1[2-9]|2[01]|${ageWords})`;
// Rounds, sessions and streets are counts a page states, the way hands and players already are.
const quantityUnits =
  '(?:seconds?|minutes?|hours?|days?|weeks?|months?|hands?|units?|players?|seats?|cards?|outs?|chips?|' +
  'big blinds?|bb|percent|times|rounds?|sessions?|streets?)';
// A following quantity is not an age. Widen the unit list above rather than dropping a phrasing.
const notAQuantity = String.raw`(?!\s*(?:${quantityUnits})\b)`;

/** One expression per way a page names an age. A pattern that matches no sample guards nothing. */
export const numericAgePatterns: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  {
    name: 'plus',
    pattern: new RegExp(String.raw`(?<![\d,.])\b${ageNumber}\+(?!\s*${quantityUnits}\b)`, 'iu'),
  },
  {
    name: 'comparison',
    pattern: new RegExp(
      String.raw`\b${ageNumber}\s+(?:or\s+(?:older|younger|over|under|more|above)` +
        String.raw`|and\s+(?:over|older|up|above|more))\b${notAQuantity}`,
      'iu',
    ),
  },
  {
    name: 'years',
    pattern: new RegExp(
      String.raw`\b${ageNumber}[\s-]years?(?:[\s-]old|\s+or\s+(?:older|younger)|\s+of\s+age)\b`,
      'iu',
    ),
  },
  {
    name: 'age-label',
    pattern: new RegExp(
      String.raw`\bage[ds]?(?:\s+of)?(?:\s+is)?(?:\s*:\s*|\s+)${ageNumber}\b${notAQuantity}`,
      'iu',
    ),
  },
  {
    name: 'cohort',
    pattern: new RegExp(String.raw`\b(?:under|over)(?:-|\s+)${ageNumber}s\b${notAQuantity}`, 'iu'),
  },
  {
    name: 'threshold',
    pattern: new RegExp(
      String.raw`\b(?:under|over|at least)\s+${bareThreshold}\b(?![.,]\d|%|[ -]${quantityUnits}\b)`,
      'iu',
    ),
  },
  {
    name: 'than',
    pattern: new RegExp(String.raw`\b(?:older|younger)\s+than\s+${ageNumber}\b${notAQuantity}`, 'iu'),
  },
  {
    name: 'must-be',
    pattern: new RegExp(String.raw`\bmust\s+be\s+${ageNumber}\b${notAQuantity}`, 'iu'),
  },
];

/** The first match of each age pattern. Empty means the prose names no age. */
export function namedAges(prose: string): readonly string[] {
  return numericAgePatterns.flatMap(({ pattern }) => prose.match(pattern)?.[0] ?? []);
}
