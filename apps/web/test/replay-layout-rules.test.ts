/**
 * The hand replay's layout, held as the rules that fixed it. Each figure is what Chrome measured on
 * `/review/hand-0042`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { atRuleBodies, declarationsOf, withoutAtRules } from '../../../packages/ui/test/support/css-math.ts';

const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'styles');
const css = readFileSync(join(STYLES, 'review.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

/** What the rules outside any at-rule set `property` to for `selector`, the last one winning. */
const value = (sheet: string, selector: string, property: string): string | undefined =>
  declarationsOf(withoutAtRules(sheet), selector).get(property);

/** Every selector in the sheet, at-rules included, so a rule inside a media query is not missed. */
const selectors = [...css.matchAll(/([^{}@;]+)\{/gu)].flatMap((match) =>
  (match[1] ?? '').split(',').map((part) => part.trim()),
);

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
    assert.equal(value(css, '.prl-replay .prl-coach__grid', 'align-items'), 'start');
  });
});

describe('a past turn on the replay table', () => {
  it('drops the caution rim of a live prompt from the plate that was to act (REGRESSION)', () => {
    // The live table's caution rim made a decision already taken look like one waiting for input.
    assert.equal(
      value(css, '.prl-table--history .prl-seat.prl-seat--to-act .prl-seat__plate', 'border-color'),
      'var(--prl-line)',
    );
    assert.equal(
      value(
        css,
        '.prl-table--history .prl-seat.prl-seat--self.prl-seat--to-act .prl-seat__plate',
        'border-color',
      ),
      'var(--prl-line-strong)',
    );
  });
});

describe('the replay table on a phone', () => {
  it('compacts the table head so a three-seat table fits under the sticky bars (REGRESSION)', () => {
    // At 360x740 the table was 615px against 601px under the header and transport, and the reader's
    // own plate was cut off at 756px. These three rules bring it to 577px.
    const phone = atRuleBodies(css, '@media (width < 37.5em)');
    assert.equal(value(phone, '.prl-replay .prl-table', 'gap'), 'var(--prl-space-4)');
    assert.equal(value(phone, '.prl-replay .prl-table__heading', 'font-size'), 'var(--prl-type-heading)');
    assert.equal(value(phone, '.prl-replay .prl-table__spine', 'column-gap'), 'var(--prl-space-4)');
  });
});

describe('the decision timeline', () => {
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
