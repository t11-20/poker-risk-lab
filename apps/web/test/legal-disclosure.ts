/**
 * What a reader can see, and the ways a page names an age. Shared by the legal pages and the entry
 * notice so a render is judged the same way as those pages.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findAll, type MarkupElement } from '../../../packages/ui/test/support/markup-tree.ts';

/** Whitespace collapsed, so a formatter reflow cannot change what a sentence matches. */
const flat = (source: string): string => source.replace(/\s+/gu, ' ');

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** Compound selectors and media queries are out of scope: a class hides only in its own rule. */
const STYLE_DIRS = ['packages/ui/src/styles', 'apps/web/src/styles'] as const;
const ANNOUNCED = ['aria-label', 'title', 'alt'] as const;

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

/** `inset(50%)` ends on `)`, which is not a word, so a trailing boundary there would never match. */
const HIDES =
  /(?:^|[;{}])\s*(?:display\s*:\s*none\b|visibility\s*:\s*hidden\b|clip-path\s*:\s*inset\(\s*50%\s*\))/iu;

function skipString(source: string, at: number, end: number): number {
  const quote = source[at];
  for (let i = at + 1; i < end; i += 1) {
    if (source[i] === '\\') {
      i += 1;
      continue;
    }
    if (source[i] === quote) return i + 1;
  }
  return end;
}

function matchingBrace(source: string, open: number, end: number): number {
  let depth = 0;
  for (let i = open; i < end; i += 1) {
    const char = source[i];
    if (char === '"' || char === "'") {
      i = skipString(source, i, end) - 1;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  throw new Error('a stylesheet has an unbalanced block');
}

function singleClasses(selector: string): readonly string[] {
  return selector.split(',').flatMap((part) => {
    const match = /^\.([_a-zA-Z][\w-]*)$/u.exec(part.trim());
    return match?.[1] === undefined ? [] : [match[1]];
  });
}

function directDeclarations(source: string, start: number, end: number): string {
  let out = '';
  let depth = 0;
  for (let i = start; i < end; i += 1) {
    const char = source[i];
    if (char === '"' || char === "'") {
      const next = skipString(source, i, end);
      if (depth === 0) out += source.slice(i, next);
      i = next - 1;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;
    else if (depth === 0) out += char;
  }
  return out;
}

/** Classes whose own unconditional rule clips or removes the element. An empty sheet is a broken sweep. */
export function hidingClassesIn(css: string): readonly string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//gu, ' ');
  const found: string[] = [];
  const walk = (start: number, end: number, conditional: boolean): void => {
    let i = start;
    while (i < end) {
      while (i < end && /\s/u.test(source[i] ?? '')) i += 1;
      if (i >= end) return;
      if (source[i] === '@') {
        const name = /^@[\w-]+/u.exec(source.slice(i))?.[0] ?? '@';
        i += name.length;
        const header = skipPrelude(i, end);
        if (header.kind !== '{') {
          i = header.at + 1;
          continue;
        }
        const close = matchingBrace(source, header.at, end);
        const nests = conditional || name === '@media' || name === '@supports';
        if (!nests) walk(header.at + 1, close, false);
        i = close + 1;
        continue;
      }
      const selectorStart = i;
      const header = skipPrelude(i, end);
      if (header.kind !== '{') return;
      const selector = source.slice(selectorStart, header.at);
      const close = matchingBrace(source, header.at, end);
      if (!conditional && HIDES.test(directDeclarations(source, header.at + 1, close))) {
        found.push(...singleClasses(selector));
      }
      i = close + 1;
    }
  };
  const skipPrelude = (at: number, end: number): { kind: '{' | ';' | 'eof'; at: number } => {
    let paren = 0;
    for (let i = at; i < end; i += 1) {
      const char = source[i];
      if (char === '"' || char === "'") {
        i = skipString(source, i, end) - 1;
        continue;
      }
      if (char === '(') paren += 1;
      else if (char === ')') paren = Math.max(0, paren - 1);
      else if (paren === 0 && char === '{') return { kind: '{', at: i };
      else if (paren === 0 && char === ';') return { kind: ';', at: i };
    }
    return { kind: 'eof', at: end };
  };
  walk(0, source.length, false);
  return found;
}

let hidingClasses: ReadonlySet<string> | null = null;

/** Every hiding class in the two style directories. A directory with no stylesheets fails the sweep. */
export function hidingClassSet(): ReadonlySet<string> {
  if (hidingClasses !== null) return hidingClasses;
  const names = new Set<string>();
  for (const dir of STYLE_DIRS) {
    const absolute = join(REPO, dir);
    const files = readdirSync(absolute).filter((name) => name.endsWith('.css'));
    if (files.length === 0) throw new Error(`${dir} has no stylesheets to read`);
    for (const file of files) {
      for (const name of hidingClassesIn(readFileSync(join(absolute, file), 'utf8'))) names.add(name);
    }
  }
  if (names.size === 0) throw new Error('the stylesheets named no hiding class');
  hidingClasses = names;
  return names;
}

function classNames(element: MarkupElement): readonly string[] {
  return (element.attributes.get('class') ?? '').split(/\s+/u).filter((name) => name !== '');
}

function concealment(ancestor: MarkupElement, textElement: MarkupElement): string | null {
  const style = ancestor.attributes.get('style') ?? '';
  if (ancestor.hasAttribute('hidden')) return 'is hidden';
  if (ancestor.attributes.get('aria-hidden') === 'true') return 'is hidden from the a11y tree';
  if (inlineStyle('display', 'none').test(style)) return 'has display: none';
  if (inlineStyle('visibility', 'hidden').test(style)) return 'has visibility: hidden';
  const hiding = classNames(ancestor).find((name) => hidingClassSet().has(name));
  if (hiding !== undefined) return `is hidden by .${hiding}`;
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

/**
 * Prose a reader can see, plus `aria-label`, `title` and `alt`, which assistive technology reads.
 * A concealed subtree is not part of it, so a hidden age is not a naming.
 */
export function visibleProse(root: MarkupElement): string {
  const parts: string[] = [];
  const walk = (element: MarkupElement): void => {
    if (element.tag !== '#root' && isConcealed(element)) return;
    for (const name of ANNOUNCED) {
      const value = element.attributes.get(name);
      if (value !== undefined && value.trim() !== '') parts.push(value);
    }
    if (element.children.length === 0) {
      if (element.tag !== '#root' && element.inner.trim() !== '') parts.push(element.inner);
      return;
    }
    let cursor = 0;
    for (const child of element.children) {
      if (child.openAt < cursor) throw new Error(`markup offsets went backwards at <${child.tag}>`);
      if (child.openAt > cursor) parts.push(element.inner.slice(cursor, child.openAt));
      walk(child);
      cursor = child.endAt;
    }
    if (cursor < element.inner.length) parts.push(element.inner.slice(cursor));
  };
  walk(root);
  // A space at each element boundary, so a word in one element cannot stick to the next.
  return flat(parts.join(' ')).trim();
}

const ageWords =
  'twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|' +
  String.raw`twenty(?:[- ]one|(?![- ]one\b))`;
const ageNumber = String.raw`(?:\d{1,3}|${ageWords})`;
// A following quantity is not an age. Widen the unit list above rather than dropping a phrasing.
const quantityUnits =
  '(?:seconds?|minutes?|hours?|days?|weeks?|months?|hands?|units?|players?|seats?|cards?|outs?|chips?|' +
  'big blinds?|bb|percent|times|rounds?|sessions?|streets?)';
const notAQuantity = String.raw`(?!(?:\s*|-)(?:${quantityUnits})\b)`;
/** Stops `1,000 or more` matching on `000`, and `2.5 or more` matching on `5`. */
const boundedNumber = String.raw`(?<![\d,.])\b${ageNumber}(?!,?\d)\b`;

/** One expression per way a page names an age. A pattern that matches no sample guards nothing. */
export const numericAgePatterns: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  {
    name: 'plus',
    pattern: new RegExp(String.raw`(?<![\d,.])\b${ageNumber}\+${notAQuantity}`, 'iu'),
  },
  {
    name: 'comparison',
    pattern: new RegExp(
      String.raw`${boundedNumber}\s+(?:or\s+(?:older|younger|over|under|more|above)` +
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
      String.raw`\b(?:under|over|at least)\s+${boundedNumber}(?![.,]\d|%)${notAQuantity}`,
      'iu',
    ),
  },
  {
    name: 'than',
    pattern: new RegExp(String.raw`\b(?:older|younger)\s+than\s+${ageNumber}\b${notAQuantity}`, 'iu'),
  },
  {
    name: 'must-be',
    pattern: new RegExp(String.raw`\bmust\s+be\s+${boundedNumber}${notAQuantity}`, 'iu'),
  },
];

/** The first match of each age pattern. Empty means the prose names no age. */
export function namedAges(prose: string): readonly string[] {
  return numericAgePatterns.flatMap(({ pattern }) => prose.match(pattern)?.[0] ?? []);
}

/**
 * Any standalone 12 to 21. A new way of phrasing an age still contains the number, so the sweep fails
 * safe. `twenty-two` is 22 and is left to the phrase patterns.
 */
const THRESHOLD_WORDS = [
  'twenty[\\s-]first',
  'twelfth',
  'thirteenth',
  'fourteenth',
  'fifteenth',
  'sixteenth',
  'seventeenth',
  'eighteenth',
  'nineteenth',
  'twentieth',
  'twelves',
  'thirteens',
  'fourteens',
  'fifteens',
  'sixteens',
  'seventeens',
  'eighteens',
  'nineteens',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  String.raw`twenty(?![\s-](?:two|three|four|five|six|seven|eight|nine|` +
    String.raw`second|third|fourth|fifth|sixth|seventh|eighth|ninth)\b)(?:[\s-]one)?`,
].join('|');
const THRESHOLD_WORD = new RegExp(String.raw`\b(?:${THRESHOLD_WORDS})\b`, 'giu');
/** A period ends a sentence or a section heading. `12.5` is a decimal, so the digit after the period stays out. */
const THRESHOLD_DIGIT = /(?<![\d.,])(?:1[2-9]|2[01])(?![\d,]|\.\d)/gu;

export interface AgeSpan {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface AgeExemption {
  readonly surface: string;
  readonly phrase: string;
  readonly reason: string;
}

/**
 * Each phrase is long enough that it cannot also be an age. A date contributes its month and day;
 * the others are a section ordinal or a duration.
 */
export const AGE_EXEMPTIONS: readonly AgeExemption[] = [
  {
    surface: 'terms',
    phrase: '2026-12-19',
    reason: 'The draft date of the terms, a calendar day.',
  },
  {
    surface: 'privacy',
    phrase: '2026-12-19',
    reason: 'The draft date of the privacy page, a calendar day.',
  },
  {
    surface: 'terms',
    phrase: '12. Changes',
    reason: 'The ordinal of the numbered section heading.',
  },
  {
    surface: 'terms',
    phrase: 'Guest 3F9A21',
    reason: 'An example of a generated display name.',
  },
  {
    surface: 'privacy',
    phrase: 'fourteen days from your last visit',
    reason: 'How long the session cookie lasts.',
  },
  {
    surface: 'privacy',
    phrase: 'moves that fourteen days',
    reason: 'The same cookie window, sliding forward.',
  },
  {
    surface: 'privacy',
    phrase: 'lasts fourteen days',
    reason: 'How long a session lasts.',
  },
  {
    surface: 'responsible-use',
    phrase: 'fifteen minutes to an hour and a half',
    reason: 'The sitting-reminder interval.',
  },
];

export function thresholdNumbers(prose: string): AgeSpan[] {
  const spans: AgeSpan[] = [];
  for (const pattern of [THRESHOLD_DIGIT, THRESHOLD_WORD]) {
    for (const match of prose.matchAll(pattern)) {
      const text = match[0];
      const start = match.index ?? 0;
      spans.push({ start, end: start + text.length, text });
    }
  }
  spans.sort((left, right) => left.start - right.start || left.end - right.end);
  return spans;
}

function phraseSpans(prose: string): AgeSpan[] {
  const spans: AgeSpan[] = [];
  for (const { name, pattern } of numericAgePatterns) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    for (const match of prose.matchAll(new RegExp(pattern.source, flags))) {
      const text = match[0];
      if (text === '') continue;
      const start = match.index ?? 0;
      spans.push({ start, end: start + text.length, text: `${name}:${text}` });
    }
  }
  return spans;
}

function occurrences(text: string, phrase: string): Array<{ start: number; end: number }> {
  const found: Array<{ start: number; end: number }> = [];
  let from = 0;
  while (from <= text.length) {
    const at = text.indexOf(phrase, from);
    if (at === -1) break;
    found.push({ start: at, end: at + phrase.length });
    from = at + Math.max(1, phrase.length);
  }
  return found;
}

function covered(span: AgeSpan, ranges: readonly { start: number; end: number }[]): boolean {
  return ranges.some((range) => span.start >= range.start && span.end <= range.end);
}

export interface AgeJudgement {
  readonly examined: number;
  readonly violations: readonly string[];
  readonly unused: readonly string[];
}

/** Numbers from 12 to 21, plus phrase matches outside that range. Exemptions that cover nothing are unused. */
export function judgeAges(
  prose: string,
  surface: string,
  exemptions: readonly AgeExemption[] = AGE_EXEMPTIONS,
): AgeJudgement {
  const numbers = thresholdNumbers(prose);
  const own = exemptions.filter((exemption) => exemption.surface === surface);
  const ranges = own.flatMap((exemption) => occurrences(prose, exemption.phrase));
  const unused = own
    .filter((exemption) => {
      const places = occurrences(prose, exemption.phrase);
      return !numbers.some((span) => covered(span, places));
    })
    .map((exemption) => exemption.phrase);
  const violations = [
    ...numbers.filter((span) => !covered(span, ranges)).map((span) => span.text),
    ...phraseSpans(prose)
      .filter((span) => !covered(span, ranges))
      .map((span) => span.text),
  ];
  return { examined: numbers.length, violations, unused };
}

export const REQUIRED_HIDING_CLASSES = ['prl-visually-hidden', 'prl-live-region', 'prl-skip-link'] as const;
