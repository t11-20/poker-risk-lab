/**
 * The hand replay's layout, held as the rules that fixed it. Each figure is what Chrome measured on
 * `/review/hand-0042`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  atRuleBodies,
  declarationsOf,
  evaluateCss,
  ruleValue as value,
  withoutAtRules,
} from '../../../packages/ui/test/support/css-math.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const uncommented = (path: string): string => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const css = uncommented(join(HERE, '..', 'src', 'styles', 'review.css'));
const UI_STYLES = join(HERE, '..', '..', '..', 'packages', 'ui', 'src', 'styles');
const components = uncommented(join(UI_STYLES, 'components.css'));
const tokens = declarationsOf(withoutAtRules(uncommented(join(UI_STYLES, 'tokens.css'))), ':root');

/** Every selector in the sheet, at-rules included, so a rule inside a media query is not missed. */
const selectors = [...css.matchAll(/([^{}@;]+)\{/gu)].flatMap((match) =>
  (match[1] ?? '').split(',').map((part) => part.trim()),
);

/** A length in px at a 360px viewport and a 16px root, with `clamp(a, b, c)` read as `max(a, min(b, c))`. */
function px(length: string): number {
  const vars = new Map<string, string>();
  for (const [name, raw] of tokens) {
    vars.set(
      name,
      raw
        .replace(/clamp\(([^,()]+),([^,()]+),([^,()]+)\)/gu, 'max($1, min($2, $3))')
        .replace(/(\d*\.?\d+)rem/gu, '($1 * 16)')
        .replace(/(\d*\.?\d+)vw/gu, '($1 * 3.6)'),
    );
  }
  return evaluateCss(length, vars);
}

describe('the analysis under the replay', () => {
  it('is no wider than two Coach columns, on every step (REGRESSION)', () => {
    // 1,248px at 1440, with prose stopping near 680px. The step panels share the cap, so the box
    // does not change width as the reader steps from their own decision to an opponent's.
    for (const selector of ['.prl-replay > .prl-coach', '.prl-replay > .prl-panel']) {
      assert.equal(value(css, selector, 'max-inline-size'), 'calc(6 * var(--prl-space-16))', selector);
    }
  });

  it('lets a short section keep its own height (REGRESSION)', () => {
    // "Outs" held two lines and stretched to 400px beside "Stack context".
    assert.equal(value(components, '.prl-coach__grid', 'align-items'), 'start');
  });

  it('sizes the replay Coach title like its panels', () => {
    assert.equal(value(css, '.prl-replay .prl-coach__title', 'font-size'), 'var(--prl-type-heading)');
  });

  it('gives the replay Coach two columns at the wide layout', () => {
    const wide = atRuleBodies(css, '@media (min-width: 64em)');
    assert.equal(value(wide, '.prl-replay .prl-coach', 'grid-template-columns'), 'repeat(2, minmax(0, 1fr))');
    assert.equal(value(wide, '.prl-replay .prl-coach > *', 'grid-column'), '1 / -1');
    // The rule that puts the two boxes side by side; without it every child spans both columns.
    assert.match(
      wide,
      /\.prl-replay \.prl-coach > :is\(\.prl-assumptions, \.prl-uncertainty\) \{\s*grid-column: auto;/u,
    );
  });
});

describe('the replay table on a phone', () => {
  it('sets the table head tighter than the rules it overrides, at 360px (REGRESSION)', () => {
    // At 360x740 the table was 615px against 601px under the header and transport, and the reader's
    // own plate was cut off at 756px. Chrome measured 577px with these three rules.
    const phone = atRuleBodies(css, '@media (width < 37.5em)');
    const overrides = [
      { selector: '.prl-replay .prl-table', property: 'gap', base: value(components, '.prl-table', 'gap') },
      {
        selector: '.prl-replay .prl-table__heading',
        property: 'font-size',
        base: value(components, '.prl-table__heading', 'font-size'),
      },
      {
        selector: '.prl-replay .prl-table__spine',
        property: 'column-gap',
        // The second value of the `gap` shorthand.
        base: value(components, '.prl-table__spine', 'gap')?.split(' ')[1],
      },
    ];
    for (const { selector, property, base } of overrides) {
      const phoneValue = value(phone, selector, property);
      assert.ok(phoneValue !== undefined && base !== undefined, `${selector} ${property} has no rule`);
      assert.ok(px(phoneValue) < px(base), `${selector} ${property}: ${phoneValue} is not under ${base}`);
    }
  });
});

describe('the decision timeline', () => {
  it('aligns the markers to a shared column on narrow screens', () => {
    const phone = atRuleBodies(css, '@media (width < 37.5em)');
    assert.equal(value(phone, '.prl-timeline__markers', 'display'), 'grid');
    for (const selector of ['.prl-timeline__street', '.prl-timeline__markers', '.prl-timeline__marker']) {
      assert.equal(value(phone, selector, 'inline-size'), '100%', selector);
    }
  });

  it('keeps a wrapped marker\'s two lines off its borders (REGRESSION)', () => {
    // At 834 a wrapped "Disciplined Specialist / FOLD" was 50px tall with each line 1px from a border.
    const marker = '.prl-timeline__marker';
    assert.equal(value(css, marker, 'padding-block'), 'var(--prl-space-3)');
    assert.equal(value(css, marker, 'gap'), '0 var(--prl-space-3)', 'a row gap pushes the lines apart');
    assert.equal(value(css, marker, 'align-content'), 'center');
  });

  it('keeps the current marker level with its neighbours', () => {
    const current = '.prl-timeline__marker[aria-current="step"]';
    assert.ok(value(css, current, 'background-color'), 'the current step still needs a visible fill');
    assert.equal(value(css, current, 'transform'), undefined);
  });

  it('draws no rule across the marker list, which wraps (REGRESSION)', () => {
    // One `::before` at 50% of a wrapped list ran under the first preflop row at 1440 and beside
    // "You RAISE 500" at 390.
    const markers = selectors.filter((selector) => selector.includes('.prl-timeline__markers'));
    assert.ok(markers.length > 0, 'no marker-list rule found; a sweep of nothing is not a pass');
    assert.deepEqual(
      markers.filter((selector) => /::?(before|after)\b/u.test(selector)),
      [],
      'a pseudo-element on the marker list draws across its wrapped rows',
    );
  });
});
