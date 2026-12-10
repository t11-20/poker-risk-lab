/**
 * On a phone decision the latest action was printed twice, one above the other: the street line
 * ("Preflop  Disciplined Specialist folded") and the band's glance beside the clock (390x844). Where the
 * glance carries it, the street line leaves the screen but stays for a screen reader, since the glance
 * copy is `aria-hidden`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { atRuleBodies, ruleValue, withoutAtRules } from '../../../packages/ui/test/support/css-math.ts';

const css = readFileSync(new URL('../src/styles/play.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);
const live = readFileSync(new URL('../src/app/play/LiveTable.tsx', import.meta.url), 'utf8');
const STREET = '.prl-play__decision:has(.prl-hand-glance__latest) > .prl-play__street';

const hidesForSight = (sheet: string): boolean =>
  ruleValue(sheet, STREET, 'position') === 'absolute' &&
  ruleValue(sheet, STREET, 'clip-path') === 'inset(50%)' &&
  ruleValue(sheet, STREET, 'width') === '1px' &&
  ruleValue(sheet, STREET, 'overflow') === 'hidden';

it('takes the street line off the screen where the glance shows the latest action', () => {
  assert.ok(hidesForSight(atRuleBodies(css, '@container prl-play-column (width < 46rem)')));
});

it('keeps it on screen from 46rem, where there is no glance', () => {
  assert.equal(ruleValue(withoutAtRules(css), STREET, 'position'), undefined);
});

/** A visually hidden line is a 1px box, so the follow must not keep or drop it as if it were drawn. */
const followIgnoresIt = (source: string): boolean =>
  /const shown = glance\?\.querySelector\('\.prl-hand-glance__latest'\) == null \|\| !drawn;/u.test(source) &&
  /const street = shown \? band\.querySelector<HTMLElement>\('\.prl-play__street'\) : null;/u.test(source);

it('has the sizer follow treat the hidden line as absent', () => {
  assert.ok(followIgnoresIt(live), 'stuckRowScroll measures a street line that is not drawn');
});

it('NEGATIVE CONTROL: main, which drew both and measured the line, fails both predicates', () => {
  assert.equal(hidesForSight('.prl-play__street { margin: 0; }'), false);
  const old = `  const street = band.querySelector<HTMLElement>('.prl-play__street');`;
  assert.equal(followIgnoresIt(old), false);
});
