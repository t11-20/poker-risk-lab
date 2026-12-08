/**
 * Learn and shell layout, held as the rendered markup and the rules that style it. `test:layout`
 * measures glyphs, not whether a row reads as one group, and it does not see the 404 or a signed-in
 * learner's prerequisite note.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const { MultipleChoice } = await importPage<{ MultipleChoice(props: Record<string, unknown>): ReactElement }>(
  '../src/components/QuizRunner.tsx',
);
const { AgeGate } = await importPage<{ AgeGate(props: Record<string, unknown>): ReactElement }>(
  '../src/components/AgeGate.tsx',
);
const { NotFoundBody } = await importPage<{ NotFoundBody(): ReactElement }>('../src/app/not-found.tsx');
const { readAgeGateConfig } = await import('../src/lib/age-gate.ts');
const swc = createRequire(import.meta.url)('next/dist/build/swc') as {
  loadBindings(): Promise<void>;
  parse(source: string, options: object): Promise<unknown>;
};
await swc.loadBindings();

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const strip = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, '');
const style = (file: string): string => strip(read('styles', file));
const TOKENS = strip(
  readFileSync(join(SRC, '..', '..', '..', 'packages', 'ui', 'src', 'styles', 'tokens.css'), 'utf8'),
);

/** The body of the first rule whose selector list is exactly `selector`, at any nesting depth. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = new RegExp(`(?:^|\\n)\\s*${escaped} \\{([^}]*)\\}`, 'u').exec(css);
  assert.ok(match !== null, `no rule for ${selector}`);
  return match[1] ?? '';
}

interface Block {
  readonly prelude: string;
  readonly body: string;
}

/** Every at-rule block at the top level of `css`, braces balanced. */
function atBlocks(css: string): Block[] {
  const found: Block[] = [];
  for (let at = css.indexOf('@'); at >= 0; ) {
    const open = css.indexOf('{', at);
    let depth = 0;
    let close = open;
    for (; close < css.length; close += 1) {
      if (css[close] === '{') depth += 1;
      else if (css[close] === '}' && --depth === 0) break;
    }
    found.push({ prelude: css.slice(at, open).trim(), body: css.slice(open + 1, close) });
    at = css.indexOf('@', close);
  }
  return found;
}

/** The body of each top-level block whose prelude is exactly `prelude`. */
function blocks(css: string, prelude: string): string[] {
  const bodies = atBlocks(css)
    .filter((block) => block.prelude === prelude)
    .map((block) => block.body);
  assert.ok(bodies.length > 0, `no "${prelude}" block`);
  return bodies;
}

/** `css` with every at-rule block removed, so a rule found here applies at every width. */
const topLevel = (css: string): string =>
  atBlocks(css).reduce((rest, block) => rest.replace(`${block.prelude} {${block.body}}`, ''), css);

/** A token's value in px, from `tokens.css`. */
function tokenPx(name: string): number {
  const value = new RegExp(`${name}: ([\\d.]+)rem;`, 'u').exec(TOKENS)?.[1];
  assert.ok(value !== undefined, `no rem value for ${name}`);
  return Number(value) * 16;
}

/** A length written as `var(--t)` or `N * var(--t)`, in px. */
function lengthPx(expression: string): number {
  const match = /^(?:([\d.]+) \* )?var\((--[\w-]+)\)$/u.exec(expression.trim());
  assert.ok(match !== null, `cannot evaluate "${expression}"`);
  return Number(match[1] ?? 1) * tokenPx(match[2] ?? '');
}

interface AstNode {
  readonly type: string;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is AstNode =>
  typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';

/** A source file's syntax tree, from the SWC parser Next compiles it with. */
async function parseTsx(...parts: readonly string[]): Promise<AstNode> {
  const tree = await swc.parse(read(...parts), { filename: parts.at(-1), isModule: true });
  assert.ok(isNode(tree), `cannot parse ${parts.join('/')}`);
  return tree;
}

/** Every node under `root`. A member's property name is a name, not a reference, so it is skipped. */
function nodes(root: unknown): AstNode[] {
  const found: AstNode[] = [];
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    if (isNode(value)) found.push(value);
    for (const [key, child] of Object.entries(value)) {
      if (key === 'property' && isNode(child) && child.type === 'Identifier') continue;
      visit(child);
    }
  };
  visit(root);
  return found;
}

function attribute(element: AstNode, name: string): unknown {
  const attributes = (element.opening as AstNode).attributes as readonly AstNode[];
  return attributes.find((entry) => entry.type === 'JSXAttribute' && (entry.name as AstNode).value === name)
    ?.value;
}

function classOf(element: AstNode): string | undefined {
  const value = attribute(element, 'className');
  return isNode(value) && value.type === 'StringLiteral' ? String(value.value) : undefined;
}

function elementsWithClass(root: unknown, className: string): AstNode[] {
  return nodes(root).filter((node) => node.type === 'JSXElement' && classOf(node) === className);
}

/** The classes of an element's child elements, looking through `{test ? <x /> : null}` but not into x. */
function childClasses(element: AstNode): (string | undefined)[] {
  const found: (string | undefined)[] = [];
  const take = (value: unknown): void => {
    if (!isNode(value)) return;
    if (value.type === 'JSXElement') found.push(classOf(value));
    else if (value.type === 'JSXExpressionContainer' || value.type === 'ParenthesisExpression') {
      take(value.expression);
    } else if (value.type === 'ConditionalExpression') {
      take(value.consequent);
      take(value.alternate);
    } else if (value.type === 'BinaryExpression' && value.operator === '&&') take(value.right);
  };
  for (const child of element.children as readonly unknown[]) take(child);
  return found;
}

/** The em range a `@media` prelude allows, for the `width` forms this file writes. */
function emRange(prelude: string): readonly [number, number] {
  let low = 0;
  let high = Number.POSITIVE_INFINITY;
  for (const [, lower] of prelude.matchAll(/\(([\d.]+)em <= width/gu)) low = Number(lower);
  for (const [, upper] of prelude.matchAll(/width < ([\d.]+)em\)/gu)) high = Number(upper);
  for (const [, lower] of prelude.matchAll(/min-width: ([\d.]+)em/gu)) low = Number(lower);
  for (const [, upper] of prelude.matchAll(/max-width: ([\d.]+)em/gu)) high = Number(upper);
  return [low, high];
}

describe('prerequisite rows', () => {
  const learnCss = style('learn.css');
  const pages = [read('app', 'learn', 'page.tsx'), read('app', 'learn', '[lessonId]', 'page.tsx')];

  it('hangs the label in its own column, so a wrapped link starts under the first link', () => {
    const row = rule(learnCss, '.prl-learn-entry__prereq,\n.prl-learn-lesson__prereq');
    assert.match(row, /display: grid;/u);
    assert.match(row, /grid-template-columns: max-content minmax\(0, 1fr\);/u);
    assert.match(
      rule(learnCss, '.prl-learn-entry__prereq > .prl-label,\n.prl-learn-lesson__prereq > .prl-label'),
      /min-block-size: var\(--prl-target-min\);/u,
    );
    assert.match(rule(learnCss, '.prl-learn-prereq__links'), /flex-wrap: wrap;/u);
  });

  it('puts the links in one wrapper with nothing between them, so only its gap separates two titles', () => {
    for (const page of pages) {
      const links = /<span className="prl-learn-prereq__links">([\s\S]*?)<\/span>/u.exec(page)?.[1] ?? '';
      assert.match(links, /\.map\(\(prerequisite\) => \(\s*<Link/u);
      assert.doesNotMatch(links, /','|", "|\{' '\}/u);
    }
    const gap = /gap: var\(--prl-space-\d+\) (var\(--prl-space-\d+\));/u.exec(
      rule(learnCss, '.prl-learn-prereq__links'),
    )?.[1];
    assert.ok(gap !== undefined && lengthPx(gap) >= 8, 'adjacent prerequisite titles touch');
  });

  it('spans the "not marked read" note across both columns of the row it sits in', async () => {
    // In the max-content label column, the note's own width would set the column and squeeze the links.
    // Its grid-column only applies to a child of the grid, so the note must not sit in the links wrapper.
    const rows = elementsWithClass(await parseTsx('app', 'learn', 'page.tsx'), 'prl-learn-entry__prereq');
    assert.equal(rows.length, 1, 'a sweep of nothing is not a pass');
    assert.deepEqual(childClasses(at(rows, 0)), [
      'prl-label',
      'prl-learn-prereq__links',
      'prl-learn-entry__prereq-note',
    ]);
    assert.match(rule(topLevel(learnCss), '.prl-learn-entry__prereq-note'), /grid-column: 1 \/ -1;/u);
  });

  it('stacks the links under the label where the label left a title 83px (360px, 200% text)', () => {
    const phone = blocks(learnCss, '@media (width < 20em)').join('\n');
    assert.match(
      rule(phone, '.prl-learn-entry__prereq,\n  .prl-learn-lesson__prereq'),
      /grid-template-columns: minmax\(0, 1fr\);/u,
    );
  });

  it('closes the row gap in "Terms this lesson uses", whose links are already 44px tall', () => {
    assert.match(rule(learnCss, '.prl-learn-terms__list'), /row-gap: 0;/u);
  });
});

describe('a calculator on a phone', () => {
  const learnCss = style('learn.css');
  const calcBlocks = atBlocks(learnCss).filter(
    (block) => block.prelude.startsWith('@media') && /\.prl-learn-calc\b/u.test(block.body),
  );

  it('drops the calculator and its inputs box to 12px insets from 320px to 600px, and not below', () => {
    // Below 20em components.css sets tighter insets, which a 12px inset here would double at 200% text.
    const insets = calcBlocks.filter((block) =>
      /\.prl-learn-calc,\n\s*\.prl-learn-calc \.prl-learn-calc__inputs \{[^}]*padding-inline: var\(--prl-space-5\);/u.test(
        block.body,
      ),
    );
    assert.equal(insets.length, 1, 'one media block sets the phone insets');
    assert.deepEqual(emRange(insets[0]?.prelude ?? ''), [20, 37.5]);
  });

  it('keeps only the dashed top and bottom rules of the assumptions box, square at their ends', () => {
    const phone = blocks(learnCss, '@media (20em <= width < 37.5em)').join('\n');
    const box = rule(phone, '.prl-learn-calc .prl-assumptions');
    assert.match(box, /padding-inline: 0;/u);
    assert.match(box, /border-inline: 0;/u);
    assert.doesNotMatch(box, /border-block/u);
    // With no side borders a radius would curl each dashed rule's ends.
    assert.match(box, /border-radius: 0;/u);
  });
});

/** An option `<div>` as rendered: its `data-*` attributes and whether its radio is checked. */
interface OptionState {
  readonly attrs: ReadonlyMap<string, string>;
  readonly checked: boolean;
}

function at<T>(list: readonly T[], index: number): T {
  const item = list[index];
  assert.ok(item !== undefined, `no option ${index}`);
  return item;
}

function renderedOptions(html: string): OptionState[] {
  const parts = html.split('<div class="prl-learn-quiz__option"').slice(1);
  assert.ok(parts.length >= 3, 'a sweep of nothing is not a pass');
  return parts.map((part) => {
    const open = part.slice(0, part.indexOf('>'));
    const attrs = new Map(
      [...open.matchAll(/ (data-[\w-]+)="([^"]*)"/gu)].map(([, k = '', v = '']) => [k, v]),
    );
    const radio = /<input class="prl-choice__control"[^>]*>/u.exec(part)?.[0] ?? '';
    return { attrs, checked: / checked=""/u.test(radio) };
  });
}

/** Splits a compound selector into its simple parts, keeping each `:not(...)`/`:has(...)` whole. */
function simpleParts(compound: string): string[] {
  const parts: string[] = [];
  for (let i = 0; i < compound.length; ) {
    let j = i + 1;
    if (compound[i] === '[') j = compound.indexOf(']', i) + 1;
    else {
      while (j < compound.length && !'.[:('.includes(compound[j] ?? '')) j += 1;
      if (compound[j] === '(') {
        let depth = 0;
        for (; j < compound.length; j += 1) {
          if (compound[j] === '(') depth += 1;
          else if (compound[j] === ')' && --depth === 0) break;
        }
        j += 1;
      }
    }
    parts.push(compound.slice(i, j));
    i = j;
  }
  return parts;
}

/** Matches the compound selectors the quiz option rules use; any other pseudo-class (`:hover`) is off. */
function matches(compound: string, option: OptionState): boolean {
  return simpleParts(compound).every((part) => {
    if (part === '.prl-learn-quiz__option') return true;
    const attribute = /^\[([\w-]+)(?:="([^"]*)")?\]$/u.exec(part);
    if (attribute !== null) {
      const value = option.attrs.get(attribute[1] ?? '');
      return attribute[2] === undefined ? value !== undefined : value === attribute[2];
    }
    if (part === ':has(.prl-choice__control:checked)') return option.checked;
    const negated = /^:not\((.*)\)$/u.exec(part);
    if (negated !== null) return !matches(`.prl-learn-quiz__option${negated[1]}`, option);
    return false;
  });
}

const specificity = (compound: string): number =>
  simpleParts(compound).reduce((sum, part) => {
    const inner = /^:(?:not|has)\((.*)\)$/u.exec(part)?.[1];
    return sum + (inner === undefined ? 1 : simpleParts(inner).length);
  }, 0);

interface OptionRule {
  readonly prelude: string;
  readonly selector: string;
  readonly body: string;
}

/** Every rule whose selector is a compound on the option itself, with the block it sits in. */
function optionRules(css: string): OptionRule[] {
  const scopes = [{ prelude: '', body: topLevel(css) }, ...atBlocks(css)];
  return scopes.flatMap(({ prelude, body }) =>
    [...body.matchAll(/(?:^|\n)\s*([^{}@]+?) \{([^}]*)\}/gu)].flatMap(
      ([, selectors = '', declarations = '']) =>
        selectors
          .split(',')
          .map((selector) => selector.trim())
          .filter((selector) => /^\.prl-learn-quiz__option(?![\w-])\S*$/u.test(selector))
          .map((selector) => ({ prelude, selector, body: declarations })),
    ),
  );
}

/** The cascaded value of each property: specificity first, then source order within the sheet. */
function cascade(rules: readonly OptionRule[], option: OptionState): Record<string, string> {
  const winners = rules
    .map((entry, order) => ({ ...entry, order }))
    .filter((entry) => matches(entry.selector, option))
    .sort((a, b) => specificity(a.selector) - specificity(b.selector) || a.order - b.order);
  const values: Record<string, string> = {};
  for (const { body } of winners) {
    for (const [, property = '', value = ''] of body.matchAll(/([\w-]+): ([^;]+);/gu)) {
      if (property === 'border') {
        const [width = '', , color = ''] = value.split(' ');
        values['border-width'] = width;
        values['border-color'] = color;
      } else values[property] = value;
    }
  }
  return values;
}

describe('a checked quiz answer', () => {
  const learnCss = style('learn.css');
  const rules = optionRules(learnCss);
  const screen = rules.filter((entry) => entry.prelude === '');
  const forced = rules.filter((entry) => ['', '@media (forced-colors: active)'].includes(entry.prelude));
  const question = {
    id: 'pot-odds-q1',
    kind: 'multipleChoice',
    prompt: 'What price are you getting?',
    options: ['2 to 1', '3 to 1', '4 to 1', '5 to 1'],
    correctIndex: 1,
    explanation: 'Because.',
    optionNotes: ['a', 'b', 'c', 'd'],
  };
  const render = (answer: object | undefined): string =>
    markup(
      createElement(MultipleChoice, {
        question,
        answer,
        server: { state: 'idle' },
        onAnswer: () => undefined,
      }),
    );
  /** Option 0 was checked and is not the lesson's answer, which is option 1. */
  const answered = renderedOptions(render({ kind: 'choice', index: 0 }));
  /** The radio has since moved to option 2, which nobody has checked yet. */
  const pending = answered.map((option, index) => ({ ...option, checked: index === 2 }));
  /** Option 1, the lesson's answer, was checked, so it carries both the pick and the answer marks. */
  const right = renderedOptions(render({ kind: 'choice', index: 1 }));
  const rightPending = right.map((option, index) => ({ ...option, checked: index === 2 }));

  it('styles the option itself only at every width and in forced colours, as applied here', () => {
    assert.ok(screen.length >= 4, 'a sweep of nothing is not a pass');
    const elsewhere = rules.filter((entry) => !forced.includes(entry));
    assert.deepEqual(
      elsewhere.map((entry) => `${entry.prelude} ${entry.selector}`),
      [],
      'a rule this test does not apply',
    );
  });

  it('marks the submitted pick and the lesson’s answer on the option, and names each in text', () => {
    assert.deepEqual(
      answered.map((option) => Object.fromEntries(option.attrs)),
      [{ 'data-picked': 'true' }, { 'data-lesson-answer': 'true' }, {}, {}],
    );
    const html = render({ kind: 'choice', index: 0 });
    const feedback = html.split('<div class="prl-learn-quiz__option"').slice(1);
    assert.match(feedback[0] ?? '', /<span class="prl-chip"[^>]*>.*?what you picked<\/span>/u);
    assert.match(feedback[1] ?? '', /data-tone="accent"[^>]*>.*?the answer this lesson gives<\/span>/u);
    for (const option of renderedOptions(render(undefined))) assert.equal(option.attrs.size, 0);
    assert.deepEqual(
      right.map((option) => Object.fromEntries(option.attrs)),
      [{}, { 'data-picked': 'true', 'data-lesson-answer': 'true' }, {}, {}],
    );
  });

  // A server render seeds the radio from the checked answer, so it cannot produce a pending pick. This
  // part is a check on the source: what data-picked reads, through any local it is named by.
  it('keys the pick on the checked answer, not the radio the arrow keys move (a source check)', async () => {
    const runner = await parseTsx('components', 'QuizRunner.tsx');
    const component = nodes(runner).find(
      (node) =>
        node.type === 'FunctionDeclaration' && (node.identifier as AstNode).value === 'MultipleChoice',
    );
    assert.ok(component !== undefined, 'no MultipleChoice');
    const locals = new Map(
      nodes(component)
        .filter((node) => node.type === 'VariableDeclarator' && (node.id as AstNode).type === 'Identifier')
        .map((node) => [String((node.id as AstNode).value), node.init]),
    );
    const options = elementsWithClass(component, 'prl-learn-quiz__option');
    assert.equal(options.length, 1, 'a sweep of nothing is not a pass');
    const picked = attribute(at(options, 0), 'data-picked');
    assert.ok(picked !== undefined, 'no data-picked');
    const reads = new Set<string>();
    const follow = (expression: unknown): void => {
      for (const node of nodes(expression)) {
        const name = node.type === 'Identifier' ? String(node.value) : '';
        if (name === '' || reads.has(name)) continue;
        reads.add(name);
        follow(locals.get(name));
      }
    };
    follow(picked);
    assert.ok(reads.has('answer') && reads.has('index'), `data-picked reads ${[...reads].join(', ')}`);
    assert.ok(!reads.has('selected'), 'data-picked follows the radio, not the checked answer');
  });

  it('draws the accent edge on the lesson’s answer and not on a wrong pick', () => {
    const [picked, answer, other] = answered.map((option) => cascade(screen, option));
    assert.equal(picked?.['border-color'], 'var(--prl-line-strong)');
    assert.equal(answer?.['border-color'], 'var(--prl-accent-edge)');
    assert.equal(answer?.outline, '1px solid var(--prl-accent-edge)');
    assert.equal(answer?.['outline-offset'], 'calc(-1 * var(--prl-space-1))');
    assert.equal(other?.['border-color'], 'var(--prl-line-subtle)');
  });

  it('keeps the accent edge on a correct pick, checked or with the radio moved on', () => {
    for (const state of [right, rightPending]) {
      const answer = cascade(screen, at(state, 1));
      assert.equal(answer['border-color'], 'var(--prl-accent-edge)');
      assert.equal(answer.outline, '1px solid var(--prl-accent-edge)');
    }
    assert.equal(cascade(screen, at(rightPending, 2))['border-color'], 'var(--prl-accent-edge)');
  });

  it('keeps the checked style on a new pick until it is checked', () => {
    const [picked, , next] = pending.map((option) => cascade(screen, option));
    assert.equal(next?.['border-color'], 'var(--prl-accent-edge)');
    assert.equal(picked?.['border-color'], 'var(--prl-line-strong)');
  });

  it('in forced colours, draws the lesson’s answer with a wider Highlight border and no outline', () => {
    const answer = cascade(forced, at(answered, 1));
    assert.equal(answer['border-color'], 'Highlight');
    assert.equal(answer['border-width'], 'var(--prl-focus-width)');
    assert.equal(answer.outline, 'none');
  });

  it('in forced colours, draws a correct pick as the lesson’s answer, checked or not', () => {
    for (const state of [right, rightPending]) {
      const answer = cascade(forced, at(state, 1));
      assert.equal(answer['border-color'], 'Highlight');
      assert.equal(answer['border-width'], 'var(--prl-focus-width)');
      assert.equal(answer.outline, 'none');
    }
  });

  it('in forced colours, draws a wrong pick plain and keeps Highlight for a pending pick', () => {
    for (const state of [answered, pending]) {
      const picked = cascade(forced, at(state, 0));
      assert.equal(picked['border-color'], 'CanvasText');
      assert.equal(picked['border-width'], '1px');
    }
    const next = cascade(forced, at(pending, 2));
    assert.equal(next['border-color'], 'Highlight');
    assert.equal(next['border-width'], 'var(--prl-focus-width)');
  });
});

describe('home: the "Three ways in" titles', () => {
  it('sets each card title a step below the section heading, not at its size and heavier', () => {
    const homeCss = style('home.css');
    const title = rule(homeCss, '.prl-home__way-title');
    const section = rule(homeCss, '.prl-home__section-title');
    assert.match(title, /font-size: var\(--prl-type-heading\);/u);
    assert.match(title, /font-weight: var\(--prl-weight-bold\);/u);
    assert.match(section, /font-size: var\(--prl-type-display-3\);/u);
  });
});

describe('the units note', () => {
  const navCss = style('nav.css');
  const NOTE = '.prl-shell__units .prl-units__note';

  it('hangs below the bar’s bottom edge from the pill, at and above 860px', () => {
    assert.match(
      rule(navCss, NOTE),
      /inset-block-start: calc\(100% \+ var\(--prl-pillbar-pad-block\) \+ var\(--prl-space-4\)\);/u,
    );
  });

  it('hangs below the header itself under 860px, however many rows the bar has', () => {
    const narrow = blocks(navCss, '@media (width < 53.75em)').join('\n');
    assert.match(rule(narrow, NOTE), /inset-block-start: calc\(100% \+ var\(--prl-space-4\)\);/u);
  });
});

describe('the mobile menu’s current destination', () => {
  const globals = strip(read('app', 'globals.css'));

  it('insets every row by the accent bar plus its padding, so the current label does not jog right', () => {
    assert.match(
      rule(globals, '.prl-sheet__link'),
      /padding-inline-start: calc\(var\(--prl-space-1\) \+ var\(--prl-space-5\)\);/u,
    );
    const current = rule(globals, '.prl-sheet__link[aria-current="page"]');
    assert.match(current, /border-inline-start: var\(--prl-space-1\) solid var\(--prl-accent-edge\);/u);
    assert.match(current, /padding-inline-start: var\(--prl-space-5\);/u);
  });
});

describe('the 404', () => {
  const page = read('app', 'not-found.tsx');
  const navCss = style('nav.css');

  it('offers one main action above its list', () => {
    const action = page.indexOf('className="prl-btn prl-btn--primary prl-btn--md" href="/"');
    assert.ok(action > 0, 'no primary link to the home page');
    assert.ok(action < page.indexOf('<nav aria-label="All sections">'), 'the action is below the list');
  });

  it('uses its own list, not the footer’s, with each name larger than its description', () => {
    assert.doesNotMatch(page, /prl-footer__/u);
    const link = rule(navCss, '.prl-notfound__link');
    assert.match(link, /font-size: var\(--prl-type-heading\);/u);
    assert.match(link, /min-height: var\(--prl-target-min\);/u);
    assert.match(rule(navCss, '.prl-notfound__summary'), /font-size: var\(--prl-type-body-sm\);/u);
  });

  it('sets its sections in full rows at every container width, 3 + 3 at the widest', () => {
    const items = markup(NotFoundBody()).match(/<li class="prl-notfound__item"/gu)?.length ?? 0;
    const list = rule(topLevel(navCss), '.prl-notfound__list');
    const track = /grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, ([^)]*\))\), 1fr\)\);/u.exec(
      list,
    );
    assert.ok(track !== null, 'the list does not set auto-fit tracks with a minimum');
    const minimum = lengthPx(track[1] ?? '');
    const columnGap = lengthPx(/gap: \S+ (var\([^)]*\));/u.exec(list)?.[1] ?? '');
    const widest =
      Number(/--prl-container: min\(100% - 2 \* var\(--prl-gutter\), ([\d.]+)rem\);/u.exec(TOKENS)?.[1]) * 16;
    const columnsAt = (width: number): number =>
      Math.max(1, Math.floor((width + columnGap) / (Math.min(width, minimum) + columnGap)));
    assert.equal(items, 6);
    assert.equal(columnsAt(widest), 3);
    for (let width = 288; width <= widest; width += 8) {
      assert.equal(
        items % columnsAt(width),
        0,
        `${items} sections in ${columnsAt(width)} columns at ${width}px`,
      );
    }
  });
});

describe('the glossary with nothing matching', () => {
  const browser = read('components', 'GlossaryBrowser.tsx');
  const learnCss = style('learn.css');

  it('offers a way out in the empty state itself', () => {
    const empty = /<div className="prl-empty">[\s\S]*?<\/div>/u.exec(browser)?.[0] ?? '';
    assert.match(empty, /<Button variant="secondary" onClick=\{clearFilters\}>\s*Clear search and topic/u);
  });

  it('clears both filters and puts focus on the search, since the button unmounts itself', () => {
    const handler = /const clearFilters = \(\): void => \{[\s\S]*?\n {2}\};/u.exec(browser)?.[0] ?? '';
    assert.match(handler, /setQuery\(''\);/u);
    assert.match(handler, /setTopic\(''\);/u);
    assert.match(handler, /search\.current\?\.focus\(\)/u);
    assert.match(browser, /id="glossary-search"\s*ref=\{search\}/u);
  });

  it('lets no paragraph margin unbalance the box, and leaves its cap to `.prl-empty`', () => {
    assert.match(rule(learnCss, '.prl-learn-glossary .prl-empty > p'), /margin: 0;/u);
    assert.doesNotMatch(learnCss, /\.prl-empty \{[^}]*max-(?:inline-size|width)/u);
  });
});

describe('the legal pages’ layout', () => {
  const legalCss = style('legal.css');

  it('lets the document body fill the page head’s column, and keeps its lists at the measure', () => {
    assert.doesNotMatch(rule(legalCss, '.prl-legal'), /max-width/u);
    assert.match(
      rule(legalCss, '.prl-legal :is(ul, ol, dl):not(.prl-legal__meta)'),
      /max-width: var\(--prl-measure\);/u,
    );
  });

  it('sets each metadata label on its value on a phone, with the space between pairs', () => {
    const phone = blocks(legalCss, '@media (width < 37.5em)').join('\n');
    assert.match(rule(phone, '.prl-legal__meta'), /row-gap: 0;/u);
    assert.match(rule(phone, '.prl-legal__meta dd'), /margin-block-end: var\(--prl-space-5\);/u);
    assert.match(rule(phone, '.prl-legal__meta dd:last-of-type'), /margin-block-end: 0;/u);
  });
});

describe('the age check’s one way forward', () => {
  const legalCss = style('legal.css');
  const gateOn = readAgeGateConfig({ PRL_AGE_GATE: 'on', PRL_AGE_GATE_MINIMUM_AGE: '18' });
  const screens = {
    off: markup(createElement(AgeGate, { config: readAgeGateConfig({}), returnPath: '/', declined: false })),
    question: markup(createElement(AgeGate, { config: gateOn, returnPath: '/', declined: false })),
    declined: markup(
      createElement(AgeGate, {
        config: gateOn,
        returnPath: '/',
        declined: true,
      }),
    ),
  };

  it("leads a button row with its text link, so the row's pull applies (declined)", () => {
    const rows = [...screens.declined.matchAll(/<p class="([^"]*)">(<a [^>]*class="prl-gate__link")/gu)];
    assert.ok(rows.length > 0, 'no paragraph leads with a gate link');
    for (const [, className] of rows) assert.equal(className, 'prl-btn-row');
  });

  it('leads with "Carry on" as the primary button when the gate is off (REGRESSION)', () => {
    const row = /<p class="prl-btn-row">(<a [^>]*>[^<]*<\/a>)/u.exec(screens.off)?.[1] ?? '';
    assert.match(row, /class="prl-btn prl-btn--primary prl-btn--md"/u);
    assert.match(row, />Carry on</u);
  });

  it('gives both answers on the gate-on question the same emphasis and target size', () => {
    const form = /<form[^>]*class="prl-gate__form"[^>]*>(.*?)<\/form>/u.exec(screens.question)?.[1] ?? '';
    assert.match(form, /<button[^>]*class="prl-btn prl-btn--secondary prl-btn--md"[^>]*>I am 18 or older/u);
    assert.match(form, /<a[^>]*class="prl-gate__link"[^>]*>I am under 18<\/a>/u);
    assert.doesNotMatch(form, /\bprl-btn--primary\b/u);
    const link = rule(legalCss, '.prl-gate__link');
    assert.match(link, /min-height: var\(--prl-target-min\);/u);
    assert.match(link, /font-weight: var\(--prl-weight-medium\);/u);
  });

  it('pulls the row out by the link’s own padding, so its text meets the prose', () => {
    const row = rule(topLevel(legalCss), '.prl-btn-row:has(> .prl-gate__link:first-child)');
    assert.match(row, /margin-inline-start: calc\(-1 \* var\(--prl-space-5\)\);/u);
    assert.match(rule(legalCss, '.prl-gate__link'), /padding-inline: var\(--prl-space-5\);/u);
  });
});

describe('cards in a lesson calculator', () => {
  const calc = read('components', 'LiveCalculation.tsx');
  const learnCss = style('learn.css');

  it('draws the input cards and the out lists at md, where a 32px card’s index was 5px tall', () => {
    const rows = calc.match(/<CardRow[\s\S]*?\/>/gu) ?? [];
    assert.ok(rows.length >= 2, 'a sweep of nothing is not a pass');
    for (const row of rows) assert.match(row, /size="md"/u);
  });

  it('sizes three card inputs’ tracks to the cards, not a board in an equal third', () => {
    const wide = blocks(learnCss, '@container prl-learn-calc (width >= 29.125rem)').join('\n');
    const row = rule(wide, '.prl-learn-calc__inputs[data-inputs="3"]:has(.prl-learn-calc__input-cards)');
    assert.match(row, /grid-template-columns: repeat\(3, auto\);/u);
  });

  it('keeps an out bucket’s lines together beside a taller bucket', () => {
    assert.match(rule(learnCss, '.prl-learn-calc .prl-outs__bucket'), /align-content: start;/u);
  });
});
