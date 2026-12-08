/**
 * The Lab's Difficulty and Street selects share a row on a phone, so their defaults must fit a half
 * column after the select's own padding. A 2.5rem caret gutter cut "Every street (36)" at 390.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import { createElement, type ReactElement } from 'react';
import { declarationsOf, evaluateCss, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import type { ScenarioFiltersProps } from '../src/components/ScenarioFilters.tsx';
import { importPage, markup } from './page-render.ts';

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const components = withMedia(read('../../../packages/ui/src/styles/components.css'));
// components.css declares the `--prl-control-*` sizes on its own `:root`.
const tokens = new Map([
  ...declarationsOf(withMedia(read('../../../packages/ui/src/styles/tokens.css')), ':root'),
  ...declarationsOf(components, ':root'),
]);
const lab = read('../src/styles/lab.css');

const { ScenarioFilters } = await importPage<{ ScenarioFilters(props: ScenarioFiltersProps): ReactElement }>(
  '../src/components/ScenarioFilters.tsx',
);

/**
 * Archivo at 16px in the select's font, measured in Chrome on 2026-12-08. Its digits are tabular, and a
 * label measured whole came within 0.05px of its prefix plus its digits, so a longer count is priced too.
 */
const PREFIX_WIDTH = new Map([
  ['Every level ()', 91.75],
  ['Every street ()', 99.36],
]);
const DIGIT_WIDTH = 9.11;

/** The two half-column defaults as the Lab renders them over the full catalog the API serves. */
function halfColumnDefaults(): Map<string, number> {
  const total = scenarios().length;
  const html = markup(
    createElement(ScenarioFilters, {
      topics: [],
      difficulties: [],
      streets: [],
      selected: { topic: 'any', difficulty: 'any', street: 'any' },
      matching: total,
      totalAvailable: total,
      anyCounts: { topic: total, difficulty: total, street: total },
      action: '/lab',
    }),
  );
  const needs = new Map<string, number>();
  for (const id of ['prl-filter-difficulty', 'prl-filter-street']) {
    const label = new RegExp(`id="${id}"[^>]*>\\s*<option[^>]*>([^<]*)</option>`, 'u').exec(html)?.[1];
    assert.ok(label !== undefined, `#${id} renders no default option`);
    const prefix = PREFIX_WIDTH.get(label.replace(/\d+/gu, ''));
    assert.ok(prefix !== undefined, `"${label}" was never measured`);
    needs.set(label, prefix + (label.match(/\d/gu) ?? []).length * DIGIT_WIDTH);
  }
  return needs;
}

function declared(sheet: string, selector: string, property: string): string {
  const value = declarationsOf(sheet, selector).get(property);
  assert.ok(value !== undefined, `${selector} sets no ${property}`);
  return value;
}

/** A length at a 16px root and a `width`-px viewport, `100%` being the viewport. */
function px(value: string, width: number): number {
  let text = value;
  for (let pass = 0; text.includes('var('); pass += 1) {
    assert.ok(pass < 20, `var() never resolves in ${value}`);
    text = text.replace(/var\((--[\w-]+)\)/gu, (_, name: string) => {
      const token = tokens.get(name);
      assert.ok(token !== undefined, `${name} is not a token`);
      return `(${token})`;
    });
  }
  text = text
    .replace(/clamp\(([^,()]+),([^,()]+),([^,()]+)\)/gu, 'max($1, min($2, $3))')
    .replace(/(\d*\.?\d+)rem/gu, (_, n: string) => String(Number(n) * 16))
    .replace(/(\d*\.?\d+)vw/gu, (_, n: string) => String((Number(n) * width) / 100))
    .replace(/(\d*\.?\d+)%/gu, (_, n: string) => String((Number(n) * width) / 100));
  return evaluateCss(text, new Map());
}

/** The first length of a `border` shorthand such as `1px solid var(--prl-line-strong)`. */
const borderWidth = (shorthand: string, width: number): number => px(shorthand.split(' ')[0] ?? '', width);

/** Room for text in a half-column select, from the container down, as the phone block lays it out. */
function halfColumnTextRoom(width: number): number {
  const phone = withMedia(lab, '(width < 37.5em)');
  const container = px('var(--prl-container)', width);
  const set = declarationsOf(phone, '.prl-lab-filters__set');
  const row =
    container - 2 * borderWidth(set.get('border') ?? '', width) - 2 * px(set.get('padding') ?? '', width);
  const half = (row - px(declared(phone, '.prl-lab-filters__row', 'gap'), width)) / 2;
  return (
    half -
    2 * borderWidth(declared(components, '.prl-select', 'border'), width) -
    px(declared(phone, '.prl-lab-filters .prl-select', 'padding-inline-start'), width) -
    px(declared(components, '.prl-select', 'padding-inline-end'), width)
  );
}

describe('the Lab filters on a phone', () => {
  const pairedFrom = 23.75 * 16;

  it('reads the stack breakpoint and the drawn caret this test assumes', () => {
    assert.match(lab, /@media \(width < 23\.75em\)/u);
    // The platform arrow takes room beyond the padding, so the arithmetic holds only without it.
    assert.equal(declared(components, '.prl-select', 'appearance'), 'none');
  });

  for (const width of [pairedFrom, 390, 414]) {
    it(`fits each half-column default at ${width}px`, () => {
      const room = halfColumnTextRoom(width);
      for (const [text, needs] of halfColumnDefaults()) {
        assert.ok(room >= needs, `"${text}" needs ${needs}px and has ${room.toFixed(1)}px at ${width}`);
      }
    });
  }

  it('control: the arithmetic is the one Chrome lays out', () => {
    // Measured in Chrome at 390: the select is 162px, with 1px borders and 8px start padding.
    assert.equal(
      halfColumnTextRoom(390) + 2 + 8 + px(declared(components, '.prl-select', 'padding-inline-end'), 390),
      162,
    );
  });
});
