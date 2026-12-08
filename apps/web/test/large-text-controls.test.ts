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
const navFrom20em = read('../src/styles/nav.css', '(min-width: 20em)');
const narrowNav = read('../src/styles/nav.css', '(width < 20em)');
const wrappedNav = read('../src/styles/nav.css', '(width < 20em)', '(width < 11.25em)');
const longBalance = ':root:has(.prl-shell__header[data-long-balance])';

/** The root tokens with rem resolved against `root` px, so a length comes out in px. */
function tokensAt(root: number, bar: string, selector: string): Map<string, string> {
  const found = new Map([...declarationsOf(tokens, ':root'), ...declarationsOf(bar, ':root', selector)]);
  return new Map(
    [...found].map(([name, value]) => [
      name,
      value.replace(/(\d*\.?\d+)rem/gu, (_, n: string) => String(Number(n) * root)),
    ]),
  );
}

const px = (expression: string, root: number, bar = navFrom20em, selector = ':root'): number =>
  evaluateCss(expression, tokensAt(root, bar, selector));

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

  it('a header pill stays 44px below 20em so the phone controls fit a single row at 200%', () => {
    assert.equal(px('var(--prl-pill-h)', 32, narrowNav), 44);
  });
});

describe('scroll padding follows the sticky header at large text sizes', () => {
  for (const [root, bar, height, gap] of [
    [16, navFrom20em, 77, 16],
    [32, narrowNav, 109, 32],
    [32, navFrom20em, 132.6, 32],
  ] as const) {
    it(`reserves ${height}px for the measured one-row header at a ${root}px root size`, () => {
      assert.equal(px('var(--prl-pillbar-h)', root, bar).toFixed(1), height.toFixed(1));
      const scrollPad = declarationsOf(bar, ':root').get('scroll-padding-block-start');
      assert.ok(scrollPad);
      assert.equal(px(scrollPad, root, bar).toFixed(1), (height + gap).toFixed(1));
    });
  }

  for (const [root, wrappedHeight] of [
    [40, 192.5],
    [48, 271.59375],
  ] as const) {
    it(`clears the wrapped 360px header at a ${root}px root size`, () => {
      assert.ok(px('var(--prl-pillbar-h)', root, wrappedNav) >= wrappedHeight);
    });
  }

  it('keeps space for a long balance to wrap at 360px with 200% text', () => {
    const bar = read('../src/styles/nav.css', '(width < 20em)', '(11.25em <= width < 13.125em)');
    assert.ok(px('var(--prl-pillbar-h)', 32, bar, longBalance) >= 217);
  });

  it('keeps space for a long balance to wrap at 320px with default text', () => {
    const bar = read('../src/styles/nav.css', '(min-width: 20em)', '(20em <= width < 22.5em)');
    assert.equal(px('var(--prl-pillbar-h)', 16, bar, longBalance), 129);
  });
});
