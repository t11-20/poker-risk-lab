/**
 * Table layout rules, each pinned to the measurement that made it a defect.
 * The figures are what Chrome reported on `/play?state=decision` and `/play?state=complete`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { atRuleBodies, ruleValue as value } from './support/css-math.ts';

const strip = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '');
const css = strip(readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8'));

const NARROW = '@media (width < 20em)';
const LANDSCAPE = '@container prl-table (min-width: 42rem)';

describe('the viewer plate', () => {
  it('has the opponents 9rem floor as a length, not 100% of an auto track sized by the disc', () => {
    // `min(100%, 9rem)` resolved against the disc's track: "You" was a 53x82px tower beside 144px plates.
    assert.equal(
      value(css, '.prl-seat--self .prl-seat__plate', 'min-inline-size'),
      'calc(var(--prl-space-16) - var(--prl-space-6))',
    );
  });

  it('keeps the shrinking floor below 20em, where 9rem ran 43px past a 360px window at 200% text', () => {
    assert.equal(
      value(atRuleBodies(css, NARROW), '.prl-seat--self .prl-seat__plate', 'min-inline-size'),
      'min(100%, calc(var(--prl-space-16) - var(--prl-space-6)))',
    );
  });
});

describe('the landscape field', () => {
  it('spaces the seat rows wider than the 12px between a disc and its own plate', () => {
    // At 8px a side seat's disc sat 12px under the plate above and 12px over its own.
    assert.equal(value(atRuleBodies(css, LANDSCAPE), '.prl-table__field', 'row-gap'), 'var(--prl-space-9)');
    assert.equal(value(css, '.prl-seat', 'gap'), 'var(--prl-space-5)');
  });
});

describe('the bet chip', () => {
  it('stays under the pot at every width, never beside the board in front of seats that did not bet', () => {
    assert.equal(
      value(css, '.prl-table__centre', 'grid-template-areas'),
      '"pot pot pot" "bet bet bet" "board board board"',
    );
    // From 42rem it was "bet board .", which put "Bet 35" in front of folded seats 2 and 3.
    assert.equal(value(atRuleBodies(css, LANDSCAPE), '.prl-table__centre', 'grid-template-areas'), undefined);
  });
});

describe('the hand-end centre', () => {
  it('draws a pot with side pots as a rounded card, not a pill whose ends crowd the side-pot row', () => {
    const pot = '.prl-table__centre .prl-pot:has(.prl-pot__sides)';
    assert.equal(value(css, pot, 'border-radius'), 'var(--prl-radius-3)');
    assert.equal(value(css, '.prl-table__centre .prl-pot', 'border-radius'), 'var(--prl-radius-pill)');
  });

  it('clears a lifted highlighted card from the pot, which the lift met exactly (770 = 770 at 1440)', () => {
    const lift = value(css, '.prl-card--highlighted', 'translate');
    assert.equal(lift, '0 calc(var(--prl-space-3) * -1)');
    assert.equal(value(css, '.prl-table__centre', 'gap'), 'var(--prl-space-3)');
    // The board's own margin is the clearance: the centre's gap is wholly spent by the lift.
    assert.equal(value(css, '.prl-table__board', 'margin-block-start'), 'var(--prl-space-3)');
  });
});

it('leaves clearance for a lifted card on a wrapped card row', () => {
  const lift = value(css, '.prl-card--highlighted', 'translate');
  const liftToken = /^0 calc\((var\(--prl-space-\d+\)) \* -1\)$/u.exec(lift ?? '')?.[1];
  assert.ok(liftToken);

  const row = '.prl-card-row__cards';
  const gap = value(css, row, 'gap');
  assert.equal(gap, 'var(--prl-space-2)');
  assert.equal(
    value(css, `${row}:has(> .prl-card--highlighted)`, 'row-gap'),
    `max(${gap}, calc(${liftToken} + var(--prl-space-1)))`,
  );
});

describe('the bet-size slider', () => {
  it('gives the slider and the number field a line of their own, so the slider takes the free width', () => {
    // On a shared line with the min/max text the slider was 151px in a 615px sizer at 1440.
    assert.equal(value(css, '.prl-sizer__controls', 'flex'), '1 1 100%');
    // Still wrapping, or a phone's number field joins the slider's line and the slider drops to 128px.
    assert.equal(value(css, '.prl-sizer__controls', 'flex-wrap'), 'wrap');
    assert.equal(value(css, '.prl-sizer__slider', 'flex'), '1 1 var(--prl-space-15)');
  });
});
