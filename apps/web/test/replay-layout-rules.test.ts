/**
 * The hand replay's layout, held as the rules that fixed it. Each figure is what Chrome measured on
 * `/review/hand-0042`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'styles');
const css = readFileSync(join(STYLES, 'review.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

/** Every selector in the sheet, at-rules included, so a rule inside a media query is not missed. */
const selectors = [...css.matchAll(/([^{}@;]+)\{/gu)].flatMap((match) =>
  (match[1] ?? '').split(',').map((part) => part.trim()),
);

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
