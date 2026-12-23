/**
 * The spot editor's field grids and its two columns, held as the rules that fixed them. Five fields in
 * `auto-fit` tracks went 2 + 2 + 1 or 3 + 2, and three went 2 + 1, leaving a hole beside the last field.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Context, createElement, type ReactElement } from 'react';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import type { SpotEditorProps } from '../src/components/SpotEditor.tsx';
import type { ReportState } from '../src/lib/use-spot-report.ts';
import { importPage, markup } from './page-render.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const css = readFileSync(join(SRC, 'styles', 'spot-editor.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const editor = readFileSync(join(SRC, 'components', 'SpotEditor.tsx'), 'utf8');

/** The `<TextField ... />` elements inside one function component, by its declaration. */
function fieldsIn(component: string): readonly string[] {
  const start = editor.indexOf(`function ${component}(`);
  assert.ok(start >= 0, `no ${component} in SpotEditor.tsx`);
  const end = editor.indexOf('\nfunction ', start + 1);
  const body = editor.slice(start, end < 0 ? undefined : end);
  return [...body.matchAll(/<TextField\b[\s\S]*?\/>/gu)].map((match) => match[0]);
}

/** Open elements between `from` and `to` in JSX source; arrow functions' `=>` would read as a tag's end. */
function jsxDepth(source: string, from: number, to: number): number {
  let depth = 0;
  for (const [, closing, , selfClosing] of source
    .slice(from, to)
    .replaceAll('=>', '')
    .matchAll(/<(\/?)([A-Za-z][\w.]*)[^<>]*?(\/?)>/gu)) {
    if (closing === '/') depth -= 1;
    else if (selfClosing !== '/') depth += 1;
  }
  return depth;
}

const idle: ReportState = { kind: 'idle', previous: null };
const editorUrl = new URL('../src/components/SpotEditor.tsx', import.meta.url).href;
const reportHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../lib/use-spot-report.ts' && context.parentURL === editorUrl) {
      const stub = `export const useSpotReport = () => (${JSON.stringify(idle)});`;
      return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { SpotEditor } = await importPage<{
  SpotEditor(props: SpotEditorProps): ReactElement;
}>('../src/components/SpotEditor.tsx').finally(() => reportHook.deregister());
const { SearchParamsContext } = createRequire(import.meta.url)(
  'next/dist/shared/lib/hooks-client-context.shared-runtime',
) as { SearchParamsContext: Context<URLSearchParams | null> };

interface Placed {
  readonly tag: string;
  readonly attributes: string;
  readonly ancestors: readonly string[];
}

/** Every element of the server render with the class lists of its ancestors, nearest first. */
function placedElements(html: string): Placed[] {
  const placed: Placed[] = [];
  const open: { tag: string; classes: string }[] = [];
  const VOID = new Set(['input', 'img', 'br', 'hr', 'meta', 'link']);
  for (const [whole, closing, tag = '', attributes = ''] of html.matchAll(
    /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/giu,
  )) {
    if (tag === '' || whole.startsWith('<!--')) continue;
    if (closing === '/') {
      assert.equal(open.pop()?.tag, tag, 'unbalanced server render');
      continue;
    }
    placed.push({ tag, attributes, ancestors: open.map((entry) => entry.classes).reverse() });
    if (!VOID.has(tag) && !whole.endsWith('/>')) {
      open.push({ tag, classes: /\bclass="([^"]*)"/u.exec(attributes)?.[1] ?? '' });
    }
  }
  return placed;
}

const hasClass = (classes: string | undefined, name: string): boolean =>
  (classes ?? '').split(/\s+/u).includes(name);

describe('spot editor field grids', () => {
  for (const component of ['PotPanel', 'OpponentFields']) {
    it(`${component}: Name takes a row, and the fields left over pair up`, () => {
      const fields = fieldsIn(component);
      assert.ok(fields.length > 0, `no fields read in ${component}`);
      const wide = fields.filter((field) => /\bwide\b/u.test(field));
      assert.equal(wide.length, 1, 'exactly one wide field');
      assert.match(wide[0] ?? '', /label="Name"/u);
      assert.equal((fields.length - wide.length) % 2, 0, `${fields.length - 1} fields leave one alone`);
    });
  }

  it('has two explicit columns from the inputs column’s own width, never auto-fit', () => {
    assert.doesNotMatch(css, /auto-fit/u);
    assert.match(css, /\.prl-spot-editor__inputs \{\s*container: prl-spot-inputs \/ inline-size;/u);
    assert.match(
      css,
      /@container prl-spot-inputs \(min-width: 30rem\) \{\s*\.prl-spot-editor__fields \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);\s*\}\s*\.prl-spot-field--wide \{\s*grid-column: 1 \/ -1;/u,
    );
  });

  it('spaces a field from the next by the grid gap alone, never a paragraph margin under its hint', () => {
    const start = editor.indexOf('function TextField(');
    const field = editor.slice(start, editor.indexOf('\nfunction ', start + 1));
    assert.match(field, /<div className=\{wide \? 'prl-field prl-spot-field--wide' : 'prl-field'\}>/u);
    const open = field.indexOf("<div className={wide ? 'prl-field prl-spot-field--wide' : 'prl-field'}>");
    // The rules' child combinator: wrapped in anything, either line would keep its paragraph margin.
    for (const paragraph of ['<p className="prl-field__hint" id=', '<p className="prl-field__error" id=']) {
      const at = field.indexOf(paragraph);
      assert.ok(open >= 0 && at > open, `${paragraph} is not inside the field`);
      assert.equal(jsxDepth(field, open, at), 1, `${paragraph} is not a direct child of the field`);
    }
    // base.css gives every `p` a 1rem bottom margin, which made a hinted field 32px from the next, not 16.
    for (const selector of [
      '.prl-spot-editor__inputs .prl-field > .prl-field__hint',
      '.prl-spot-editor__inputs .prl-field > .prl-field__error',
      '.prl-spot-editor__opponent-help > .prl-field__hint',
    ]) {
      assert.equal(declarationsOf(css, selector).get('margin'), '0', selector);
    }
  });

  it('renders every field, and each hint as the field’s own child, inside the inputs column', () => {
    const html = markup(
      createElement(
        SearchParamsContext,
        { value: new URLSearchParams() },
        createElement(SpotEditor, { originals: {} }),
      ),
    );
    const placed = placedElements(html);
    const inputs = placed.filter(
      (element) => element.tag === 'input' && /\bdata-field="/u.test(element.attributes),
    );
    const fields = inputs.map((element) => /\bdata-field="([^"]*)"/u.exec(element.attributes)?.[1]);
    // One from each panel whose fields the margin rule must reach: Pot, Opponents and Assumptions.
    for (const field of ['potBefore', 'foldRate']) assert.ok(fields.includes(field), `no ${field} field`);
    assert.ok(
      fields.some((field) => field?.startsWith('opponent')),
      `no opponent field in ${fields.join(', ')}`,
    );
    for (const [index, element] of inputs.entries()) {
      assert.ok(
        element.ancestors.some((classes) => hasClass(classes, 'prl-spot-editor__inputs')),
        `${fields[index]} renders outside .prl-spot-editor__inputs`,
      );
    }
    const hints = placed.filter((element) => /\bclass="prl-field__hint"/u.test(element.attributes));
    assert.ok(hints.length >= 4, `only ${hints.length} hints rendered`);
    for (const hint of hints) {
      const [parent] = hint.ancestors;
      const inField =
        hasClass(parent, 'prl-field') && hint.ancestors.some((c) => hasClass(c, 'prl-spot-editor__inputs'));
      assert.ok(inField || hasClass(parent, 'prl-spot-editor__opponent-help'), `a hint sits in "${parent}"`);
    }
  });

  it('aligns the result header with the glance and uses the same title size as Cards', () => {
    const wide = /@media \(min-width: 64rem\) \{([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
    assert.match(wide, /\.prl-spot-editor__result-head \{\s*display: flex;/u);
    assert.match(wide, /min-block-size: var\(--prl-spot-glance-h, var\(--prl-spot-glance-min-h\)\);/u);
    assert.match(css, /\.prl-spot-editor__result-title \{[^}]*font-size: var\(--prl-type-heading\);/u);
  });

  it('draws an out-of-date analysis with a strong dashed edge, muted figures and subdued equity', () => {
    assert.match(editor, /data-tour="result"\s+data-state=\{state\.kind\}/u);
    assert.match(
      editor,
      /\{state\.kind === 'idle' \? null : \(\s*<span className="prl-spot-editor__status-note">/u,
    );
    const edge = declarationsOf(css, '.prl-spot-editor__result[data-state="idle"] .prl-coach');
    assert.equal(edge.get('border-style'), 'dashed');
    assert.equal(edge.get('border-color'), 'var(--prl-line-strong)');
    const dimmed = /\.prl-spot-editor__result\[data-state="idle"\]\s*:is\(([^)]*)\) \{\s*([^}]*)\}/u.exec(
      css,
    );
    const [, selectors = '', body = ''] = dimmed ?? [];
    assert.ok(dimmed, 'no dimming rule for the out-of-date analysis');
    for (const part of ['value', 'delta'])
      assert.match(selectors, new RegExp(`\\.prl-metric__${part}\\b`, 'u'));
    // Every figure that reads as current: the tiles' values and the equity bar's percentages too.
    assert.match(selectors, /\.prl-stat__value\b/u);
    assert.match(selectors, /\.prl-equity-bar__value\b/u);
    assert.doesNotMatch(selectors, /\.prl-metric__unit\b/u);
    assert.match(selectors, /\.prl-suggestion__action\b/u);
    assert.match(selectors, /\.prl-suggestion__plain\b/u);
    assert.match(body, /color: var\(--prl-text-muted\);/u);
    const normal = /@media \(forced-colors: none\) \{([^{}]+)\{([^}]+)\}/u.exec(css);
    assert.equal(
      normal?.[1]?.trim(),
      '.prl-spot-editor__result[data-state="idle"] :is(.prl-equity-bar__segment, .prl-equity-bar__swatch)',
    );
    assert.match(normal?.[2] ?? '', /opacity: 0\.4;/u);
  });

  /* At 390px the Cards panel's 20px padding left the picker 316px, under the 320px seven-across deck. */
  it('pads the Cards panel 16px on a phone, so a 390px picker is wide enough to fold (REGRESSION)', () => {
    const phone = /@media \(width < 37\.5em\) \{([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
    assert.match(phone, /\.prl-panel\.prl-spot-editor__cards \{\s*padding-inline: var\(--prl-space-6\);/u);
    assert.match(editor, /<Panel title="Cards" headingLevel=\{2\} className="prl-spot-editor__cards">/u);
  });
});
