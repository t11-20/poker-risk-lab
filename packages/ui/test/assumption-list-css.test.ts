/**
 * `AssumptionList` draws its own index, so the list's own marker would put a bullet before every
 * "01". The Lab and the lessons load their own stylesheet after this one, and each must see the same list.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { withoutAtRules } from './support/css-math.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
/** Rules that hold at every size; comments go first, because one names `@prl/ui`. */
const everySize = (css: string): string => withoutAtRules(css.replace(/\/\*[\s\S]*?\*\//g, ''));
const componentsCss = read('../src/styles/components.css');
const ROUTE_SHEETS = {
  lab: read('../../../apps/web/src/styles/lab.css'),
  learn: read('../../../apps/web/src/styles/learn.css'),
} as const;

/** Declarations of every top-level block whose selector list names exactly `selector`, in source order. */
function declarationsOf(css: string, selector: string): Map<string, string> {
  const declarations = new Map<string, string>();
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (const [, selectors = '', body = ''] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(pattern)) {
    if (!selectors.split(',').some((part) => part.trim() === selector)) continue;
    for (const declaration of body.split(';')) {
      const [property = '', ...value] = declaration.split(':');
      if (value.length > 0) declarations.set(property.trim(), value.join(':').trim());
    }
  }
  return declarations;
}

/** The cascade for one selector of equal specificity: a later sheet's declaration wins. */
function cascaded(selector: string, ...sheets: readonly string[]): Record<string, string> {
  return Object.fromEntries(sheets.flatMap((css) => [...declarationsOf(css, selector)]));
}

const LIST = {
  display: 'grid',
  // The auto track otherwise sizes to the longest assumption at large text.
  'grid-template-columns': 'minmax(0, 1fr)',
  gap: 'var(--prl-space-4)',
  margin: '0',
  'padding-inline-start': '0',
  'font-size': 'var(--prl-type-body)',
  'line-height': 'var(--prl-leading-body)',
  'list-style': 'none',
};

describe('the assumptions list', () => {
  it('takes its whole style from this package', () => {
    assert.deepEqual(cascaded('.prl-assumptions__list', componentsCss), LIST);
    for (const [route, sheet] of Object.entries(ROUTE_SHEETS)) {
      assert.equal(declarationsOf(sheet, '.prl-assumptions__list').size, 0, `${route}.css restates it`);
    }
  });

  for (const [route, sheet] of Object.entries(ROUTE_SHEETS)) {
    it(`draws no marker of its own on /${route}`, () => {
      assert.deepEqual(cascaded('.prl-assumptions__list', componentsCss, sheet), LIST);
    });
  }
});

describe("an assumption's hanging index", () => {
  // Compare, hand review and /play load neither route sheet, so a grid kept there wrapped under "01".
  it('is a grid this package draws, with the gap in place of the index margin', () => {
    const item = declarationsOf(everySize(componentsCss), '.prl-assumptions__item');
    assert.equal(item.get('display'), 'grid');
    assert.equal(item.get('grid-template-columns'), 'auto minmax(0, 1fr)');
    assert.equal(item.get('align-items'), 'baseline');
    assert.equal(item.get('gap'), 'var(--prl-space-4)');
    assert.equal(declarationsOf(componentsCss, '.prl-assumptions__index').has('margin-inline-end'), false);
  });

  for (const [route, sheet] of Object.entries(ROUTE_SHEETS)) {
    it(`is not restated at every size by ${route}.css`, () => {
      assert.equal(declarationsOf(everySize(sheet), '.prl-assumptions__item').size, 0);
    });
  }
});

describe("an assumption's sentence under 20em", () => {
  // components.css spans the sentence across the row, which stacks it only where the item is a grid.
  for (const [route, sheet] of Object.entries(ROUTE_SHEETS)) {
    it(`spans the row the /${route} grid gives it, and nothing there moves it back`, () => {
      assert.equal(cascaded('.prl-assumptions__item', componentsCss, sheet).display, 'grid');
      assert.equal(declarationsOf(sheet, '.prl-assumptions__text').has('grid-column'), false);
    });
  }
});
