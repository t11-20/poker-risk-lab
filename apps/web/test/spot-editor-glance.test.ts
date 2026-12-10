/**
 * The spot editor keeps its headline figures in view while the inputs scroll, so a change and what it
 * did are on one screen. Below 64rem the Numbers start about 4,700px under the inputs at 834.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CoachReport } from '@prl/contracts';
import { NOT_A_PROBABILITY } from '@prl/ui/probability';
import { GLANCE_HEIGHT, spotGlance, trackGlanceHeight } from '../src/lib/spot-glance.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const editor = readFileSync(join(SRC, 'components', 'SpotEditor.tsx'), 'utf8');
const strip = readFileSync(join(SRC, 'components', 'NumbersGlance.tsx'), 'utf8');
const css = readFileSync(join(SRC, 'styles', 'spot-editor.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const nav = readFileSync(join(SRC, 'styles', 'nav.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

function report(
  heroEquity: number,
  breakEvenEquity: number,
  oddsRatio: number | null,
  halfWidthPoints: number | null = null,
): CoachReport {
  return {
    equity: {
      heroEquity,
      method: halfWidthPoints === null ? 'exact-enumeration' : 'monte-carlo',
      confidenceHalfWidthPoints: halfWidthPoints,
    },
    uncertainty: { confidenceInterval: null },
    potOdds: { breakEvenEquity, oddsRatio },
  } as unknown as CoachReport;
}

describe('the figures kept in view', () => {
  it('shows the panel’s equity and break-even, and says the numbers are current', () => {
    assert.deepEqual(spotGlance({ kind: 'ready', report: report(0.2843, 0.4, 1.5), ms: 12 }), {
      figures: [
        { label: 'Equity', value: '28.4%', method: 'exact-enumeration' },
        { label: 'Break-even', value: '40.0%' },
      ],
      state: 'Up to date',
    });
  });

  it('names the equity’s method, and gives a sampled one its half-width unless it is not in points', () => {
    const sampled = spotGlance({ kind: 'ready', report: report(0.2843, 0.4, 1.5, 1.9427), ms: 1 });
    assert.deepEqual(sampled.figures[0], {
      label: 'Equity',
      value: '28.4%',
      method: 'monte-carlo',
      interval: '± 1.94 points',
    });
    const refused = spotGlance({ kind: 'ready', report: report(0.2843, 0.4, 1.5, 160), ms: 1 });
    assert.deepEqual(refused.figures[0], { label: 'Equity', value: '28.4%', method: 'monte-carlo' });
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
    assert.deepEqual(spotGlance({ kind: 'idle', previous: null }), { figures: [], state: 'No numbers yet' });
    // The panel keeps the last analysis, marked, but the glance claims no figure for a spot it never priced.
    assert.deepEqual(spotGlance({ kind: 'idle', previous: report(0.5, 0.25, 3) }), {
      figures: [],
      state: 'Out of date. Check the marked fields.',
    });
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
    assert.match(
      editor,
      /<div className="prl-spot-editor__inputs">\s*<NumbersGlance state=\{report\}[^>]*\/>/u,
    );
    // The panel's reason, so an unmarked missing card is named rather than sent to "the marked fields".
    assert.match(editor, /<NumbersGlance state=\{report\} waiting=\{waiting \?\? undefined\} \/>/u);
    assert.match(editor, /<ResultSection state=\{report\} waiting=\{waiting\} \/>/u);
    assert.match(editor, /<section\s+className="prl-spot-editor__result"\s+id=\{NUMBERS_ID\}/u);
    assert.match(strip, /href=\{`#\$\{NUMBERS_ID\}`\}/u);
  });

  it('lets a sampled interval wrap onto its own line, whole, while the rest of a figure never wraps', () => {
    const rule = (selector: string): string =>
      new RegExp(`\\n${selector.replaceAll('.', '\\.')} \\{([^}]*)\\}`, 'u').exec(css)?.[1] ?? '';
    assert.match(rule('.prl-spot-editor__glance-figure'), /white-space: nowrap;/u);
    // The state carries the reason it is out of date, so no rule may hold it to one line.
    assert.doesNotMatch(css, /glance-state[^{]*\{[^}]*white-space: nowrap/u);
    assert.match(rule('.prl-spot-editor__glance-interval'), /white-space: normal;/u);
    assert.match(rule('.prl-spot-editor__glance-interval > span'), /white-space: nowrap;/u);
    assert.match(
      strip,
      /<span className="prl-spot-editor__glance-interval">\s*\{' '\}\s*<span>\{figure\.interval\}/u,
    );
  });

  it('sticks under the one-row header on an opaque ground, from 20em only (REGRESSION)', () => {
    const wide = /@media \(min-width: 20em\) \{([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
    const glance = /\.prl-spot-editor__glance \{([^}]*)\}/u.exec(wide)?.[1] ?? '';
    assert.match(glance, /position: sticky;/u);
    assert.match(glance, /z-index: var\(--prl-z-sticky\);/u);
    assert.match(
      glance,
      /inset-block-start: calc\(var\(--prl-sticky-header-h\) \+ var\(--prl-header-inset\)\);/u,
    );
    const base = /\n\.prl-spot-editor__glance \{([^}]*)\}/u.exec(css)?.[1] ?? '';
    assert.match(base, /background-color: var\(--prl-surface-page\);/u);
    assert.doesNotMatch(base, /position: sticky/u, 'sticky below 20em, where the header can wrap');
  });

  it('clears its measured height from the root, which smooth focus scrolling honours (REGRESSION)', () => {
    const wide = /@media \(min-width: 20em\) \{([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
    const root = /:root:has\(\.prl-spot-editor__glance\) \{([^}]*)\}/u.exec(wide)?.[1] ?? '';
    const expected =
      'scroll-padding-block-start: calc( var(--prl-scroll-pad-start) + var(--prl-header-sticks) * ' +
      'var(--prl-spot-glance-h, var(--prl-spot-glance-min-h)) );';
    assert.equal(root.trim().replace(/\s+/gu, ' '), expected);
    // The header's share is nav.css's own value, so a change there reaches this page too.
    const navRoot = [...nav.matchAll(/\n:root \{([^}]*)\}/gu)].map((rule) => rule[1]).join('');
    assert.match(
      navRoot,
      /--prl-scroll-pad-start: calc\(var\(--prl-sticky-header-h\) \+ var\(--prl-space-6\)\);/u,
    );
    assert.match(navRoot, /scroll-padding-block-start: var\(--prl-scroll-pad-start\);/u);
    // A per-control margin is what Chrome dropped under `scroll-behavior: smooth`, and it would add to this.
    assert.doesNotMatch(css, /scroll-margin-block-start: var\(--prl-spot-glance-h/u);
    assert.match(strip, /trackGlanceHeight\(strip, document\.documentElement\)/u);
  });
});

describe('the measured height', () => {
  class FakeObserver {
    static last: FakeObserver | null = null;
    readonly observed: Element[] = [];
    disconnected = false;
    readonly callback: () => void;
    constructor(callback: () => void) {
      this.callback = callback;
      FakeObserver.last = this;
    }
    observe(target: Element): void {
      this.observed.push(target);
    }
    disconnect(): void {
      this.disconnected = true;
    }
  }

  it('observes the strip and publishes its height on the root, then takes it back (REGRESSION)', () => {
    const strip = { getBoundingClientRect: () => ({ height: 53.2 }) } as unknown as Element;
    const props = new Map<string, string>();
    const root = {
      style: {
        setProperty: (name: string, value: string) => props.set(name, value),
        removeProperty: (name: string) => props.delete(name),
      },
    } as unknown as ElementCSSInlineStyle;
    const stop = trackGlanceHeight(strip, root, FakeObserver as unknown as typeof ResizeObserver);
    const observer = FakeObserver.last;
    assert.ok(observer !== null);
    assert.deepEqual(observer.observed, [strip], 'the strip is never observed, so its height is never read');
    observer.callback();
    assert.equal(props.get(GLANCE_HEIGHT), '54px');
    stop();
    assert.equal(observer.disconnected, true);
    assert.equal(props.has(GLANCE_HEIGHT), false);
  });
});
