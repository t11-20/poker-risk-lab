/**
 * Round-3 table and sizer rules. The figures come from `/play?state=decision` at 390, 834 and 1440.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { atRuleBodies, ruleValue as value } from './support/css-math.ts';

const css = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);

const PHONE = '@media (width < 37.5em)';

describe('the base list-item margin stays out of the table’s spaced lists', () => {
  it('leaves every meta chip and opponent plate on the row’s own alignment', () => {
    // `li + li` margins made the call chip 24px beside 20px chips, and one plate 2px low.
    for (const selector of ['.prl-table__meta > li', '.prl-table__opponents > li']) {
      assert.equal(value(css, selector, 'margin-block-end'), '0', selector);
    }
  });
});

describe('the size-button tip', () => {
  it('centres on the 44px preset row instead of floating from its top', () => {
    // The 24px tip shared y=474 with the row at 1440, 10px above the pills' centre line.
    assert.equal(value(css, '.prl-sizer__presets', 'align-items'), 'center');
  });

  it('uses the narrower phone spacing that keeps it on the preset row', () => {
    // At 390 the row had 290px and the tip fell alone onto a second 24px line.
    const phone = atRuleBodies(css, PHONE);
    assert.equal(value(phone, '.prl-sizer__presets', '--prl-preset-column-gap'), 'var(--prl-space-2)');
    assert.equal(value(phone, '.prl-sizer__presets', '--prl-preset-row-gap'), 'var(--prl-space-2)');
    assert.equal(value(phone, '.prl-sizer__presets .prl-preset', 'padding-inline'), 'var(--prl-space-3)');
  });

  it('limits the selected mark’s overhang to the gap and scales it down with the phone padding', () => {
    const mark = '.prl-preset__mark';
    const presets = '.prl-sizer__presets';
    assert.equal(value(css, presets, '--prl-preset-row-gap'), 'var(--prl-space-3)');
    assert.equal(value(css, presets, '--prl-preset-column-gap'), 'calc(var(--prl-preset-mark-size) / 2)');
    assert.equal(value(css, presets, 'gap'), 'var(--prl-preset-row-gap) var(--prl-preset-column-gap)');
    assert.equal(value(css, mark, 'inset-block-start'), 'calc(-1 * var(--prl-preset-row-gap))');
    assert.equal(value(css, mark, 'inset-inline-end'), 'calc(-1 * var(--prl-preset-column-gap))');
    assert.equal(value(css, presets, '--prl-preset-mark-size'), 'var(--prl-space-6)');
    assert.equal(value(atRuleBodies(css, PHONE), presets, '--prl-preset-mark-size'), 'var(--prl-space-5)');
  });
});

describe('the phone glance’s clock', () => {
  it('keeps the 32px ring, because the countdown never paints more than two digits and a unit', () => {
    // '239' measured 20.6px in the 24px hole of the 32px ring; minutes ('4m') replaced three digits.
    assert.equal(
      value(css, '.prl-hand-glance__now .prl-turn-timer', '--prl-turn-size'),
      'var(--prl-space-9)',
    );
    assert.doesNotMatch(
      css,
      /data-digits/u,
      'a three-digit branch is back, and with it a figure without a unit',
    );
  });
});
