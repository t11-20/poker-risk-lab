/**
 * Learn, legal, home, /checks and menu layout from the second screenshot audit, held as the rules that fixed
 * it. Nothing here overlaps or clips, so `test:layout` passes the old layouts too.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactElement } from 'react';
import { conditionPaths, evaluateCss, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { importPage, markup } from './page-render.ts';

const { MultipleChoice } = await importPage<{ MultipleChoice(props: Record<string, unknown>): ReactElement }>(
  '../src/components/QuizRunner.tsx',
);

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const UI_STYLES = join(SRC, '..', '..', '..', 'packages', 'ui', 'src', 'styles');
const strip = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, '');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const style = (file: string): string => strip(read('styles', file));
const components = strip(readFileSync(join(UI_STYLES, 'components.css'), 'utf8'));

const WIDE = '(min-width: 62.5em)';
const PHONE = '(width < 37.5em)';
const FORCED = '(forced-colors: active)';

/** A selector list split at the commas outside parentheses. */
function selectorsOf(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === '(') depth += 1;
    if (list[i] === ')') depth -= 1;
    if (list[i] === ',' && depth === 0) {
      parts.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [...parts, list.slice(start).trim()];
}

const SIDES = ['block-start', 'inline-end', 'block-end', 'inline-start'] as const;

/** `padding` and its logical halves as the four logical longhands, so a later shorthand still wins. */
function longhands(property: string, value: string): [string, string][] {
  const parts = value.split(/\s+(?![^(]*\))/u);
  const pick = (i: number): string => parts[i] ?? parts[i - 2] ?? parts[0] ?? '';
  if (property === 'padding') {
    return SIDES.map((side, i) => [`padding-${side}`, i === 3 ? (parts[3] ?? pick(1)) : pick(i)]);
  }
  if (property === 'padding-block' || property === 'padding-inline') {
    const axis = property.slice('padding-'.length);
    return [
      [`padding-${axis}-start`, parts[0] ?? ''],
      [`padding-${axis}-end`, parts[1] ?? parts[0] ?? ''],
    ];
  }
  return [[property, value]];
}

/**
 * What every rule naming `selector` sets when exactly `conditions` hold, in source order with the later one
 * winning, as the cascade does between rules of one selector. Throws when no rule names it.
 */
function rule(css: string, selector: string, ...conditions: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  let rules = 0;
  for (const [, list = '', body = ''] of withMedia(css, ...conditions).matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    if (!selectorsOf(list).includes(selector)) continue;
    rules += 1;
    for (const declaration of body.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 0) continue;
      const value = declaration
        .slice(colon + 1)
        .replace(/\s+/gu, ' ')
        .trim();
      for (const [property, longhand] of longhands(declaration.slice(0, colon).trim(), value)) {
        found.set(property, longhand);
      }
    }
  }
  assert.ok(rules > 0, `no rule for ${selector} under ${conditions.join(' and ') || 'no condition'}`);
  return found;
}

function declared(declarations: ReadonlyMap<string, string>, property: string): string {
  const value = declarations.get(property);
  assert.ok(value !== undefined, `no ${property}`);
  return value;
}

/** [ids, classes, types]; `:is`, `:not` and `:has` count their most specific argument. */
function specificity(selector: string): [number, number, number] {
  const counts: [number, number, number] = [0, 0, 0];
  let rest = '';
  for (let i = 0; i < selector.length; i += 1) {
    const fn = /^:(is|not|has|where)\(/u.exec(selector.slice(i));
    if (fn === null) {
      rest += selector[i];
      continue;
    }
    let depth = 0;
    let close = i + fn[0].length - 1;
    for (; close < selector.length; close += 1) {
      if (selector[close] === '(') depth += 1;
      if (selector[close] === ')' && --depth === 0) break;
    }
    const best =
      fn[1] === 'where'
        ? [0, 0, 0]
        : (selectorsOf(selector.slice(i + fn[0].length, close))
            .map((part) => specificity(part.replace(/^[>+~]\s*/u, '')))
            .sort(compare)
            .at(-1) ?? [0, 0, 0]);
    for (const k of [0, 1, 2] as const) counts[k] += best[k] ?? 0;
    i = close;
  }
  counts[0] += (rest.match(/#[\w-]+/gu) ?? []).length;
  counts[1] += (rest.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/gu) ?? []).length;
  counts[2] += (rest.match(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/giu) ?? []).length;
  return counts;
}

function compare(a: readonly number[], b: readonly number[]): number {
  return (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0) || (a[2] ?? 0) - (b[2] ?? 0);
}

describe('a legal page head at 1000px and wider', () => {
  const legal = style('legal.css');
  const page = style('page.css');
  const head = '.prl-container:has(> .prl-legal) > .prl-page-head';
  const standfirst = `${head} > .prl-page-head__standfirst`;

  // The 614px column split into two 283px tracks put the title on three or four lines.
  it('stacks the standfirst under the title, as it does at 834px', () => {
    assert.equal(declared(rule(legal, head, WIDE), 'grid-template-columns'), 'minmax(0, 1fr)');
    const lede = rule(legal, standfirst, WIDE);
    assert.equal(declared(lede, 'grid-column'), '1');
    assert.equal(declared(lede, 'grid-row'), 'auto');
    assert.equal(declared(lede, 'margin-block-start'), 'var(--prl-space-5)');
  });

  // The sheets load in an order neither file controls, so the override has to win on specificity alone.
  it('outranks the shared two-column head it overrides', () => {
    // Only the legal pages' own rule competes; the age check's override in legal.css cannot reach them.
    for (const [shared, own, property, wanted] of [
      ['.prl-page-head', head, 'grid-template-columns', 'minmax(0, 1fr)'],
      ['.prl-page-head__standfirst', standfirst, 'grid-column', '1'],
    ] as const) {
      const rivals = [
        ...setters(page, (selector) => selector === shared, property),
        ...setters(legal, (selector) => selector === own, property),
      ].sort((a, b) => compare(b.specificity, a.specificity));
      assert.ok(rivals.length >= 2, `${shared}: a sweep of nothing is not a pass`);
      const [winner, next] = rivals;
      assert.equal(winner?.value, wanted, `${shared}: ${winner?.selector ?? 'nothing'} wins`);
      assert.ok(
        compare(winner.specificity, next?.specificity ?? [0, 0, 0]) > 0,
        `${shared}: a tie, so load order`,
      );
    }
  });
});

/** Each selector in `css` from 1000px matching `keep` that sets `property`, and its specificity. */
function setters(css: string, keep: (selector: string) => boolean, property: string) {
  return [...withMedia(css, WIDE).matchAll(/([^{}]+)\{([^{}]*)\}/gu)].flatMap(([, list = '', body = '']) => {
    const value = new RegExp(`(?:^|[;\\s])${property}: ([^;]+);`, 'u').exec(body)?.[1]?.trim();
    if (value === undefined) return [];
    return selectorsOf(list)
      .filter(keep)
      .map((selector) => ({ selector, value, specificity: specificity(selector) }));
  });
}

describe('the boxes in a lesson', () => {
  const learn = style('learn.css');

  // A callout capped at the measure ended 193px short of the formula and calculator beside it at 834.
  it('end at the sheet’s edge, callouts and formulas alike, with the text still at the measure', () => {
    const uncapped = rule(
      learn,
      '.prl-learn-lesson__blocks :is(.prl-callout, .prl-formula, .prl-assumptions)',
    );
    assert.equal(declared(uncapped, 'max-width'), 'none');
    // The quiz's working sits outside the lesson blocks, and its formula ended short of the box around it.
    assert.equal(declared(rule(learn, '.prl-learn-quiz__working > .prl-formula'), 'max-width'), 'none');
    for (const text of ['.prl-callout__body', '.prl-formula__explanation', '.prl-assumptions__item']) {
      assert.equal(declared(rule(components, text), 'max-width'), 'var(--prl-measure)', text);
    }
  });
});

describe('a learn panel head', () => {
  const title = ':is(.prl-learn-page, .prl-learn-lesson) .prl-panel__heading > .prl-panel__title';

  // Whether a title sat beside its eyebrow depended only on its length, so like panels had two layouts.
  it('puts every title on its own line under the eyebrow, at every width', () => {
    const learn = style('learn.css');
    assert.equal(declared(rule(learn, title), 'flex-basis'), '100%');
    assert.equal(hasRule(learn, title), true, 'a rule outside every media condition');
    for (const path of conditionPaths(learn)) {
      const basis = declared(rule(learn, title, ...path), 'flex-basis');
      assert.equal(basis, '100%', `under ${path.join(' and ')}`);
    }
    const heading = rule(components, '.prl-panel__heading', PHONE);
    assert.equal(declared(heading, 'display'), 'flex');
    assert.equal(declared(heading, 'flex-wrap'), 'wrap');
  });
});

/** Whether any rule outside every condition names `selector`. */
function hasRule(css: string, selector: string): boolean {
  return [...withMedia(css).matchAll(/([^{}]+)\{/gu)].some(([, list = '']) =>
    selectorsOf(list).includes(selector),
  );
}

describe('a checked quiz', () => {
  const learn = style('learn.css');
  const question = {
    id: 'pot-odds-q1',
    kind: 'multipleChoice',
    prompt: 'What price are you getting?',
    options: ['2 to 1', '3 to 1', '4 to 1', '5 to 1'],
    correctIndex: 1,
    explanation: 'Because.',
    optionNotes: ['a', 'b', 'c', 'd'],
  };
  const html = markup(
    createElement(MultipleChoice, {
      question,
      answer: { kind: 'choice', index: 0 },
      server: { state: 'idle' },
      onAnswer: () => undefined,
    }),
  );

  /** The verdict's base rule, then its `:not(:empty)` rule, which outranks it. */
  const verdict = (...conditions: readonly string[]): Map<string, string> =>
    new Map([
      ...rule(learn, '.prl-learn-quiz__verdict', ...conditions),
      ...rule(learn, '.prl-learn-quiz__verdict:not(:empty)', ...conditions),
    ]);

  // The verdict was 18px, louder than the question and the options, and stopped 42px short of them.
  it('sets the verdict at the options’ size, its box at their width', () => {
    for (const conditions of [[], ...conditionPaths(learn)]) {
      const box = verdict(...conditions);
      assert.equal(declared(box, 'font-size'), 'var(--prl-type-body)');
      assert.equal(declared(box, 'max-width'), 'none');
    }
  });

  // With the box uncapped the text ran 98 characters a line at 834 and 157 at 1279.
  it('keeps the verdict’s text at the measure in a box of any width', () => {
    // 52ch of the 16px body face, measured in Chrome; the result does not depend on it.
    const measure = 473;
    const space7 = 20;
    for (const conditions of [[], ...conditionPaths(learn)]) {
      const box = verdict(...conditions);
      const side = (property: string, width: number): number =>
        evaluateCss(
          declared(box, property).replaceAll('100%', `${String(width)}px`),
          new Map([
            ['--prl-measure', `${String(measure)}px`],
            ['--prl-space-7', `${String(space7)}px`],
          ]),
        );
      for (const width of [320, 500, 683, 833, 1086, 1440]) {
        const text = width - side('padding-inline-start', width) - side('padding-inline-end', width);
        assert.ok(text <= measure, `${String(text)}px of text in a ${String(width)}px box`);
        assert.ok(text >= Math.min(measure, width - 2 * space7), `${String(width)}px box: text squeezed`);
      }
    }
  });

  // An option with no chip kept an empty row and its gap: its note sat 21px under the hairline, not 12px.
  it('drops the chip row of an option that has no chip', () => {
    const rows = [
      ...html.matchAll(/<div class="prl-learn-quiz__option-feedback"><span class="prl-row">(.*?)<\/span>/gu),
    ];
    assert.equal(rows.length, 4, 'a sweep of nothing is not a pass');
    assert.equal(
      rows.filter((row) => row[1] === '').length,
      2,
      'two options carry no chip, and render nothing',
    );
    assert.equal(
      declared(rule(learn, '.prl-learn-quiz__option-feedback > .prl-row:empty'), 'display'),
      'none',
    );
  });
});

describe('a disclosure row', () => {
  const marker = '.prl-disclose__summary::before';

  // A 13px grey label with an 8px triangle 400px away read as a caption, not as something that opens.
  it('reads as a control: body text with the marker before it', () => {
    const summary = rule(components, '.prl-disclose__summary');
    assert.equal(declared(summary, 'color'), 'var(--prl-text)');
    assert.equal(declared(summary, 'font-size'), 'var(--prl-type-body-sm)');
    assert.equal(declared(summary, 'font-weight'), 'var(--prl-weight-semibold)');
    assert.equal(declared(summary, 'display'), 'flex');
    assert.equal(summary.get('flex-direction') ?? 'row', 'row');
    const drawn = rule(components, marker);
    assert.equal(declared(drawn, 'content'), '""');
    assert.equal(declared(drawn, 'width'), 'var(--prl-space-5)');
    assert.equal(declared(drawn, 'height'), 'var(--prl-space-5)');
    assert.equal(declared(drawn, 'background-color'), 'currentcolor');
    assert.match(declared(drawn, 'clip-path'), /^polygon\(/u);
    assert.equal(drawn.get('display') ?? 'inline', 'inline', 'a flex item, so blockified and drawn');
    assert.equal(drawn.get('order') ?? '0', '0');
    assert.equal(drawn.has('margin-inline-start'), false);
    assert.match(
      declared(rule(components, `.prl-disclose[open] ${marker}`), 'transform'),
      /rotate\(90deg\)/u,
    );
  });

  it('is not reordered or hidden by any other sheet, at any width', () => {
    const sheets = [
      ...readdirSync(join(SRC, 'styles')).map((file) => style(file)),
      strip(read('app', 'globals.css')),
      ...readdirSync(UI_STYLES).map((file) => strip(readFileSync(join(UI_STYLES, file), 'utf8'))),
    ].filter((css, i, all) => all.indexOf(css) === i);
    assert.ok(sheets.length > 10, 'a sweep of nothing is not a pass');
    let named = 0;
    for (const css of sheets) {
      for (const [, list = '', body = ''] of css.matchAll(/([^{}@]+)\{([^{}]*)\}/gu)) {
        if (!list.includes('.prl-disclose__summary') || list.includes('::-webkit-details-marker')) continue;
        named += 1;
        assert.doesNotMatch(list, /::after/u, 'the marker is drawn before the label only');
        assert.doesNotMatch(body, /(?:^|[;\s])(?:order|flex-direction|direction):/u, list.trim());
        assert.doesNotMatch(
          body,
          /(?:^|[;\s])(?:display: none|content: none|visibility: hidden)/u,
          list.trim(),
        );
      }
    }
    assert.ok(named >= 5, 'a sweep of nothing is not a pass');
  });

  // Painted as a fill, forced colours turned the triangle to Canvas on Canvas.
  it('keeps the marker visible in forced colours', () => {
    assert.equal(declared(rule(components, marker), 'background-color'), 'currentcolor');
    assert.match(
      declared(rule(components, marker, FORCED), 'background-color'),
      /^(?:CanvasText|ButtonText)$/u,
    );
    assert.equal(declared(rule(components, marker, FORCED), 'forced-color-adjust'), 'none');
  });
});

describe('home’s three ways in from 600 to 899px', () => {
  const band = '(37.5em <= width < 56.25em)';
  const home = style('home.css');

  // One column with a 2px rule twice as wide as its text; the title now takes the left track.
  it('sets the title beside the rest, spanning every row the way has', () => {
    const way = rule(home, '.prl-home__way', band);
    assert.equal(declared(way, 'display'), 'grid');
    assert.match(declared(way, 'grid-template-columns'), /^minmax\(0, \d+rem\) minmax\(0, 1fr\)$/u);
    assert.equal(rule(home, '.prl-home__way').has('grid-template-columns'), false, 'only in the band');
    const children = /<li className="prl-home__way"[^>]*>([\s\S]*?)\n {12}<\/li>/u.exec(
      read('app', 'page.tsx'),
    )?.[1];
    assert.ok(children !== undefined, 'no way item in page.tsx');
    const count = [...children.matchAll(/^ {14}<[a-z]/gmu)].length;
    const title = rule(home, '.prl-home__way-title', band);
    assert.equal(declared(title, 'grid-row'), `1 / span ${String(count)}`);
    assert.equal(declared(title, 'align-self'), 'start');
    assert.equal(
      declared(rule(home, '.prl-home__way > :not(.prl-home__way-title)', band), 'grid-column'),
      '2',
    );
  });
});

describe('prerequisite and related links', () => {
  const learn = style('learn.css');
  const links = [
    '.prl-learn-entry__prereq-link',
    '.prl-learn-lesson__prereq a',
    '.prl-learn-glossary__related-btn',
    '.prl-learn-terms__list a',
    '.prl-term__related-link',
  ];

  // Wrapped, two titles 44px apart read as two lists; outlined 44px tiles read as one set.
  it('draw each 44px target as a tile, with a small gap between rows', () => {
    for (const link of links) {
      const tile = rule(learn, link);
      assert.equal(declared(tile, 'border'), '1px solid var(--prl-line)', link);
      assert.equal(declared(tile, 'border-radius'), 'var(--prl-radius-2)', link);
      assert.equal(declared(tile, 'padding-block-start'), 'var(--prl-space-3)', link);
      assert.equal(declared(tile, 'padding-inline-start'), 'var(--prl-space-5)', link);
      assert.equal(declared(tile, 'color'), 'var(--prl-accent-text)', link);
      assert.equal(declared(tile, 'text-decoration'), 'none', link);
      assert.equal(
        declared(rule(learn, `${link}:hover`), 'background-color'),
        'var(--prl-surface-hover)',
        link,
      );
      const target = tile.get('min-block-size') ?? tile.get('min-height');
      assert.equal(target, 'var(--prl-target-min)', link);
    }
    for (const list of [
      '.prl-learn-prereq__links',
      '.prl-learn-glossary__related-list',
      '.prl-learn-terms__list',
    ]) {
      assert.equal(declared(rule(learn, list), 'gap').split(' ')[0], 'var(--prl-space-3)', list);
    }
  });
});

describe('the menu sheet', () => {
  // With the gutter on top, the close button opened 17px below the Menu button at 834.
  it('starts its bar at the header’s own block padding', () => {
    const sheet = rule(strip(read('app', 'globals.css')), '.prl-sheet');
    const header = rule(style('nav.css'), '.prl-shell__header');
    assert.equal(declared(sheet, 'padding-block-start'), declared(header, 'padding-block-start'));
  });
});

describe('/checks from 1000px', () => {
  // The claims took a max-content track, so the evidence started 210px left of the standfirst above it.
  it('splits the rows as the page head splits, so the evidence starts under the standfirst', () => {
    const head = rule(style('page.css'), '.prl-page-head', WIDE);
    const checks = style('checks.css');
    const list = rule(checks, '.prl-checks', WIDE);
    assert.equal(declared(list, 'grid-template-columns'), declared(head, 'grid-template-columns'));
    assert.equal(declared(list, 'column-gap'), declared(head, 'column-gap'));
    const subgrid = rule(checks, '.prl-checks__row', '(min-width: 56.25em)', WIDE);
    assert.equal(declared(subgrid, 'grid-template-columns'), 'subgrid');
    assert.equal(declared(subgrid, 'column-gap'), declared(head, 'column-gap'));
  });
});
