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
const supportsStickyBudget = '@supports (opacity: sign(1px - 1svh))';
const budgetNav = read('../src/styles/nav.css', '(min-width: 20em)', supportsStickyBudget);
const compactBudgetNav = read('../src/styles/nav.css', '(width < 20em)', supportsStickyBudget);
const wrappedBudgetNav = read(
  '../src/styles/nav.css',
  '(width < 20em)',
  '(width < 11.25em)',
  supportsStickyBudget,
);
const editor = read('../src/styles/spot-editor.css', '(min-width: 20em)');
const editorRoot = ':root:has(.prl-spot-editor__glance)';
const wideBalance = ':root:has(.prl-shell__header[data-wide-balance])';
const longBalance = ':root:has(.prl-shell__header[data-long-balance])';
const offlineUnits =
  ':root:has(.prl-shell__header .prl-shell__units):not(:has(.prl-shell__header .prl-units__toggle))';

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

function viewportLengths(
  root: number,
  bar: string,
  { width = 360, small, large = small }: { width?: number; small: number; large?: number },
  selector = ':root',
): Map<string, string> {
  const axis = { vw: width, svh: small, lvh: large };
  const lengths = tokensAt(root, bar, selector);
  for (const [variable, value] of lengths) {
    lengths.set(
      variable,
      value.replace(/(\d+)(vw|svh|lvh)/gu, (_, n: string, unit: keyof typeof axis) =>
        String((axis[unit] * Number(n)) / 100),
      ),
    );
  }
  return lengths;
}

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

describe('the header’s circular controls at large text', () => {
  it('caps the units disclosure glyph inside its circle', () => {
    assert.equal(
      declarationsOf(narrowNav, '.prl-pillbar .prl-units__toggle').get('font-size'),
      'min(var(--prl-type-body), var(--prl-pill-h) * 0.45)',
    );
  });

  it('caps the menu bars inside their circle', () => {
    const bars = declarationsOf(narrowNav, '.prl-nav-trigger__bars');
    assert.equal(bars.get('width'), 'min(var(--prl-space-6), var(--prl-pill-h) * 0.45)');
    assert.equal(bars.get('height'), 'min(var(--prl-space-4), var(--prl-pill-h) * 0.25)');
  });

  it('keeps both circles at the 44px target floor', () => {
    const toggle = declarationsOf(narrowNav, '.prl-pillbar .prl-units__toggle');
    assert.equal(toggle.get('width'), 'var(--prl-pill-h)');
    assert.equal(toggle.get('height'), 'var(--prl-pill-h)');
    const narrowestNav = read('../src/styles/nav.css', '(width < 20em)', '(width < 25.75em)');
    const trigger = declarationsOf(narrowestNav, '.prl-nav-trigger');
    assert.equal(trigger.get('inline-size'), 'var(--prl-pill-h)');
    assert.equal(px('var(--prl-pill-h)', 48, narrowNav), 44);
  });
});

describe('a long balance at 300% text on a phone', () => {
  it('stacks its word under the figure instead of widening the page', () => {
    const value = declarationsOf(narrowNav, '.prl-pillbar .prl-units__value');
    assert.equal(value.get('grid-auto-flow'), 'var(--prl-balance-flow, column)');
    assert.equal(value.get('justify-items'), 'center');
    assert.equal(declarationsOf(wrappedNav, longBalance).get('--prl-balance-flow'), 'row');
    const shortPhone = read('../src/styles/nav.css', '(width < 20em)', '(width < 8em)');
    assert.equal(declarationsOf(shortPhone, wideBalance).get('--prl-balance-flow'), 'row');
  });
});

describe('scroll padding follows the sticky header at large text sizes', () => {
  it('places the compact controls with the row decisions used to reserve their height', () => {
    const tools = declarationsOf(compactBudgetNav, '.prl-shell__header-tools');
    const units = declarationsOf(compactBudgetNav, '.prl-shell__units');
    assert.equal(tools.get('display'), 'grid');
    assert.equal(units.get('display'), 'grid');
    assert.equal(tools.get('column-gap'), 'calc((1 - var(--prl-menu-wrap)) * var(--prl-pill-gap))');
    assert.equal(
      units.get('column-gap'),
      'calc((1 - var(--prl-disclosure-wrap)) * var(--prl-disclosure-gap))',
    );
    assert.equal(
      declarationsOf(compactBudgetNav, '.prl-shell__header-tools .prl-nav-trigger').get('grid-area'),
      'calc(1 + var(--prl-menu-wrap)) / calc(2 - var(--prl-menu-wrap))',
    );
    assert.equal(
      declarationsOf(compactBudgetNav, '.prl-shell__units .prl-units__toggle').get('grid-area'),
      'calc(1 + var(--prl-disclosure-wrap)) / calc(2 - var(--prl-disclosure-wrap))',
    );
  });

  it('reserves the offline label lines without allocating space for a toggle', () => {
    const rules = declarationsOf(narrowNav, offlineUnits);
    assert.equal(rules.get('--prl-disclosure-gap'), '0px');
    assert.equal(rules.get('--prl-disclosure-control-w'), '0px');
    for (const [root, width, menuWrap, labelWrap, height] of [
      [40, 320, 1, 0, 189.25],
      [40, 360, 0, 0, 125.25],
      [48, 320, 1, 1, 268.4],
      [48, 342, 1, 0, 217.7],
      [48, 360, 1, 0, 217.7],
    ] as const) {
      const at = viewportLengths(root, compactBudgetNav, { width, small: 1100 }, offlineUnits);
      assert.equal(evaluateCss('var(--prl-disclosure-w)', at), evaluateCss('var(--prl-balance-w)', at));
      assert.equal(evaluateCss('var(--prl-menu-wrap)', at), menuWrap);
      assert.equal(evaluateCss('var(--prl-disclosure-wrap)', at), labelWrap);
      assert.equal(evaluateCss('var(--prl-pillbar-h)', at).toFixed(2), height.toFixed(2));
    }
  });

  it('allows for the 52.5px baseline-aligned units row measured at a 44px root', () => {
    assert.equal(
      declarationsOf(narrowNav, '.prl-pillbar .prl-units__value').get('min-height'),
      'var(--prl-balance-h)',
    );
    const at = viewportLengths(44, compactBudgetNav, { width: 503, small: 1100 });
    assert.ok(evaluateCss('var(--prl-pillbar-h)', at) >= 141.46875);
  });

  for (const [root, bar, height, gap] of [
    [16, budgetNav, 77, 16],
    [32, compactBudgetNav, 109, 32],
    [32, budgetNav, 132.6, 32],
  ] as const) {
    it(`reserves ${height}px for the measured one-row header at a ${root}px root size`, () => {
      const at = viewportLengths(root, bar, { width: 414, small: 1000 });
      assert.equal(evaluateCss('var(--prl-pillbar-h)', at).toFixed(1), height.toFixed(1));
      const scrollPad = declarationsOf(bar, ':root').get('scroll-padding-block-start');
      assert.ok(scrollPad);
      assert.equal(evaluateCss(scrollPad, at).toFixed(1), (height + gap).toFixed(1));
    });
  }

  for (const [width, root, menuWrap, disclosureWrap, height] of [
    [340, 32, 1, 0, 169],
    [390, 40, 1, 0, 193.5],
    [414, 40, 0, 0, 129.5],
    [360, 48, 1, 1, 272.6],
    [480, 48, 0, 0, 154.6],
  ] as const) {
    it(`reserves only the rows used at ${width}px with a ${root}px root size`, () => {
      const at = viewportLengths(root, compactBudgetNav, { width, small: 1000 });
      assert.equal(evaluateCss('var(--prl-pillbar-h)', at).toFixed(1), height.toFixed(1));
      assert.equal(evaluateCss('var(--prl-menu-wrap)', at), menuWrap);
      assert.equal(evaluateCss('var(--prl-disclosure-wrap)', at), disclosureWrap);
    });
  }

  it('includes both lines of a stacked long balance and only the controls that move down', () => {
    const at = (width: number) => viewportLengths(48, wrappedBudgetNav, { width, small: 1400 }, longBalance);
    assert.equal(evaluateCss('var(--prl-pillbar-h)', at(320)).toFixed(1), '334.3');
    assert.equal(evaluateCss('var(--prl-pillbar-h)', at(414)).toFixed(1), '216.3');
  });

  for (const width of [360, 376] as const) {
    it(`moves the menu down for a six-figure balance at ${width}px with 200% text`, () => {
      const at = viewportLengths(32, compactBudgetNav, { width, small: 1000 }, longBalance);
      assert.equal(evaluateCss('var(--prl-balance-w)', at), 194);
      assert.equal(evaluateCss('var(--prl-menu-wrap)', at), 1);
      assert.equal(evaluateCss('var(--prl-disclosure-wrap)', at), 0);
      assert.equal(evaluateCss('var(--prl-pillbar-h)', at), 169);
    });
  }

  it('gives a long balance room for one row at 320px with default text', () => {
    const bar = read('../src/styles/nav.css', '(min-width: 20em)', '(20em <= width < 22.5em)');
    assert.equal(px('var(--prl-pillbar-h)', 16, bar, longBalance), 77);
    assert.equal(
      declarationsOf(bar, '.prl-shell__header[data-long-balance] .prl-pillbar .prl-units__value').get(
        'padding-inline',
      ),
      'var(--prl-space-4)',
    );
  });
});

describe('a short viewport releases oversized sticky bars', () => {
  it('releases the compact header when CSS cannot compare its height with the viewport', () => {
    const at = viewportLengths(32, narrowNav, { width: 360, small: 640, large: 640 });
    const height = evaluateCss('var(--prl-pillbar-h)', at);
    assert.equal(evaluateCss('var(--prl-header-sticks)', at), 0);
    assert.equal(evaluateCss('var(--prl-sticky-header-h)', at), 0);
    assert.ok(evaluateCss('var(--prl-header-inset)', at) < -height);
    assert.equal(evaluateCss('var(--prl-scroll-pad-start)', at), 32);
  });

  it('keeps a 77px header at exactly a quarter of the small viewport and releases it just below', () => {
    assert.equal(
      declarationsOf(budgetNav, '.prl-shell__header').get('inset-block-start'),
      'var(--prl-header-inset)',
    );
    const at = (small: number) => viewportLengths(16, budgetNav, { small, large: 360 });
    assert.equal(evaluateCss('var(--prl-header-inset)', at(308)), 0);
    const reduced = at(307);
    assert.ok(evaluateCss('var(--prl-header-inset)', reduced) < -77);
    assert.equal(evaluateCss('var(--prl-scroll-pad-start)', reduced), 16);
  });

  it('keeps the 77px row sticky at a landscape height of 231px, leaving room for browser bars', () => {
    const bar = read(
      '../src/styles/nav.css',
      '(min-width: 20em)',
      supportsStickyBudget,
      '(orientation: landscape)',
    );
    const at = (small: number) => viewportLengths(16, bar, { width: 640, small });
    assert.equal(evaluateCss('var(--prl-sticky-header-h)', at(240)), 77);
    assert.equal(evaluateCss('var(--prl-sticky-header-h)', at(231)), 77);
    assert.equal(evaluateCss('var(--prl-sticky-header-h)', at(230)), 0);
    assert.equal(evaluateCss('var(--prl-sticky-header-h)', viewportLengths(32, bar, { small: 500 })), 0);

    const oneRowAt125Percent = viewportLengths(20, bar, { width: 640, small: 264 });
    assert.equal(evaluateCss('var(--prl-pillbar-h)', oneRowAt125Percent), 85);
    assert.equal(evaluateCss('var(--prl-sticky-header-h)', oneRowAt125Percent), 0);
  });

  it('releases the wrapped 300% phone header on a short viewport and keeps it on a tall one', () => {
    const at = (small: number) => viewportLengths(48, wrappedBudgetNav, { small });
    assert.equal(evaluateCss('var(--prl-sticky-header-h)', at(640)), 0);
    assert.equal(evaluateCss('var(--prl-scroll-pad-start)', at(640)), 48);
    assert.equal(evaluateCss('var(--prl-sticky-header-h)', at(1091)).toFixed(1), '272.6');
    assert.equal(evaluateCss('var(--prl-sticky-header-h)', at(1090)), 0);
  });

  it('moves the spot glance off-screen and removes its clearance and the pending pill offset', () => {
    const glance = declarationsOf(editor, '.prl-spot-editor__glance').get('inset-block-start');
    const padding = declarationsOf(editor, editorRoot).get('scroll-padding-block-start');
    const pending = declarationsOf(budgetNav, '.prl-pending').get('inset-block-start');
    assert.ok(glance && padding && pending);

    const at = (small: number): number[] => {
      const lengths = viewportLengths(48, budgetNav, { small });
      // The editor supplies its measured height when mounted. Its CSS fallback uses the same multiplier.
      const measured = padding.replace(
        'var(--prl-spot-glance-h, calc(var(--prl-target-min) + 2 * var(--prl-space-2) + 1px))',
        '152px',
      );
      return [glance, measured, pending].map((value) => evaluateCss(value, lengths));
    };
    const [shortGlance, shortPadding, shortPending] = at(700);
    assert.ok(shortGlance !== undefined && shortGlance < -152);
    assert.equal(shortPadding, 48);
    assert.equal(shortPending, 18);
    assert.deepEqual(
      at(1200).map((value) => value.toFixed(1)),
      ['197.4', '397.4', '215.4'],
    );
  });
});
