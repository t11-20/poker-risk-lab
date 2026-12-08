/**
 * Learn, legal, home, /checks and menu layout from the second screenshot audit, held as the rules that fixed
 * it. Nothing here overlaps or clips, so `test:layout` passes the old layouts too.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const { MultipleChoice } = await importPage<{ MultipleChoice(props: Record<string, unknown>): ReactElement }>(
  '../src/components/QuizRunner.tsx',
);

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const COMPONENTS = join(SRC, '..', '..', '..', 'packages', 'ui', 'src', 'styles', 'components.css');
const strip = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, '');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const style = (file: string): string => strip(read('styles', file));

/** The bodies of every at-rule block whose prelude is exactly `prelude`, braces balanced. */
function blocks(css: string, prelude: string): string[] {
  const found: string[] = [];
  for (let at = css.indexOf(`${prelude} {`); at >= 0; at = css.indexOf(`${prelude} {`, at + 1)) {
    const open = css.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}' && --depth === 0) {
        found.push(css.slice(open + 1, i));
        break;
      }
    }
  }
  return found;
}

/** Everything outside at-rule blocks. */
function topLevel(css: string): string {
  let out = '';
  let depth = 0;
  let inAt = false;
  for (let i = 0; i < css.length; i += 1) {
    const c = css[i];
    if (depth === 0 && c === '@') inAt = true;
    if (c === '{') depth += 1;
    if (!inAt) out += c;
    if (c === '}' && --depth === 0 && inAt) inAt = false;
  }
  return out;
}

/** The declarations of the rule whose selector list is exactly `selector`. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const match = new RegExp(`(?:^|[\\n}])\\s*${escaped} \\{([^}]*)\\}`, 'u').exec(css);
  assert.ok(match !== null, `no rule for ${selector}`);
  return match[1] ?? '';
}

function declared(declarations: string, property: string): string {
  const value = new RegExp(`(?:^|[;{\\s])${property}: ([^;]+);`, 'u').exec(declarations)?.[1];
  assert.ok(value !== undefined, `no ${property}`);
  return value.trim();
}

const WIDE = '@media (min-width: 62.5em)';

describe('a legal page head at 1000px and wider', () => {
  const legal = style('legal.css');
  const head = '.prl-container:has(> .prl-legal) > .prl-page-head';

  // The 614px column split into two 283px tracks put the title on three or four lines.
  it('stacks the standfirst under the title, as it does at 834px', () => {
    const wide = blocks(legal, WIDE).join('\n');
    assert.equal(declared(rule(wide, head), 'grid-template-columns'), 'minmax(0, 1fr)');
    const standfirst = rule(wide, `${head} > .prl-page-head__standfirst`);
    assert.equal(declared(standfirst, 'grid-column'), '1');
    assert.equal(declared(standfirst, 'grid-row'), 'auto');
  });

  it('outranks the shared two-column head it overrides', () => {
    // Three classes against one, so the order the two sheets load in does not matter.
    assert.match(
      style('page.css'),
      /\.prl-page-head \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/u,
    );
  });
});

describe('the boxes in a lesson', () => {
  const learn = style('learn.css');

  // A callout capped at the measure ended 193px short of the formula and calculator beside it at 834.
  it('end at the sheet’s edge, callouts and formulas alike, with the text still at the measure', () => {
    const uncapped = rule(
      topLevel(learn),
      '.prl-learn-lesson__blocks :is(.prl-callout, .prl-formula, .prl-assumptions)',
    );
    assert.equal(declared(uncapped, 'max-width'), 'none');
    const components = strip(readFileSync(COMPONENTS, 'utf8'));
    assert.equal(declared(rule(components, '.prl-callout__body'), 'max-width'), 'var(--prl-measure)');
  });
});

describe('a learn panel head on a phone', () => {
  // Whether a title sat beside its eyebrow depended only on its length: three like calculators, two layouts.
  it('puts every title on its own line under the eyebrow', () => {
    const phone = blocks(style('learn.css'), '@media (width < 37.5em)').join('\n');
    const title = rule(
      phone,
      ':is(.prl-learn-page, .prl-learn-lesson) .prl-panel__heading > .prl-panel__title',
    );
    assert.equal(declared(title, 'flex-basis'), '100%');
  });
});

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

  // The verdict was 18px, louder than the question and the options, and stopped 42px short of them.
  it('sets the verdict at the options’ size and width', () => {
    const verdict = rule(learn, '.prl-learn-quiz__verdict:not(:empty)');
    assert.equal(declared(verdict, 'font-size'), 'var(--prl-type-body)');
    assert.equal(declared(verdict, 'max-width'), 'none');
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
  const components = strip(readFileSync(COMPONENTS, 'utf8'));

  // A 13px grey label with an 8px triangle 400px away read as a caption, not as something that opens.
  it('reads as a control: body text with the marker before it', () => {
    const summary = rule(components, '.prl-disclose__summary');
    assert.equal(declared(summary, 'color'), 'var(--prl-text)');
    assert.equal(declared(summary, 'font-size'), 'var(--prl-type-body-sm)');
    assert.equal(declared(summary, 'font-weight'), 'var(--prl-weight-semibold)');
    const marker = rule(components, '.prl-disclose__summary::before');
    assert.doesNotMatch(marker, /margin-inline-start: auto/u);
    assert.equal(declared(marker, 'width'), 'var(--prl-space-5)');
    assert.match(rule(components, '.prl-disclose[open] .prl-disclose__summary::before'), /rotate\(90deg\)/u);
    assert.doesNotMatch(components, /\.prl-disclose__summary::after/u);
  });
});

describe('home’s three ways in from 600 to 899px', () => {
  // One column with a 2px rule twice as wide as its text; the title now takes the left track.
  it('sets the title beside the rest, spanning every row the way has', () => {
    const band = blocks(style('home.css'), '@media (37.5em <= width < 56.25em)').join('\n');
    assert.match(
      declared(rule(band, '.prl-home__way'), 'grid-template-columns'),
      /^minmax\(0, \d+rem\) minmax\(0, 1fr\)$/u,
    );
    const children = /<li className="prl-home__way"[^>]*>([\s\S]*?)\n {12}<\/li>/u.exec(
      read('app', 'page.tsx'),
    )?.[1];
    assert.ok(children !== undefined, 'no way item in page.tsx');
    const count = [...children.matchAll(/^ {14}<[a-z]/gmu)].length;
    assert.equal(declared(rule(band, '.prl-home__way-title'), 'grid-row'), `1 / span ${String(count)}`);
    assert.equal(declared(rule(band, '.prl-home__way > :not(.prl-home__way-title)'), 'grid-column'), '2');
  });
});

describe('prerequisite and related links', () => {
  const learn = style('learn.css');

  // Wrapped, two titles 44px apart read as two lists; outlined 44px tiles read as one set.
  it('draw each 44px target as a tile, with a small gap between rows', () => {
    const tile = rule(
      learn,
      '.prl-learn-entry__prereq-link,\n.prl-learn-lesson__prereq a,\n.prl-learn-glossary__related-btn',
    );
    assert.equal(declared(tile, 'border'), '1px solid var(--prl-line)');
    assert.equal(declared(tile, 'border-radius'), 'var(--prl-radius-2)');
    assert.equal(declared(tile, 'padding-block'), 'var(--prl-space-3)');
    for (const list of ['.prl-learn-prereq__links', '.prl-learn-glossary__related-list']) {
      assert.equal(declared(rule(learn, list), 'gap').split(' ')[0], 'var(--prl-space-3)', list);
    }
  });
});

describe('the menu sheet', () => {
  // With the gutter on top, the close button opened 17px below the Menu button at 834.
  it('starts its bar at the header’s own block padding', () => {
    const sheet = rule(strip(read('app', 'globals.css')), '.prl-sheet');
    assert.equal(
      declared(sheet, 'padding'),
      'var(--prl-pillbar-pad-block) var(--prl-gutter) var(--prl-gutter)',
    );
  });
});

describe('/checks from 1000px', () => {
  // The claims took a max-content track, so the evidence started 210px left of the standfirst above it.
  it('splits the rows as the page head splits, so the evidence starts under the standfirst', () => {
    const head = rule(blocks(style('page.css'), WIDE).join('\n'), '.prl-page-head');
    const checks = blocks(style('checks.css'), WIDE).join('\n');
    const list = rule(checks, '.prl-checks');
    assert.equal(declared(list, 'grid-template-columns'), declared(head, 'grid-template-columns'));
    assert.equal(declared(list, 'column-gap'), declared(head, 'column-gap'));
    const subgrid = rule(
      blocks(style('checks.css'), '@media (min-width: 56.25em)').join('\n'),
      '.prl-checks__row',
    );
    assert.equal(declared(subgrid, 'grid-template-columns'), 'subgrid');
    assert.equal(declared(subgrid, 'column-gap'), declared(head, 'column-gap'));
  });
});
