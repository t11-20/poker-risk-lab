/**
 * The play screen's action row and Coach rail, held as the rules that fixed them. Each figure is what
 * Chrome measured on `/play?state=decision`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { atRuleBodies, declarationsOf, withoutAtRules } from '../../../packages/ui/test/support/css-math.ts';

const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'styles');
const css = readFileSync(join(STYLES, 'play.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

/** What the rules outside any at-rule set `property` to for `selector`, the last one winning. */
const value = (sheet: string, selector: string, property: string): string | undefined =>
  declarationsOf(withoutAtRules(sheet), selector).get(property);

const NARROW_COLUMN = '@container prl-play-column (width < 46rem)';

describe('the sticky action row on a phone', () => {
  it('sizes each button on its label, so Fold, Call and Raise share one row when the words fit', () => {
    // The 8rem basis wrapped Raise onto a second row: a 169px sticky row at 390.
    assert.equal(
      value(atRuleBodies(css, NARROW_COLUMN), '.prl-play .prl-action-btn', 'flex'),
      '1 1 max-content',
    );
  });
});

describe('the Coach rail from 900px', () => {
  const RAIL = '@media (min-width: 56.25em)';

  const REPORT_RAIL = '.prl-play__coach:has(> .prl-play__coach-body > .prl-coach)';

  it('frames the scroller that holds the report, so a clipped rail still has a bottom edge', () => {
    // The border was on the card inside the scroller, so at 1440x900 the rail ended mid-sentence.
    const rail = atRuleBodies(css, RAIL);
    assert.equal(value(rail, '.prl-play__coach', 'overflow-y'), 'auto');
    assert.equal(value(rail, REPORT_RAIL, 'border'), '1px solid var(--prl-line)');
    assert.equal(value(rail, REPORT_RAIL, 'scrollbar-gutter'), 'stable');
    // The card is the body's child, not the rail's, so a `> .prl-coach` rule would match nothing.
    assert.equal(value(rail, '.prl-play__coach-body > .prl-coach', 'border'), '0');
  });

  it('leaves the skeleton and the empty states unframed, which would put their text on the frame', () => {
    assert.equal(value(atRuleBodies(css, RAIL), '.prl-play__coach', 'border'), undefined);
  });
});
