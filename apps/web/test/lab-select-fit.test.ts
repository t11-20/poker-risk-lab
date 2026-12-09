/**
 * Difficulty and Street share a row on a phone. Every option must fit a half column after the
 * select's own padding. Large text also stacks the fields below 23.75em.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import { createElement, type ReactElement } from 'react';
import { declarationsOf, evaluateCss, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import type { ScenarioFiltersProps } from '../src/components/ScenarioFilters.tsx';
import { FILTER_ANY, optionsFor } from '../src/lib/lab-filters.ts';
import { difficultyLabel, streetLabel } from '../src/lib/lab-labels.ts';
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
 * Archivo at 16px in the select's font, rounded up from Chrome measurements. The digit allowance
 * also covers different counts when another facet is active.
 */
const PREFIX_WIDTH = new Map([
  ['All ()', 33],
  ['Intro ()', 48],
  ['Core ()', 50],
  ['Advanced ()', 86],
  ['Preflop ()', 66],
  ['Flop ()', 46],
  ['Turn ()', 47],
  ['River ()', 52],
]);
const DIGIT_WIDTH = 9.2;

function longestHalfColumnOptions(): { text: string; needs: number }[] {
  const catalog = scenarios().map((scenario) => ({ ...scenario, attempted: false }));
  const selected = { topic: FILTER_ANY, difficulty: FILTER_ANY, street: FILTER_ANY };
  const total = scenarios().length;
  const html = markup(
    createElement(ScenarioFilters, {
      topics: [],
      difficulties: optionsFor(catalog, selected, 'difficulty', difficultyLabel),
      streets: optionsFor(catalog, selected, 'street', streetLabel),
      selected,
      matching: total,
      totalAvailable: total,
      anyCounts: { topic: total, difficulty: total, street: total },
      action: '/lab',
    }),
  );
  return ['prl-filter-difficulty', 'prl-filter-street'].map((id) => {
    const select = new RegExp(`id="${id}"[^>]*>([^]*?)</select>`, 'u').exec(html)?.[1] ?? '';
    const options = [...select.matchAll(/<option[^>]*>([^<]+)<\/option>/gu)];
    assert.ok(options.length > 1, `#${id} renders no choices beyond its default`);
    return options
      .map(([, text = '']) => {
        const prefix = PREFIX_WIDTH.get(text.replace(/\d+/gu, ''));
        assert.ok(prefix !== undefined, `"${text}" was never measured`);
        return { text, needs: prefix + (text.match(/\d/gu) ?? []).length * DIGIT_WIDTH };
      })
      .reduce((longest, option) => (option.needs > longest.needs ? option : longest));
  });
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

const phone = withMedia(lab, '(width < 37.5em)');
const wrap = new Map([
  ...declarationsOf(components, '.prl-select-wrap'),
  ...declarationsOf(phone, '.prl-lab-filters .prl-select-wrap'),
]);

function selectPadding(width: number): number {
  return (
    px(wrap.get('--prl-select-wrap-start') ?? '', width) + px(wrap.get('--prl-select-wrap-end') ?? '', width)
  );
}

/** Room for text in a half-column select, from the container down, as the phone block lays it out. */
function halfColumnTextRoom(width: number): number {
  const container = px('var(--prl-container)', width);
  const set = declarationsOf(phone, '.prl-lab-filters__set');
  const row =
    container - 2 * borderWidth(set.get('border') ?? '', width) - 2 * px(set.get('padding') ?? '', width);
  const half = (row - px(declared(phone, '.prl-lab-filters__row', 'gap'), width)) / 2;
  return half - 2 * borderWidth(declared(components, '.prl-select', 'border'), width) - selectPadding(width);
}

describe('the Lab filters on a phone', () => {
  const pairedFrom = 23.75 * 16;

  it('reads the stack breakpoint and the drawn caret this test assumes', () => {
    assert.match(lab, /@media \(width < 23\.75em\)/u);
    // The platform arrow takes room beyond the padding, so the arithmetic holds only without it.
    assert.equal(declared(components, '.prl-select', 'appearance'), 'none');
  });

  for (const width of [pairedFrom, 390, 414]) {
    it(`fits each longest half-column option at ${width}px`, () => {
      const room = halfColumnTextRoom(width);
      for (const { text, needs } of longestHalfColumnOptions()) {
        assert.doesNotMatch(text, /^All /u, 'the widest option must exercise a real choice');
        assert.ok(room >= needs, `"${text}" needs ${needs}px and has ${room.toFixed(1)}px at ${width}`);
      }
    });
  }

  it('joins both caret halves edge to edge at enlarged phone text', () => {
    const narrow = withMedia(read('../../../packages/ui/src/styles/components.css'), '(width < 20em)');
    const positions = declared(narrow, '.prl-select-wrap > .prl-select', 'background-position');
    const offsets = [...positions.matchAll(/right (.*?) center/gu)].map((match) => px(match[1] ?? '', 360));
    const sizes = declared(components, '.prl-select', 'background-size');
    const tiles = [...sizes.matchAll(/var\(--[\w-]+\)/gu)].map((match) => px(match[0], 360));
    assert.deepEqual(
      offsets.map((offset) => offset - (offsets[1] ?? 0)),
      [tiles[0], 0],
    );
    assert.equal(tiles[0], tiles[1]);
  });

  it('control: the arithmetic is the one Chrome lays out', () => {
    // Measured in Chrome at 390: the select is 162px, with 1px borders and 8px/24px padding.
    assert.equal(selectPadding(390), 32);
    assert.equal(halfColumnTextRoom(390) + 2 + selectPadding(390), 162);
  });
});
