/**
 * Following the in-flow action row by its nearest edge left Fold, Call and Raise flush with the bottom
 * at 1440x900 and the top third of the table under the header. The rectangles are ones Chrome measured
 * in live guest hands, shifted to where the nearest edge left them.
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
    headerRows: geometry.headerRows.map(([top, bottom]) => [by(top), by(bottom)] as const),
  };
}

/** As the nearest edge leaves it: the row's bottom on the view's bottom. */
const nearest = (geometry: InFlowGeometry): InFlowGeometry =>
  scrolled(geometry, geometry.rowBottom - geometry.viewBottom);

const VIEW = { coverBottom: 77, viewTop: 93, air: 16 } as const;

/** The heading, chips and spine above the field at 1440x900, as offsets from the field's top edge. */
const WIDE_ROWS = [
  [-116.296875, -75.5],
  [-67.5, -47.5],
  [-39.5, -16],
] as const;
const rowsAbove = (tableTop: number): InFlowGeometry['headerRows'] =>
  WIDE_ROWS.map(([top, bottom]) => [tableTop + top, tableTop + bottom] as const);

/** 1440x900, measured at the decision the change settled on (scrollY 502). */
const DESKTOP: InFlowGeometry = {
  centreTop: 215.21875,
  platesTop: 78.484375,
  tableTop: 2.484375,
  rowTop: 811.9375,
  rowBottom: 883.9375,
  columnBottom: 787.203125,
  headerRows: rowsAbove(2.484375),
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
  headerRows: rowsAbove(-97),
  viewBottom: 800,
  ...VIEW,
};

/**
 * 834x1112: the whole table and the row fit, with no plate column beside the bar. Measured where main
 * settled (scrollY 554), with the chips row at 66..86 cut by the header's rule at 77.
 */
const TABLET: InFlowGeometry = {
  centreTop: 370.375,
  platesTop: 209.640625,
  tableTop: 133.640625,
  rowTop: 1024.09375,
  rowBottom: 1096.09375,
  columnBottom: null,
  headerRows: [
    [23.171875, 58.140625],
    [66.140625, 86.140625],
    [94.140625, 117.640625],
  ],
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
    for (const geometry of [DESKTOP, LAPTOP]) assert.equal(inFlowFollowDelta(geometry), 0);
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

/** A row with any of its box below the rule and its top less than a quarter of the air under it. */
const cutRows = (geometry: InFlowGeometry): InFlowGeometry['headerRows'] =>
  geometry.headerRows.filter(
    ([top, bottom]) => bottom > geometry.coverBottom + 1 && top < geometry.coverBottom + geometry.air / 4,
  );

describe('the follow never leaves a row of the table heading cut by the header', () => {
  it('NEGATIVE CONTROL: where main settled at 834x1112, the chips row is cut', () => {
    assert.equal(cutRows(TABLET).length, 1);
  });

  it('at 834x1112 hides the chips whole, with the spine clear of the rule and the buttons on screen', () => {
    const after = scrolled(TABLET, inFlowFollowDelta(TABLET));
    assert.deepEqual(cutRows(after), []);
    const spine = after.headerRows[2] ?? [0, 0];
    assert.ok(spine[0] >= VIEW.coverBottom + VIEW.air / 4, `spine at ${String(spine[0])}`);
    assert.ok(after.rowBottom <= TABLET.viewBottom, `row ends at ${String(after.rowBottom)}`);
    assert.equal(inFlowFollowDelta(after), 0);
  });

  it('leaves no row cut from anywhere on the page, without giving up the pot or the buttons', () => {
    for (const geometry of [DESKTOP, LAPTOP, TABLET]) {
      for (let from = -600; from <= 2000; from += 7) {
        const start = scrolled(geometry, from);
        const after = scrolled(start, inFlowFollowDelta(start));
        const where = `${String(geometry.viewBottom)} from ${String(from)}`;
        assert.deepEqual(cutRows(after), [], where);
        assert.ok(after.centreTop >= VIEW.viewTop - 1, where);
        assert.ok(after.rowBottom <= geometry.viewBottom, where);
      }
    }
  });

  it('leaves the 1440x900 and 1280x800 settles where they were', () => {
    for (const geometry of [DESKTOP, LAPTOP]) {
      const start = nearest(geometry);
      const rowsIgnored = { ...start, headerRows: [] };
      assert.equal(inFlowFollowDelta(start), inFlowFollowDelta(rowsIgnored));
    }
  });
});

describe('the live table uses it where the row does not stick', () => {
  const wired = (source: string): boolean =>
    /const by = inFlowRowScroll\(element\);\s*if \(by !== 0 && !away\) follow\(by\);/u.test(source) &&
    /window\.scrollBy\(\{ top: by, behavior: reduced \? 'auto' : 'smooth' \}\);/u.test(source) &&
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
