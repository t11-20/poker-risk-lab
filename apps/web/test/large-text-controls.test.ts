/**
 * At 200% text the buttons, the onboarding step keys and the header pills stayed 44px round a 42-48px line,
 * while fields beside them grew with their block padding. These hold every control to the fields' rule.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { declarationsOf, evaluateCss, withMedia } from '../../../packages/ui/test/support/css-math.ts';

const raw = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const read = (path: string, ...conditions: readonly string[]): string => withMedia(raw(path), ...conditions);

const components = read('../../../packages/ui/src/styles/components.css');
const tokens = read('../../../packages/ui/src/styles/tokens.css');
const learn = read('../src/styles/learn.css');
/** The bar from 20em: every width at 100% text, and 640px and up at 200%. */
const navFrom20em = read('../src/styles/nav.css', '(min-width: 20em)');
const oneRowNav = read(
  '../src/styles/nav.css',
  '(min-width: 20em)',
  '(22.5em <= width < 25.75em), (min-width: 53.75em)',
);
const narrowNav = read('../src/styles/nav.css', '(width < 20em)');

/** The root tokens with rem resolved against `root` px, so a length comes out in px. */
function tokensAt(root: number, bar = navFrom20em): Map<string, string> {
  const found = new Map([...declarationsOf(tokens, ':root'), ...declarationsOf(bar, ':root')]);
  return new Map(
    [...found].map(([name, value]) => [
      name,
      value.replace(/(\d*\.?\d+)rem/gu, (_, n: string) => String(Number(n) * root)),
    ]),
  );
}

const px = (expression: string, root: number, bar = navFrom20em): number =>
  evaluateCss(expression, tokensAt(root, bar));

/** A one-line `.prl-btn`: its line box, its block padding and its 1px edges. */
function buttonHeight(root: number): number {
  const button = declarationsOf(components, '.prl-btn');
  const line = `calc(${button.get('font-size')} * ${button.get('line-height')})`;
  return px(`calc(${line} + 2 * ${button.get('padding-block')} + 2px)`, root);
}

describe('a control at 200% text', () => {
  it('a button grows with its text, as a field does, and is unchanged at 100%', () => {
    assert.equal(declarationsOf(components, '.prl-btn').get('padding-block'), 'var(--prl-space-3)');
    assert.ok(buttonHeight(16) < 44, `a one-line button is ${buttonHeight(16)}px of content at 100%`);
    assert.ok(buttonHeight(32) > 60, `a one-line button is ${buttonHeight(32)}px at 200%`);
  });

  for (const selector of ['.prl-learn-onboarding__step-btn', '.prl-learn-glossary__jump-link']) {
    it(`${selector} has block padding round its digits`, () => {
      assert.equal(declarationsOf(learn, selector).get('padding'), 'var(--prl-space-3)');
    });
  }

  it('lets the padded onboarding keys wrap instead of widening the page', () => {
    assert.equal(declarationsOf(learn, '.prl-learn-onboarding__steps').get('flex-wrap'), 'wrap');
  });

  it('a header pill is 44px at 100% and as tall as a one-line button at 200%', () => {
    assert.equal(px('var(--prl-pill-h)', 16), 44);
    assert.equal(px('var(--prl-pill-h)', 32).toFixed(1), buttonHeight(32).toFixed(1));
  });

  it('a header pill stays 44px below 20em, where the bar wraps and a taller pill costs a row', () => {
    assert.equal(px('var(--prl-pill-h)', 32, narrowNav), 44);
  });
});

describe('scroll padding follows the sticky header at large text sizes', () => {
  for (const [rows, bar] of [
    [1, oneRowNav],
    [2, navFrom20em],
  ] as const) {
    it(`counts the grown pills in the ${rows}-row header and its scroll padding`, () => {
      const root = 32;
      const expectedHeight =
        rows * buttonHeight(root) +
        2 * px('var(--prl-pillbar-pad-block)', root, bar) +
        (rows - 1) * px('var(--prl-space-4)', root, bar);
      assert.equal(px('var(--prl-pillbar-h)', root, bar).toFixed(1), expectedHeight.toFixed(1));
      const scrollPad = declarationsOf(bar, ':root').get('scroll-padding-block-start');
      assert.ok(scrollPad);
      assert.equal(
        px(scrollPad, root, bar).toFixed(1),
        (expectedHeight + px('var(--prl-space-6)', root, bar)).toFixed(1),
      );
    });
  }

  for (const [root, wrappedHeight] of [
    [32, 225],
    [40, 251.5],
    [48, 283.6],
  ] as const) {
    it(`clears the fully wrapped header at a ${root}px root size below 20em`, () => {
      const scrollPad = declarationsOf(narrowNav, ':root').get('scroll-padding-block-start');
      assert.ok(scrollPad);
      assert.ok(px(scrollPad, root, narrowNav) >= wrappedHeight);
    });
  }
});
