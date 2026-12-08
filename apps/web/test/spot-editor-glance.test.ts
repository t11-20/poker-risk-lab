/**
 * The spot editor keeps its headline figures in view while the inputs scroll. Below 64rem the Numbers
 * heading sat at y=4,733 at 834px and y=6,688 at 390px, and at 1440 the equity tile left the screen once
 * Opponents was in view, so a change and what it did were never on one screen.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CoachReport } from '@prl/contracts';
import { NOT_A_PROBABILITY } from '@prl/ui/probability';
import { spotGlance } from '../src/lib/spot-glance.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const editor = readFileSync(join(SRC, 'components', 'SpotEditor.tsx'), 'utf8');
const css = readFileSync(join(SRC, 'styles', 'spot-editor.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

function report(heroEquity: number, breakEvenEquity: number, oddsRatio: number | null): CoachReport {
  return {
    equity: { heroEquity },
    potOdds: { breakEvenEquity, oddsRatio },
  } as unknown as CoachReport;
}

describe('the figures kept in view', () => {
  it('shows the panel’s equity and break-even, and says the numbers are current', () => {
    assert.deepEqual(spotGlance({ kind: 'ready', report: report(0.2843, 0.4, 1.5), ms: 12 }), {
      figures: [
        { label: 'Equity', value: '28.4%' },
        { label: 'Break-even', value: '40.0%' },
      ],
      state: 'Up to date',
    });
  });

  it('keeps the last figures while a new answer is worked out, marked as updating', () => {
    const glance = spotGlance({ kind: 'working', previous: report(0.5, 0.25, 3) });
    assert.deepEqual(
      glance.figures.map((figure) => figure.value),
      ['50.0%', '25.0%'],
    );
    assert.equal(glance.state, 'Updating');
    assert.deepEqual(spotGlance({ kind: 'working', previous: null }), { figures: [], state: 'Updating' });
  });

  it('shows no figure where the panel shows none', () => {
    assert.deepEqual(spotGlance({ kind: 'idle' }), { figures: [], state: 'No numbers yet' });
    assert.deepEqual(spotGlance({ kind: 'refused', message: 'x' }), {
      figures: [],
      state: 'No numbers for this spot',
    });
  });

  it('words a free call instead of pricing it, and never prints a value that is not a probability', () => {
    const free = spotGlance({ kind: 'ready', report: report(0.3, 0, null), ms: 1 });
    assert.deepEqual(free.figures[1], { label: 'Nothing to call', value: '' });
    const stale = spotGlance({ kind: 'ready', report: report(1.6, -0.2, 2), ms: 1 });
    assert.deepEqual(
      stale.figures.map((figure) => figure.value),
      [NOT_A_PROBABILITY, NOT_A_PROBABILITY],
    );
  });
});

describe('where the figures sit', () => {
  it('is the first thing in the inputs column, so it unsticks when the Numbers arrive (REGRESSION)', () => {
    assert.match(editor, /<div className="prl-spot-editor__inputs">\s*<NumbersGlance state=\{report\} \/>/u);
    assert.match(editor, /<section\s+className="prl-spot-editor__result"\s+id=\{NUMBERS_ID\}/u);
    assert.match(editor, /href=\{`#\$\{NUMBERS_ID\}`\}/u);
  });

  it('sticks under the one-row header on an opaque ground, from 20em only (REGRESSION)', () => {
    const wide = /@media \(min-width: 20em\) \{([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
    const glance = /\.prl-spot-editor__glance \{([^}]*)\}/u.exec(wide)?.[1] ?? '';
    assert.match(glance, /position: sticky;/u);
    assert.match(glance, /z-index: var\(--prl-z-sticky\);/u);
    assert.match(
      glance,
      /inset-block-start: calc\(var\(--prl-pill-h\) \+ 2 \* var\(--prl-pillbar-pad-block\) \+ 1px\);/u,
    );
    const base = /\n\.prl-spot-editor__glance \{([^}]*)\}/u.exec(css)?.[1] ?? '';
    assert.match(base, /background-color: var\(--prl-surface-page\);/u);
    assert.doesNotMatch(base, /position: sticky/u, 'sticky below 20em, where the header alone is 225px');
  });

  it('keeps a scrolled-to control clear of it, by its measured height (REGRESSION)', () => {
    const wide = /@media \(min-width: 20em\) \{([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
    assert.match(
      wide,
      /\.prl-spot-editor__inputs \* \{\s*scroll-margin-block-start: var\(--prl-spot-glance-h, var\(--prl-target-min\)\);/u,
    );
    assert.match(editor, /new ResizeObserver\(/u);
    assert.match(editor, /setProperty\(GLANCE_HEIGHT, /u);
    assert.match(editor, /const GLANCE_HEIGHT = '--prl-spot-glance-h';/u);
  });
});
