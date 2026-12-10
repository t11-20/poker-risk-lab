/**
 * Under a minute the phone glance's clock crowded its ring: a 32px ring with a 4px stroke leaves a
 * 24px hole, and "59s" measured 21.2px wide on a 14px line at 390x844, so its corners met the stroke.
 * The type floor rules out a smaller "s", so the small ring takes a stroke in proportion to its size.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { ruleValue } from './support/css-math.ts';

const read = (name: string): string =>
  readFileSync(new URL(`../src/styles/${name}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const css = read('components.css');
const tokens = read('tokens.css');
const ROOT = 16;
const GLYPHS = { width: 21.2, height: 14 } as const;

const rem = (name: string): number => {
  const value = new RegExp(`${name}:\\s*([\\d.]+)rem;`, 'u').exec(tokens)?.[1];
  assert.ok(value !== undefined, `${name} is not a rem token`);
  return Number(value) * ROOT;
};
const token = (value: string | undefined): number => {
  const name = /^var\((--prl-space-\d+)\)$/u.exec(value ?? '')?.[1];
  assert.ok(name !== undefined, `not a space token: ${String(value)}`);
  return rem(name);
};

/** The widest run of the glyphs' height that fits across the hole, centred. */
function chord(sheet: string): number {
  const glance = '.prl-hand-glance__now .prl-turn-timer';
  const size = token(ruleValue(sheet, glance, '--prl-turn-size'));
  const stroke = token(ruleValue(sheet, glance, '--prl-turn-stroke') ?? 'var(--prl-space-2)');
  const radius = size / 2 - stroke;
  return 2 * Math.sqrt(radius ** 2 - (GLYPHS.height / 2) ** 2);
}

it('keeps the glance ring at 2rem, the row the 360x640 sizer budget allows', () => {
  assert.equal(
    ruleValue(css, '.prl-hand-glance__now .prl-turn-timer', '--prl-turn-size'),
    'var(--prl-space-9)',
  );
});

it('leaves room across the hole for "59s" with a pixel either side', () => {
  assert.ok(chord(css) >= GLYPHS.width + 2, `chord ${chord(css).toFixed(1)}px`);
});

it('draws every ring with the stroke the property names, the seat’s 4px by default', () => {
  const mask = ruleValue(css, '.prl-turn-ring', 'mask-image') ?? '';
  assert.match(mask, /transparent calc\(100% - var\(--prl-turn-stroke, var\(--prl-space-2\)\)\)/u);
});

it('NEGATIVE CONTROL: the 4px stroke main drew leaves too narrow a chord', () => {
  const main = '.prl-hand-glance__now .prl-turn-timer { --prl-turn-size: var(--prl-space-9); }';
  assert.ok(chord(main) < GLYPHS.width, `chord ${chord(main).toFixed(1)}px`);
});
