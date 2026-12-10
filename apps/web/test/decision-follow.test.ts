/**
 * From 46rem of column the action row is in flow, and a decision followed it by its nearest edge. At
 * 1440x900 that left Fold, Call and Raise flush with the bottom edge and the top third of the table under
 * the header. `inFlowFollowDelta` is driven with rectangles Chrome measured in live guest hands after the
 * band was shortened, shifted to where the nearest edge left them.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type InFlowGeometry, inFlowFollowDelta } from '../src/lib/follow-the-table.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Every rectangle moved by `delta` pixels of page scroll; the view does not move. */
function scrolled(geometry: InFlowGeometry, delta: number): InFlowGeometry {
  const by = (value: number): number => value - delta;
  return {
    ...geometry,
    centreTop: by(geometry.centreTop),
    platesTop: by(geometry.platesTop),
    tableTop: by(geometry.tableTop),
    rowTop: by(geometry.rowTop),
    rowBottom: by(geometry.rowBottom),
    columnBottom: geometry.columnBottom === null ? null : by(geometry.columnBottom),
  };
}

/** As the nearest edge leaves it: the row's bottom on the view's bottom. */
const nearest = (geometry: InFlowGeometry): InFlowGeometry =>
  scrolled(geometry, geometry.rowBottom - geometry.viewBottom);

const VIEW = { coverBottom: 77, viewTop: 93, air: 16 } as const;

/** 1440x900, measured at the decision the change settled on (scrollY 502). */
const DESKTOP: InFlowGeometry = {
  centreTop: 215.21875,
  platesTop: 78.484375,
  tableTop: 2.484375,
  rowTop: 811.9375,
  rowBottom: 883.9375,
  columnBottom: 787.203125,
  viewBottom: 900,
  ...VIEW,
};

/** 1280x800, measured the same way (scrollY 601). The top seat's plate cannot fit with the row. */
const LAPTOP: InFlowGeometry = {
  centreTop: 115.734375,
  platesTop: -21,
  tableTop: -97,
  rowTop: 712.453125,
  rowBottom: 784.453125,
  columnBottom: 687.71875,
  viewBottom: 800,
  ...VIEW,
};

/** 834x1112: the whole table and the row fit, with no plate column beside the bar. */
const TABLET: InFlowGeometry = {
  centreTop: 370.375,
  platesTop: 209.640625,
  tableTop: 133.640625,
  rowTop: 1024.09375,
  rowBottom: 1096.09375,
  columnBottom: null,
  viewBottom: 1112,
  ...VIEW,
};

describe('a decision with the row in flow brings the table in above it', () => {
  it('brings the whole table in below the header when the page is scrolled past it', () => {
    for (const from of [300, 900]) {
      const start = scrolled(TABLET, from);
      const after = scrolled(start, inFlowFollowDelta(start));
      assert.ok(
        after.tableTop >= VIEW.viewTop - 1,
        `table top at ${String(after.tableTop)} from ${String(from)}`,
      );
    }
  });

  it('at 1440x900 keeps the top seat’s plate below the header and the buttons off the edge', () => {
    const after = scrolled(nearest(DESKTOP), inFlowFollowDelta(nearest(DESKTOP)));
    assert.ok(after.platesTop >= VIEW.coverBottom, `plates at ${String(after.platesTop)}`);
    assert.ok(after.centreTop >= VIEW.viewTop);
    assert.ok(after.rowBottom <= DESKTOP.viewBottom - VIEW.air, `row ends at ${String(after.rowBottom)}`);
  });

  it('at 1280x800 gives up the top seat, never the pot, board or buttons, and keeps the air', () => {
    const after = scrolled(nearest(LAPTOP), inFlowFollowDelta(nearest(LAPTOP)));
    assert.ok(after.centreTop >= VIEW.viewTop, `pot at ${String(after.centreTop)}`);
    assert.ok(after.rowBottom <= LAPTOP.viewBottom - VIEW.air);
    assert.ok(after.platesTop < VIEW.coverBottom, 'the case where something has to give');
  });

  it('settles from anywhere on the page, and a later turn there does not move it', () => {
    for (const geometry of [DESKTOP, LAPTOP, TABLET]) {
      for (const from of [-600, -40, 0, 900, 2000]) {
        const start = scrolled(geometry, from);
        const after = scrolled(start, inFlowFollowDelta(start));
        const where = `${String(geometry.viewBottom)} from ${String(from)}`;
        assert.ok(
          after.centreTop >= VIEW.viewTop - 1 && after.rowBottom <= geometry.viewBottom - VIEW.air + 1,
          where,
        );
        assert.ok(Math.abs(inFlowFollowDelta(after)) <= 1, where);
      }
    }
  });

  it('does not move a page that already shows all of it', () => {
    for (const geometry of [DESKTOP, LAPTOP, TABLET]) assert.equal(inFlowFollowDelta(geometry), 0);
  });

  it('keeps what air fits when all of it would cost the top seat', () => {
    // A row 10px taller than measured at 1440x900 leaves 6px of the 16.
    const taller = nearest({ ...DESKTOP, rowBottom: DESKTOP.rowBottom + 10 });
    const after = scrolled(taller, inFlowFollowDelta(taller));
    assert.ok(after.platesTop >= VIEW.coverBottom, `plates at ${String(after.platesTop)}`);
    assert.ok(after.rowBottom < DESKTOP.viewBottom, `row ends at ${String(after.rowBottom)}`);
  });

  it('keeps the buttons whole when nothing else fits', () => {
    const tall = { ...LAPTOP, centreTop: LAPTOP.rowTop - 900 };
    const after = scrolled(tall, inFlowFollowDelta(tall));
    assert.ok(after.rowTop >= VIEW.viewTop && after.rowBottom <= LAPTOP.viewBottom);
  });
});

describe('the live table uses it where the row does not stick', () => {
  const wired = (source: string): boolean =>
    /const by = inFlowRowScroll\(element\);\s*if \(by !== 0\) window\.scrollBy\(\{ top: by,/u.test(source) &&
    !/target\.scrollIntoView\(\{ block: 'nearest'/u.test(source);

  it('follows the row with the table above it, not by its nearest edge', () => {
    const live = readFileSync(join(SRC, 'app', 'play', 'LiveTable.tsx'), 'utf8');
    assert.ok(wired(live), 'useFollowTheTable follows an in-flow row by its nearest edge again');
  });

  it('NEGATIVE CONTROL: the old follow fails the predicate', () => {
    const old = `    const target = element.querySelector<HTMLElement>('.prl-action-bar__actions') ?? element;
    if (inView(target)) return;
    target.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });`;
    assert.equal(wired(old), false);
  });
});
