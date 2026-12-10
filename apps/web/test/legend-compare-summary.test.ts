/**
 * `/legends/compare` stacks its columns whenever they do not fit one row, and the action shares it
 * exists to compare then sat 1,240 to 1,740px apart. A summary above the columns puts one row per
 * style on a single fixed action order, and it is shown exactly when the columns wrap.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { compareSummaryRows } from '../src/lib/compare-summary.ts';

const PAGE = readFileSync(new URL('../src/app/legends/compare/page.tsx', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/styles/legends.css', import.meta.url), 'utf8');

const entry = (
  profileId: string,
  modalAction: string,
  actionDistribution: readonly { action: string; probability: number }[],
) => ({ profileId, modalAction, actionDistribution, disclosure: { archetypeName: `Name of ${profileId}` } });

describe('compareSummaryRows', () => {
  it('gives one row per style, in the order the columns are drawn', () => {
    const rows = compareSummaryRows([
      entry('b', 'call', [{ action: 'call', probability: 1 }]),
      entry('a', 'fold', [{ action: 'fold', probability: 1 }]),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.profileId, row.name]),
      [
        ['b', 'Name of b'],
        ['a', 'Name of a'],
      ],
    );
  });

  it('orders every row fold, check, call, bet, raise, whatever order the style listed them in', () => {
    const rows = compareSummaryRows([
      entry('x', 'raise to 520', [
        { action: 'raise to 520', probability: 0.45 },
        { action: 'call', probability: 0.3 },
        { action: 'fold', probability: 0.25 },
      ]),
      entry('y', 'fold', [
        { action: 'fold', probability: 0.45 },
        { action: 'call', probability: 0.325 },
        { action: 'raise to 600', probability: 0.225 },
      ]),
      entry('z', 'check', [
        { action: 'bet 90', probability: 0.5 },
        { action: 'shove', probability: 0.1 },
        { action: 'check', probability: 0.4 },
      ]),
    ]);
    assert.deepEqual(
      rows.map((row) => row.shares.map((share) => share.action)),
      [
        ['fold', 'call', 'raise to 520'],
        ['fold', 'call', 'raise to 600'],
        ['check', 'bet 90', 'shove'],
      ],
    );
  });

  it('keeps every share as given, never renormalised or dropped', () => {
    const [row] = compareSummaryRows([
      entry('x', 'call', [
        { action: 'call', probability: 0.5 },
        { action: 'fold', probability: 0.2 },
      ]),
    ]);
    assert.deepEqual(row?.shares, [
      { action: 'fold', probability: 0.2 },
      { action: 'call', probability: 0.5 },
    ]);
  });

  it('names the most likely action the columns name, and finds one when that is not in the list', () => {
    const rows = compareSummaryRows([
      entry('x', 'call', [
        { action: 'call', probability: 0.4 },
        { action: 'fold', probability: 0.6 },
      ]),
      entry('y', 'raise to 1200', [
        { action: 'raise to 1,200', probability: 0.7 },
        { action: 'fold', probability: 0.3 },
      ]),
    ]);
    assert.equal(rows[0]?.mostLikely, 'call');
    assert.equal(rows[1]?.mostLikely, 'raise to 1,200');
  });
});

describe('the compare page', () => {
  it('draws the summary inside the wrapping container, above the columns', () => {
    const summary = PAGE.indexOf('<CompareSummary');
    const columns = PAGE.indexOf('className="prl-legend-columns"');
    const container = PAGE.indexOf('className="prl-legend-compare"');
    assert.ok(summary > 0 && columns > 0 && container > 0, 'summary, columns or container missing');
    assert.ok(container < summary && summary < columns, 'container, then summary, then columns');
    assert.match(PAGE, /data-count=\{entries\.length\}/u);
  });

  it('prints the universal disclaimer once in the summary, and each column points at it', () => {
    assert.match(PAGE, /\{universalDisclaimer\}/u);
    assert.match(PAGE, /id=\{FRAMING_ID\}/u);
    assert.match(PAGE, /shownAbove=\{\{ text: universalDisclaimer, href: `#\$\{FRAMING_ID\}` \}\}/u);
  });

  it('switches at exactly the width where n columns share a row, for two to five styles', () => {
    // `.prl-legend-columns` is `repeat(auto-fit, minmax(24rem, 1fr))` with a 1.5rem gap.
    assert.match(CSS, /--prl-legend-card-min: calc\(2 \* var\(--prl-space-16\) \+ var\(--prl-space-12\)\);/u);
    const columns = /\.prl-legend-columns \{[^}]*\}/u.exec(CSS)?.[0] ?? '';
    assert.match(columns, /gap: var\(--prl-space-8\);/u);
    const tokens = readFileSync(
      new URL('../../../packages/ui/src/styles/tokens.css', import.meta.url),
      'utf8',
    );
    const rem = (name: string) => Number(new RegExp(`--prl-${name}: ([\\d.]+)rem;`, 'u').exec(tokens)?.[1]);
    const card = 2 * rem('space-16') + rem('space-12');
    const gap = rem('space-8');
    assert.ok(card > 0 && gap > 0, 'tokens read');
    const expected = [2, 3, 4, 5].map((n) => [n, n * card + (n - 1) * gap]);
    const read = (pattern: RegExp) => [...CSS.matchAll(pattern)].map((m) => [Number(m[2]), Number(m[1])]);
    const oneRow = read(
      /@container prl-compare \(min-width: ([\d.]+)rem\) \{\s*\.prl-legend-compare\[data-count="(\d)"\] :is\(\.prl-legend-summary, \.prl-legend-disclaimers--pointer\) \{\s*display: none;/gu,
    );
    const wrapped = read(
      /@container prl-compare \(width < ([\d.]+)rem\) \{\s*\.prl-legend-compare\[data-count="(\d)"\] \.prl-legend-disclaimers--full \{\s*display: none;/gu,
    );
    assert.deepEqual(oneRow, expected, 'one row: summary and pointer hidden');
    assert.deepEqual(wrapped, expected, 'wrapped: the full lists hidden');
  });

  it('hides the summary only where a container query has measured one row, or for a single style', () => {
    const hides = [...CSS.matchAll(/^([^\n{}@]*\.prl-legend-summary[^\n{}]*)\{\s*display: none;/gmu)];
    assert.ok(hides.length >= 5, `rules hiding the summary: ${hides.length}`);
    for (const [, selector] of hides) {
      const outside = !/^\s/u.test(selector ?? '');
      if (outside) assert.match(selector ?? '', /data-count="1"/u, `unconditional: ${selector}`);
    }
  });
});
