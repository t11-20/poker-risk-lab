#!/usr/bin/env node
/**
 * Tests for `findTextDefects()` and its thresholds. `collapsedCoachRow()` is Chrome's real
 * measurement of the shipped defect; `healthyRow()` and `neighbouringLines()` are the controls that
 * must not fire. Scans also assert on how much they examined.
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LEARN_LESSONS } from '../apps/web/src/fixtures/learn-lessons.ts';
import { LEGEND_PROFILE_FIXTURES } from '../apps/web/src/fixtures/legends.ts';
import { LAB_SCENARIOS } from '../apps/web/src/fixtures/scenarios.ts';
import { JOURNEYS } from './ax-tree-audit.mjs';
import { PAINTED_ROUTES } from './check-contrast.mjs';
import { nextPaintFrame, PAINT_SAMPLE } from './page-settle.mjs';
import {
  AGE_GATE_PAGES,
  ageGateSkipLine,
  auditSideways,
  CONTROLS,
  chromeTarget,
  clippedRects,
  colorAlpha,
  controlsFor,
  coverageChecks,
  coverageFailures,
  coverageFloor,
  drawnEdges,
  EXEMPTIONS,
  escapeAmount,
  exemptionFailures,
  exemptionReport,
  findTextDefects,
  foldWord,
  fontSizesFor,
  formatExemption,
  formatFinding,
  frameSides,
  headerCellsFor,
  headerViolations,
  injectSheet,
  intersection,
  isRealOverlap,
  judgeControl,
  LARGE_TEXT,
  LARGE_TEXT_PHONE_ROUTES,
  LAYOUT_PAINT_LIMITS,
  letterByLetter,
  measure,
  NO_HYPHENATION,
  nearestFrame,
  Page,
  parseArgs,
  parseTextIndent,
  passBlocks,
  passCoverageFailures,
  ROUTES,
  runFloors,
  sameHeaderGeometry,
  segmentsCrossingBreaks,
  sidewaysFailures,
  sidewaysPlan,
  sidewaysSkipLine,
  sweepMatrix,
  sweepPasses,
  THEMES,
  WIDTHS,
  withHeaderSession,
} from './text-layout-audit.mjs';

describe('header checks', () => {
  const stickyCell = { scale: 1 };
  const stickyViewport = { width: 640, height: 231, sticky: true };
  const stickyGeometry = {
    width: 640,
    height: 231,
    gap: 16,
    scrollY: 2400,
    headerHeight: 77,
    headerTop: 0,
    glanceBottom: null,
    scrollPadding: 93,
  };

  it('reports every omitted cell, even when no header route was requested', () => {
    const full = headerCellsFor(null);
    assert.equal(full.included.length, 12);
    assert.deepEqual(full.skipped, []);
    assert.deepEqual(
      full.included.flatMap(({ balanceControl }) => (balanceControl ? [balanceControl] : [])).sort(),
      ['balance glyph spill', 'balance under-reservation'],
      'the balance detectors each keep a standing control',
    );
    const learn = headerCellsFor(['/learn']);
    assert.equal(learn.included.length, 11);
    assert.deepEqual(
      learn.skipped.map(({ route }) => route),
      ['/lab/spots/edit?from=fl-same-cards-under-the-gun'],
    );
    assert.deepEqual(headerCellsFor(['/terms']), { included: [], skipped: full.included });
  });

  it('measures the offline units at 300% text where the label wraps and where it fits', () => {
    const { included } = headerCellsFor(['/learn']);
    assert.deepEqual(
      included.filter(({ offline }) => offline),
      [
        {
          route: '/learn',
          scale: 3,
          offline: true,
          viewports: [
            { width: 320, height: 1100, sticky: true },
            { width: 342, height: 1100, sticky: true },
            { width: 360, height: 1100, sticky: true },
          ],
        },
      ],
    );
    assert.deepEqual(headerViolations(stickyGeometry, { scale: 1, offline: true }, stickyViewport), [
      'the units readout did not go offline',
    ]);
  });

  it('paints a four-digit balance at 300% text where only the toggle rule stacks it', () => {
    const narrow = headerCellsFor(null).included.filter(
      ({ scale, balance, viewports }) =>
        scale === 3 && balance < 10_000 && viewports.some(({ width, sticky }) => sticky && width < 7.25 * 48),
    );
    assert.deepEqual(
      narrow.flatMap(({ viewports }) => viewports.map(({ width }) => width)),
      [300, 310],
    );
  });

  it('requires both parts of the fixture balance to paint inside the pill', () => {
    const cell = { ...stickyCell, balance: 99_999 };
    const balance = { figure: '99,999', word: 'units', spill: 0, squeeze: 0 };
    assert.deepEqual(headerViolations({ ...stickyGeometry, balance }, cell, stickyViewport), []);
    for (const absent of [null, { ...balance, figure: '1,000' }, { ...balance, word: '' }]) {
      assert.deepEqual(headerViolations({ ...stickyGeometry, balance: absent }, cell, stickyViewport), [
        'the fixture balance did not paint',
      ]);
    }
    assert.deepEqual(
      headerViolations({ ...stickyGeometry, balance: { ...balance, spill: 0.125 } }, cell, stickyViewport),
      ['balance glyphs cross the pill border'],
    );
    assert.deepEqual(
      headerViolations({ ...stickyGeometry, balance: { ...balance, squeeze: 0.125 } }, cell, stickyViewport),
      ['balance pill is narrower than its contents'],
    );
  });

  it('reports a hydrated load with no fixture reply even if another load had two', async () => {
    const events = new EventEmitter();
    const page = {
      on(event, handler) {
        events.on(event, handler);
        return () => events.off(event, handler);
      },
      send: () => Promise.resolve(),
    };
    const failures = [];
    const baseUrl = 'http://localhost:3910';
    const first = await withHeaderSession(page, { baseUrl, label: 'first load' }, failures, () => {
      for (const requestId of ['one', 'two']) events.emit('Fetch.requestPaused', { requestId });
      return [];
    });
    assert.equal(first.sessionRequests, 2);
    assert.deepEqual(failures, []);
    const second = await withHeaderSession(page, { baseUrl, label: 'second load' }, failures, () => []);
    assert.equal(second.sessionRequests, 0);
    assert.deepEqual(failures, ['header: second load: session fixture fulfilled no session requests']);
    assert.equal(events.listenerCount('Fetch.requestPaused'), 0);
  });

  it('judges a sticky viewport by the header position and its full clearance', () => {
    assert.deepEqual(headerViolations(stickyGeometry, stickyCell, stickyViewport), []);
    assert.deepEqual(headerViolations({ ...stickyGeometry, headerTop: -0.3 }, stickyCell, stickyViewport), [
      'header did not stick',
    ]);
    assert.deepEqual(headerViolations({ ...stickyGeometry, scrollPadding: 16 }, stickyCell, stickyViewport), [
      'scroll padding differs from the sticky clearance',
    ]);
  });

  it('requires the requested width, height and text size before judging a sticky header', () => {
    const wrongMeasurements = [{ width: 639 }, { height: 230 }, { gap: 15, scrollPadding: 92 }];
    for (const wrong of wrongMeasurements) {
      assert.deepEqual(headerViolations({ ...stickyGeometry, ...wrong }, stickyCell, stickyViewport), [
        'did not reach the requested viewport and text size',
      ]);
    }
  });

  it('requires a nonempty header and a scroll before judging sticky clearance', () => {
    for (const missing of [{ scrollY: 0 }, { headerHeight: 0, scrollPadding: 16 }]) {
      assert.deepEqual(headerViolations({ ...stickyGeometry, ...missing }, stickyCell, stickyViewport), [
        'did not scroll past the header',
      ]);
    }
  });

  it('requires a released header to scroll completely out of view and give back its clearance', () => {
    const viewport = { ...stickyViewport, height: 230, sticky: false };
    const geometry = {
      ...stickyGeometry,
      height: 230,
      headerTop: -stickyGeometry.headerHeight,
      scrollPadding: 16,
    };
    assert.deepEqual(headerViolations(geometry, stickyCell, viewport), []);
    assert.deepEqual(
      headerViolations({ ...geometry, headerTop: geometry.headerTop + 1 }, stickyCell, viewport),
      ['header still visible'],
    );
  });

  it('compares each header measurement across script modes and allows subpixel rounding', () => {
    const first = {
      position: 'sticky',
      headerHeight: 128.5,
      headerInset: 0,
      headerTop: 0,
      scrollPadding: 168.5,
    };
    assert.ok(sameHeaderGeometry(first, { ...first, headerHeight: 128.49 }));
    assert.ok(!sameHeaderGeometry(first, { ...first, headerHeight: first.headerHeight + 0.3 }));
    assert.ok(!sameHeaderGeometry(first, { ...first, position: 'static' }));
    for (const key of ['headerHeight', 'headerInset', 'headerTop', 'scrollPadding']) {
      assert.ok(!sameHeaderGeometry(first, { ...first, [key]: first[key] + 1 }), key);
    }
  });
});

/** Every finding shape the audit reports. */
const CHECKS = [
  'collision',
  'escapes',
  'clipped',
  'spills',
  'squeezed',
  'broken',
  'page',
  'unscaled',
  'header-padding',
];

let nextIndex = 0;

function box(overrides = {}) {
  nextIndex += 2;
  const rects = overrides.rects ?? [{ x: 0, y: 0, w: 100, h: 16 }];
  const pad = overrides.pad ?? { x: 0, y: 0, w: 100, h: 16 };
  return {
    i: overrides.i ?? nextIndex,
    end: overrides.end ?? (overrides.i ?? nextIndex) + 1,
    sel: overrides.sel ?? 'div > p',
    tag: overrides.tag ?? 'p',
    text: overrides.text ?? 'some text',
    rects,
    pad,
    content: overrides.content ?? pad,
    word: overrides.word ?? { text: 'text', width: 30 },
    flow: overrides.flow ?? -1,
    layer: overrides.layer ?? -1,
    scrollHost: overrides.scrollHost ?? null,
    blockScrolls: overrides.blockScrolls ?? false,
    ellipsis: overrides.ellipsis ?? false,
    exempt: overrides.exempt ?? [],
    // What the walker sends only when it applies: preserved-space glyphs, a text-indent, broken words.
    ...Object.fromEntries(
      ['ink', 'indent', 'later', 'broken', 'fills']
        .filter((key) => overrides[key] !== undefined)
        .map((key) => [key, overrides[key]]),
    ),
  };
}

function measurement(boxes, extra = {}) {
  return {
    heading: extra.heading ?? 'six-handed table',
    boxes,
    clippers: extra.clippers ?? [],
    frames: extra.frames ?? [],
    page: extra.page ?? {
      scrollWidth: 1440,
      clientWidth: 1440,
      innerWidth: 1440,
      rootFontSize: 16,
      headerHeight: 77,
      headerSticks: true,
      scrollPaddingStart: 93,
    },
    counts: {
      scanned: 900,
      textBoxes: boxes.length,
      textNodes: boxes.length,
      words: boxes.length * 3,
      clippers: (extra.clippers ?? []).length,
    },
    skipped: { ariaHidden: 0, visuallyHidden: 0, invisible: 0, offscreen: 0, inert: 0 },
  };
}

/** Chrome's measurement of `/play?state=decision`, dark, 1440px, with the defect present. */
function collapsedCoachRow() {
  const label = box({
    i: 100,
    end: 101,
    sel: 'div.prl-stat > dl.prl-stat__pair > dt.prl-stat__label.prl-label',
    tag: 'dt',
    text: 'Pot and price',
    rects: [
      { x: 1034, y: 1183.95, w: 29.02, h: 16 },
      { x: 1034, y: 1200.84, w: 30.81, h: 16 },
      { x: 1034, y: 1217.73, w: 42.25, h: 16 },
    ],
    pad: { x: 1034, y: 1183.95, w: 0, h: 50.67 },
    content: { x: 1034, y: 1183.95, w: 0, h: 50.67 },
    word: { text: 'price', width: 42.25 },
  });
  const value = box({
    i: 102,
    end: 103,
    sel: 'dl.prl-stat__pair > dd.prl-stat__value > span',
    tag: 'span',
    text: '100 units in the middle, 35 units to call',
    rects: [
      { x: 1053.8, y: 1183.95, w: 236.2, h: 16 },
      { x: 1149.4, y: 1200.84, w: 140.6, h: 16 },
    ],
    pad: { x: 1034, y: 1183.95, w: 256, h: 33.78 },
    content: { x: 1034, y: 1183.95, w: 256, h: 33.78 },
    word: { text: 'middle,', width: 58.05 },
  });
  return measurement([label, value]);
}

function healthyRow() {
  const label = box({
    i: 100,
    end: 101,
    sel: 'div.prl-stat > dl.prl-stat__pair > dt.prl-stat__label.prl-label',
    tag: 'dt',
    text: 'Pot and price',
    rects: [{ x: 1034, y: 1183.95, w: 96.08, h: 16 }],
    pad: { x: 1034, y: 1183.95, w: 256, h: 16 },
    content: { x: 1034, y: 1183.95, w: 256, h: 16 },
    word: { text: 'price', width: 42.25 },
  });
  const value = box({
    i: 102,
    end: 103,
    sel: 'dl.prl-stat__pair > dd.prl-stat__value > span',
    tag: 'span',
    text: '100 units in the middle, 35 units to call',
    rects: [
      { x: 1034, y: 1207.95, w: 235.22, h: 16 },
      { x: 1034, y: 1224.84, w: 140.6, h: 16 },
    ],
    pad: { x: 1034, y: 1207.95, w: 256, h: 33.78 },
    content: { x: 1034, y: 1207.95, w: 256, h: 33.78 },
    word: { text: 'middle,', width: 58.05 },
  });
  return measurement([label, value]);
}

/** Two correct lines crossing by 1.4px, the `/legends` false positive that set `OVERLAP_MIN_HEIGHT_SHARE`. */
function neighbouringLines() {
  return measurement([
    box({
      i: 10,
      end: 11,
      sel: 'article > h2',
      text: 'Adaptive exploiter',
      rects: [{ x: 40, y: 200, w: 180, h: 21 }],
      pad: { x: 40, y: 200, w: 400, h: 21 },
      content: { x: 40, y: 200, w: 400, h: 21 },
    }),
    box({
      i: 12,
      end: 13,
      sel: 'article > p',
      text: 'Plays the reader rather than the cards.',
      rects: [{ x: 40, y: 219.6, w: 300, h: 21 }],
      pad: { x: 40, y: 219.6, w: 400, h: 21 },
      content: { x: 40, y: 219.6, w: 400, h: 21 },
    }),
  ]);
}

// ---------------------------------------------------------------------------

describe('the collapsed Coach row, as Chrome measured it (REGRESSION)', () => {
  const { findings, counts } = findTextDefects(collapsedCoachRow(), {
    route: '/play?state=decision',
    theme: 'dark',
    width: 1440,
  });

  it('reports the collapsed column as squeezed, with the arithmetic', () => {
    const squeezed = findings.find((finding) => finding.check === 'squeezed');
    assert.ok(squeezed !== undefined, `no squeezed finding in ${JSON.stringify(findings)}`);
    assert.match(squeezed.sel, /prl-stat__label/u);
    assert.equal(squeezed.word, 'price');
    assert.equal(squeezed.has, 0);
    assert.equal(squeezed.needs, 42.25);
  });

  it('reports the glyphs painted outside their own box', () => {
    const escapes = findings.find((finding) => finding.check === 'escapes');
    assert.ok(escapes !== undefined, 'the label paints 42px outside a 0px column and was not caught');
    assert.equal(escapes.side, 'right');
    assert.equal(escapes.past, 42.25);
  });

  it('reports the sentence painted across the label, with the measured overlap', () => {
    const collision = findings.find((finding) => finding.check === 'collision');
    assert.ok(collision !== undefined, 'the glyph collision the user reported was not caught');
    assert.equal(collision.area, 147.52);
    assert.equal(collision.dy, 16);
    assert.ok(
      [collision.sel, collision.other].some((sel) => /prl-stat__value/u.test(sel)),
      'the finding must name the element whose text did the painting',
    );
  });

  it('carries the route, theme and width into every finding', () => {
    for (const finding of findings) {
      assert.equal(finding.route, '/play?state=decision');
      assert.equal(finding.theme, 'dark');
      assert.equal(finding.width, 1440);
      assert.ok(formatFinding(finding).includes('1440px'));
    }
  });

  it('says how much it examined, so a clean result cannot mean an empty scan', () => {
    assert.equal(counts.ownBox, 2);
    assert.equal(counts.pairs, 1);
  });
});

describe('a bounding-box probe would have reported this row as clear (REGRESSION)', () => {
  it('the two elements own boxes do not intersect at all', () => {
    // The label's box is 0px wide, so no box comparison can see this. Only the glyphs overlap.
    const { boxes } = collapsedCoachRow();
    const [label, value] = boxes;
    const hit = intersection(label.pad, value.pad);
    assert.equal(hit.area, 0, 'the boxes must NOT overlap; if they did this fixture is not the defect');
    const glyphs = intersection(label.rects[0], value.rects[0]);
    assert.ok(glyphs.area > 100, `the glyphs must overlap: ${JSON.stringify(glyphs)}`);
  });
});

describe('a correctly laid out row', () => {
  it('produces no findings, and says it looked at something', () => {
    const { findings, counts } = findTextDefects(healthyRow(), {
      route: '/play?state=decision',
      theme: 'dark',
      width: 1440,
    });
    assert.deepEqual(findings, [], `a healthy row must be clean: ${JSON.stringify(findings, null, 2)}`);
    assert.equal(counts.ownBox, 2, 'both blocks must have been measured against their own box');
    // No pair is compared: the vertical early exit skips them. `neighbouringLines` covers a real pair.
    assert.equal(counts.pairs, 0);
  });

  it('does not fire on two stacked lines whose glyph boxes cross by a pixel (FALSE POSITIVE)', () => {
    const { findings, counts } = findTextDefects(neighbouringLines(), {});
    assert.deepEqual(
      findings.map((finding) => finding.check),
      [],
      'tight leading makes adjacent lines cross; that is type, not a collision',
    );
    assert.equal(counts.pairs, 1);
  });

  it('fires when the same two lines cross by a third of their height instead', () => {
    const overlapping = neighbouringLines();
    overlapping.boxes[1].rects[0].y = 207;
    const { findings } = findTextDefects(overlapping, {});
    assert.deepEqual(
      findings.map((finding) => finding.check),
      ['collision'],
    );
  });
});

/**
 * `header > .prl-mark` owns two text nodes painted at y=300 then y=180. Sorted by `rects[0].y` the
 * scan breaks before comparing it with the paragraph at y=200.
 */
function rectsOutOfOrder() {
  return measurement([
    box({
      i: 10,
      end: 11,
      sel: 'header > span.prl-mark',
      text: 'Pot and price',
      rects: [
        { x: 40, y: 300, w: 60, h: 16 },
        { x: 40, y: 180, w: 120, h: 30 },
      ],
      pad: { x: 40, y: 180, w: 400, h: 136 },
      content: { x: 40, y: 180, w: 400, h: 136 },
    }),
    box({
      i: 12,
      end: 13,
      sel: 'header > p',
      text: '100 units in the middle, 35 units to call',
      rects: [{ x: 40, y: 200, w: 300, h: 21 }],
      pad: { x: 40, y: 200, w: 400, h: 21 },
      content: { x: 40, y: 200, w: 400, h: 21 },
    }),
  ]);
}

describe('the collision scan cannot stop early and call it clean (REGRESSION)', () => {
  it('compares a pair whose first rectangle is not its topmost one', () => {
    const { findings, counts } = findTextDefects(rectsOutOfOrder(), {});
    assert.equal(counts.pairs, 1, 'the pair was never compared; the scan stopped early');
    assert.deepEqual(
      findings.map((finding) => finding.check),
      ['collision'],
    );
  });

  it('the OLD sort key would have skipped it, which is why this fixture exists', () => {
    // The discarded `rects[0].y` ordering, to show the bug rather than only assert the fix.
    const { boxes } = rectsOutOfOrder();
    const byFirstRect = [...boxes].sort((a, b) => a.rects[0].y - b.rects[0].y);
    const lowest = Math.max(...byFirstRect[0].rects.map((r) => r.y + r.h));
    assert.equal(byFirstRect[0].sel, 'header > p', 'the paragraph must sort first under the old key');
    assert.ok(
      byFirstRect[1].rects[0].y > lowest,
      'the old key must trigger the early exit here, or this fixture proves nothing',
    );
    const topOf = (b) => Math.min(...b.rects.map((r) => r.y));
    const byTop = [...boxes].sort((a, b) => topOf(a) - topOf(b));
    assert.equal(byTop[0].sel, 'header > span.prl-mark');
    assert.ok(topOf(byTop[1]) <= Math.max(...byTop[0].rects.map((r) => r.y + r.h)));
  });
});

describe('what is NOT a defect', () => {
  it('ignores two elements in different positioned layers (deliberately stacked)', () => {
    const stacked = collapsedCoachRow();
    stacked.boxes[1].flow = 50; // the value sits in a positioned layer the label does not
    const { findings } = findTextDefects(stacked, {});
    assert.ok(
      !findings.some((finding) => finding.check === 'collision'),
      'two elements in different layers overlap on purpose',
    );
    assert.ok(
      findings.some((finding) => finding.check === 'squeezed'),
      'the collapsed column is still a collapsed column',
    );
  });

  it('ignores an ancestor overlapping its own descendant', () => {
    const nested = collapsedCoachRow();
    nested.boxes[0].i = 99;
    nested.boxes[0].end = 200; // now an ancestor of the value
    const { findings } = findTextDefects(nested, {});
    assert.ok(!findings.some((finding) => finding.check === 'collision'));
  });

  it('ignores content wider than a block that scrolls horizontally', () => {
    const scroller = collapsedCoachRow();
    scroller.boxes[0].blockScrolls = true;
    const { findings, counts } = findTextDefects(scroller, {});
    assert.ok(!findings.some((finding) => finding.check === 'squeezed'));
    assert.ok(!findings.some((finding) => finding.check === 'escapes'));
    assert.equal(counts.scrollExcused, 1);
  });

  it('does NOT excuse a collapsed column because some ancestor scrolls (REGRESSION)', () => {
    // A scrolling ancestor must not excuse a zero-width column. The Coach rail has one.
    const inRail = collapsedCoachRow();
    inRail.boxes[0].scrollHost = 374;
    const { findings } = findTextDefects(inRail, {});
    assert.ok(findings.some((finding) => finding.check === 'squeezed'));
  });

  it('ignores text truncated on purpose with an ellipsis', () => {
    const truncated = collapsedCoachRow();
    truncated.boxes[0].ellipsis = true;
    const { findings, counts } = findTextDefects(truncated, {});
    assert.ok(!findings.some((finding) => finding.check === 'escapes'));
    assert.equal(counts.ellipsisExcused, 1);
  });

  it('absorbs the letter-space a tracked uppercase label adds after its last glyph', () => {
    // Measured 0.96px on `.prl-stat__unit` at 12px/0.08em, on a correct row.
    const tracked = healthyRow();
    tracked.boxes[0].rects[0].w = tracked.boxes[0].pad.w + 0.96;
    const { findings } = findTextDefects(tracked, {});
    assert.deepEqual(findings, []);
  });
});

describe('text cut off by an ancestor that hides overflow', () => {
  const clipped = () =>
    measurement(
      [
        box({
          i: 20,
          end: 21,
          sel: 'header > h1',
          text: 'The curriculum',
          rects: [{ x: 40, y: 100, w: 145.33, h: 40 }],
          pad: { x: 40, y: 100, w: 145.33, h: 40 },
          content: { x: 40, y: 100, w: 145.33, h: 40 },
          word: { text: 'curriculum', width: 100 },
        }),
      ],
      {
        clippers: [
          { i: 19, end: 40, sel: 'header.prl-learn-page__head', pad: { x: 40, y: 90, w: 90, h: 60 } },
        ],
      },
    );

  it('reports the glyphs beyond the clip, and names the ancestor doing it', () => {
    const { findings, counts } = findTextDefects(clipped(), {});
    const finding = findings.find((f) => f.check === 'clipped');
    assert.ok(finding !== undefined, `nothing reported: ${JSON.stringify(findings)}`);
    assert.equal(finding.past, 55.33);
    assert.match(finding.clipper, /prl-learn-page__head/u);
    assert.equal(counts.clipTests, 1);
  });

  it('says nothing when the text fits inside the clip', () => {
    const fits = clipped();
    fits.clippers[0].pad.w = 300;
    const { findings, counts } = findTextDefects(fits, {});
    assert.deepEqual(findings, []);
    assert.equal(counts.clipTests, 1, 'the test must have been performed and passed, not skipped');
  });

  it('says nothing about text that is not inside the clipper at all', () => {
    const elsewhere = clipped();
    elsewhere.boxes[0].i = 90;
    elsewhere.boxes[0].end = 91;
    const { findings, counts } = findTextDefects(elsewhere, {});
    assert.deepEqual(findings, []);
    assert.equal(counts.clipTests, 0);
  });
});

/**
 * The `bordered-spill` control as Chrome measured it at 1440px: a 480px paragraph inside a 200px
 * banner. Its glyphs stay inside the paragraph's own box, so only the banner's border is crossed.
 */
function spilledBanner() {
  return measurement(
    [
      box({
        i: 31,
        end: 32,
        sel: 'main > div.prl-legal__banner > p',
        text: 'Passages carrying this marker are placeholders written by the people who built t',
        rects: [
          { x: 438.11, y: 509.95, w: 430.22, h: 17 },
          { x: 438.11, y: 533.95, w: 475.95, h: 17 },
          { x: 438.11, y: 629.95, w: 174.5, h: 17 },
        ],
        pad: { x: 438.11, y: 506.95, w: 480, h: 144 },
        content: { x: 438.11, y: 506.95, w: 480, h: 144 },
      }),
    ],
    {
      frames: [
        { i: 30, end: 33, sel: 'main > div.prl-legal__banner', border: BANNER, left: true, right: true },
      ],
    },
  );
}
const BANNER = { x: 413.11, y: 450.45, w: 200, h: 225.5 };

describe('text painted across the frame drawn around it', () => {
  it('reports the glyphs past the border, and names the box that drew it', () => {
    const { findings, counts } = findTextDefects(spilledBanner(), {
      route: '/terms',
      theme: 'dark',
      width: 1440,
    });
    assert.deepEqual(
      findings.map((f) => f.check),
      ['spills'],
      'the paragraph fits its own box, so nothing but the frame can see this',
    );
    assert.equal(findings[0].side, 'right');
    assert.equal(findings[0].past, 300.95);
    assert.match(findings[0].frame, /prl-legal__banner$/u);
    assert.match(formatFinding(findings[0]), /SPILLS .*\n.*300\.95px past the right edge drawn by/u);
    assert.equal(counts.frameTests, 1);
  });

  it('says nothing when the glyphs stay inside, or cross an edge the frame does not draw', () => {
    const fits = spilledBanner();
    fits.frames[0].border = { ...BANNER, w: 560 };
    assert.deepEqual(findTextDefects(fits, {}).findings, []);
    assert.equal(findTextDefects(fits, {}).counts.frameTests, 1, 'measured and clear, not skipped');
    const leftOnly = spilledBanner();
    leftOnly.frames[0].right = false;
    assert.deepEqual(findTextDefects(leftOnly, {}).findings, []);
  });

  it('judges against the innermost frame only', () => {
    const nested = spilledBanner();
    nested.frames.push({
      i: 1,
      end: 90,
      sel: 'main',
      border: { x: 0, y: 0, w: 1440, h: 900 },
      left: true,
      right: true,
    });
    assert.equal(findTextDefects(nested, {}).findings[0]?.frame, 'main > div.prl-legal__banner');
    const inner = spilledBanner();
    inner.frames.push({ i: 31, end: 32, sel: 'p', border: inner.boxes[0].pad, left: true, right: true });
    assert.deepEqual(findTextDefects(inner, {}).findings, []);
  });

  it('excuses text in its own absolute layer, scrolled, clipped or truncated inside the frame', () => {
    for (const excuse of [
      (m) => Object.assign(m.boxes[0], { layer: 31 }),
      (m) => Object.assign(m.boxes[0], { scrollHost: 30 }),
      (m) => Object.assign(m.boxes[0], { ellipsis: true }),
      (m) => m.clippers.push({ i: 30, end: 33, sel: 'div', pad: BANNER }),
    ]) {
      const excused = spilledBanner();
      excuse(excused);
      const result = findTextDefects(excused, {});
      assert.ok(!result.findings.some((f) => f.check === 'spills'), JSON.stringify(result.findings));
    }
    const layered = spilledBanner();
    layered.boxes[0].layer = 30;
    assert.ok(
      findTextDefects(layered, {}).findings.some((f) => f.check === 'spills'),
      'the frame IS the layer',
    );
  });

  it('a clipper wider than the frame does not hide the spill (REGRESSION)', () => {
    const wide = spilledBanner();
    wide.clippers.push({ i: 31, end: 32, sel: 'p', pad: wide.boxes[0].pad });
    const result = findTextDefects(wide, {});
    assert.equal(result.findings.find((f) => f.check === 'spills')?.past, 300.95);
    const cut = clippedRects(wide.boxes[0].rects, [{ pad: { x: 500, y: 0, w: 100, h: 1 } }]);
    assert.deepEqual(
      cut.map((r) => [r.x, r.w]),
      [
        [500, 100],
        [500, 100],
        [500, 100],
      ],
    );
    assert.deepEqual(clippedRects(wide.boxes[0].rects, [{ pad: { x: 0, y: 0, w: 400, h: 1 } }]), []);
  });

  it('nearestFrame and drawnEdges are the parts the rule is built from', () => {
    const [text] = spilledBanner().boxes;
    assert.equal(nearestFrame(text, []), null);
    assert.equal(nearestFrame(text, [{ i: 40, end: 50 }]), null);
    const open = drawnEdges({ border: BANNER, left: false, right: true });
    assert.ok(Math.abs(open.x + open.w - 613.11) < 1e-6, 'the drawn right edge stays where it was');
    assert.ok(open.x < -1000);
  });
});

describe('which edges of a box a reader sees', () => {
  const edges = (overrides) => ({
    borderLeftWidth: '0px',
    borderLeftStyle: 'none',
    borderLeftColor: 'rgb(0, 0, 0)',
    borderRightWidth: '0px',
    borderRightStyle: 'none',
    borderRightColor: 'rgb(0, 0, 0)',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    ...overrides,
  });
  const solid = {
    borderLeftWidth: '1px',
    borderLeftStyle: 'solid',
    borderRightWidth: '1px',
    borderRightStyle: 'solid',
  };

  it('colorAlpha reads every form Chrome computes', () => {
    assert.equal(colorAlpha('rgb(20, 24, 31)'), 1);
    assert.equal(colorAlpha('rgba(0, 0, 0, 0)'), 0);
    assert.equal(colorAlpha('rgba(255, 255, 255, 0.06)'), 0.06);
    assert.equal(colorAlpha('rgb(20 24 31 / 0.5)'), 0.5);
    assert.equal(colorAlpha('color(srgb 1 1 1 / 40%)'), 0.4);
    assert.equal(colorAlpha('transparent'), 0);
  });

  it('a drawn border marks its side, and a hidden, zero or transparent one does not', () => {
    assert.deepEqual(frameSides(edges(solid), 'rgb(1, 1, 1)'), { left: true, right: true });
    assert.deepEqual(frameSides(edges({ ...solid, borderRightWidth: '0px' }), ''), {
      left: true,
      right: false,
    });
    assert.deepEqual(frameSides(edges({ ...solid, borderLeftStyle: 'hidden' }), ''), {
      left: false,
      right: true,
    });
    const clear = { borderLeftColor: 'rgba(0, 0, 0, 0)', borderRightColor: 'rgba(0, 0, 0, 0)' };
    assert.deepEqual(frameSides(edges({ ...solid, ...clear }), ''), { left: false, right: false });
  });

  it('a fill marks both sides only when it differs from the colour behind it', () => {
    const panel = edges({ backgroundColor: 'rgb(20, 24, 31)' });
    assert.deepEqual(frameSides(panel, 'rgb(12, 14, 18)'), { left: true, right: true });
    assert.deepEqual(frameSides(panel, 'rgb(20, 24, 31)'), { left: false, right: false });
    const veil = edges({ backgroundColor: 'rgba(255, 255, 255, 0.5)' });
    assert.deepEqual(
      frameSides(veil, 'rgba(255, 255, 255, 0.5)'),
      { left: true, right: true },
      'it composites',
    );
    assert.deepEqual(frameSides(edges({}), 'rgb(12, 14, 18)'), { left: false, right: false });
  });
});

/**
 * `/learn/pot-odds`, light, 360px, 200% text: "price = pot / call" in a `pre-wrap` formula line. The
 * 15.81px rectangle after the first line is the space before "call", hanging past the line box.
 */
function formulaLine() {
  return measurement([
    box({
      i: 249,
      end: 250,
      sel: 'pre.prl-formula__expression > span.prl-formula__line > code',
      tag: 'code',
      text: 'price = pot / call',
      rects: [
        { x: 139, y: 10893.75, w: 173.84, h: 30 },
        { x: 312.84, y: 10893.75, w: 15.81, h: 30 },
        { x: 172.7, y: 10930.14, w: 94.83, h: 30 },
      ],
      ink: [
        { x: 139, y: 10893.75, w: 173.84, h: 30 },
        { x: 172.7, y: 10930.14, w: 94.83, h: 30 },
      ],
      pad: { x: 139, y: 10890.75, w: 182.69, h: 72.78 },
      content: { x: 172.71, y: 10890.75, w: 148.97, h: 72.78 },
      word: { text: 'price', width: 79.03, first: true },
    }),
  ]);
}

describe('preserved white space hanging past a wrapped line', () => {
  it('is not counted as glyphs escaping the line (FALSE POSITIVE)', () => {
    const { findings, counts } = findTextDefects(formulaLine(), { route: '/learn/pot-odds', width: 360 });
    assert.deepEqual(findings, [], 'only a space reaches past the line, and a space paints nothing');
    assert.equal(counts.ownBox, 1);
  });

  it('was the whole escape: the same line measured with its space reaches 6.96px out', () => {
    const withSpace = formulaLine();
    withSpace.boxes[0].ink = undefined;
    const escapes = findTextDefects(withSpace, {}).findings.find((f) => f.check === 'escapes');
    assert.equal(escapes?.past, 6.96);
  });

  it('crosses no clip, frame or neighbour either', () => {
    const framed = formulaLine();
    const [line] = framed.boxes;
    framed.frames.push({ i: 248, end: 251, sel: 'span', border: line.pad, left: true, right: true });
    framed.clippers.push({ i: 247, end: 251, sel: 'pre', pad: line.pad });
    const beside = { x: 322, y: 10893.75, w: 30, h: 30 };
    const after = box({ i: 260, end: 261, rects: [beside], pad: beside });
    framed.boxes.push(after);
    assert.deepEqual(findTextDefects(framed, {}).findings, []);
    framed.boxes[0].ink = undefined;
    assert.deepEqual(
      findTextDefects(framed, {})
        .findings.map((f) => f.check)
        .sort(),
      ['clipped', 'collision', 'escapes', 'spills'],
    );
  });

  it('still reports a preserved-space word that really leaves its box', () => {
    const wide = formulaLine();
    wide.boxes[0].ink[0].w = 200;
    const escapes = findTextDefects(wide, {}).findings.find((f) => f.check === 'escapes');
    assert.equal(escapes?.past, 17.31);
  });
});

/**
 * `/learn/pot-odds`, light, 360px, 200% text: "break-even" opens a formula line set with
 * `padding-inline-start: 2ch; text-indent: -2ch`, so it starts 33.71px before the content box.
 */
function hangingIndent() {
  return measurement([
    box({
      i: 247,
      end: 248,
      sel: 'pre.prl-formula__expression > span.prl-formula__line > code',
      tag: 'code',
      text: 'break-even equity = call / (pot + call)',
      rects: [
        { x: 139, y: 10711.8, w: 158.05, h: 30 },
        { x: 172.7, y: 10748.19, w: 126.44, h: 30 },
        { x: 172.7, y: 10784.58, w: 94.83, h: 30 },
        { x: 172.7, y: 10820.97, w: 94.83, h: 30 },
        { x: 172.7, y: 10857.36, w: 79.03, h: 30 },
      ],
      pad: { x: 139, y: 10708.8, w: 182.69, h: 181.95 },
      content: { x: 172.71, y: 10708.8, w: 148.97, h: 181.95 },
      word: { text: 'break-even', width: 158.05, first: true },
      later: { text: 'equity', width: 94.83, first: false },
      indent: -33.71,
    }),
  ]);
}

describe('a hanging indent', () => {
  it('gives the first line the room it opens, so its first word is not squeezed (FALSE POSITIVE)', () => {
    const { findings } = findTextDefects(hangingIndent(), {});
    assert.deepEqual(findings, [], '158.05px of word on a first line 182.68px long fits');
  });

  it('was the whole squeeze: without the indent the word is 9.08px short', () => {
    const flat = hangingIndent();
    flat.boxes[0].indent = undefined;
    const squeezed = findTextDefects(flat, {}).findings.find((f) => f.check === 'squeezed');
    assert.equal(squeezed?.short, 9.08);
    assert.equal(squeezed?.has, 148.97);
  });

  it('gives a later line no extra room: a wide word there is still squeezed', () => {
    const later = hangingIndent();
    later.boxes[0].later = { text: 'break-even', width: 158.05, first: false };
    const squeezed = findTextDefects(later, {}).findings.find((f) => f.check === 'squeezed');
    assert.equal(squeezed?.has, 148.97, 'a continuation line starts at the content box');
    assert.equal(squeezed?.short, 9.08);
  });

  it('takes room away from the first line when the indent is positive', () => {
    const pushed = hangingIndent();
    Object.assign(pushed.boxes[0], { indent: 33.71, word: { text: 'break-even', width: 140, first: true } });
    const squeezed = findTextDefects(pushed, {}).findings.find((f) => f.check === 'squeezed');
    assert.equal(squeezed?.has, 115.26);
  });

  /** The hanging-indent block with its words folded as the walker folds them, line by line. */
  const folded = (indent, words) => {
    const widest = { word: null, opening: null, later: null };
    for (const [text, rects] of words) foldWord(widest, text, rects, 10708.8);
    const page = hangingIndent();
    Object.assign(page.boxes[0], { indent, ...widest });
    return findTextDefects(page, {}).findings.filter((f) => f.check === 'squeezed');
  };
  const line = (n, width) => ({ top: 10708.8 + 36.39 * n, width, height: 30 });

  it('judges a wrapped word by the line its widest piece is on, not its first (REGRESSION)', () => {
    // "a-" ends the long first line, and "verylongpart" on the next has only the content box.
    const squeezed = folded(-33.71, [
      ['some', [line(0, 60)]],
      ['a-verylongpart', [line(0, 20), line(1, 170)]],
    ]);
    assert.deepEqual(
      squeezed.map((f) => [f.word, f.has, f.short]),
      [['a-verylongpart', 148.97, 21.03]],
    );
  });

  it('judges the first line by its own room when a wider word sits on a later one', () => {
    // A positive indent: "Opening" has 115.26px on the first line, the 140px word below has 148.97.
    const squeezed = folded(33.71, [
      ['Opening', [line(0, 130)]],
      ['widest', [line(2, 140)]],
    ]);
    assert.deepEqual(
      squeezed.map((f) => [f.word, f.has]),
      [['Opening', 115.26]],
    );
    assert.deepEqual(folded(-33.71, [['fits', [line(0, 170)]]]), [], 'the first line has 182.68px');
  });
});

describe('a text-indent that names hanging or each-line', () => {
  it('is read as its length and its keywords, never as a plain length', () => {
    assert.deepEqual(parseTextIndent('-32px hanging', 300), { px: -32, keywords: true });
    assert.deepEqual(parseTextIndent('each-line 10%', 300), { px: 30, keywords: true });
    assert.deepEqual(parseTextIndent('10% hanging each-line', 300), { px: 30, keywords: true });
    assert.deepEqual(parseTextIndent('-33.71px', 300), { px: -33.71, keywords: false });
    assert.deepEqual(parseTextIndent('0px', 300), { px: 0, keywords: false });
  });

  it('gives no line extra room and takes it from every line, since which lines it moves is unknown', () => {
    const hanging = hangingIndent();
    Object.assign(hanging.boxes[0], { indentKeyword: true, later: undefined });
    const squeezed = findTextDefects(hanging, {}).findings.find((f) => f.check === 'squeezed');
    assert.equal(squeezed?.has, 148.97, 'a negative hanging indent opens no line');
    const pushed = hangingIndent();
    Object.assign(pushed.boxes[0], {
      indent: 20,
      indentKeyword: true,
      word: { text: 'equity', width: 140 },
      later: undefined,
    });
    assert.equal(findTextDefects(pushed, {}).findings.find((f) => f.check === 'squeezed')?.has, 128.97);
  });
});

/**
 * `/review`, light, 360px, 200% text. The row's `minmax(0, 1fr) auto` track left the result cell
 * 0px wide and `overflow-wrap: break-word` stood its label one letter a line. The label is
 * `aria-hidden` (the column header names it for a screen reader) and is painted all the same.
 */
function reviewRow() {
  return {
    ...measurement([
      box({
        i: 220,
        end: 221,
        sel: 'tbody > tr > td.prl-review-table__when',
        tag: 'td',
        text: '17 Aug 2026, 18:42 UTC',
        rects: [
          { x: 90, y: 2776.19, w: 15.92, h: 31 },
          { x: 90, y: 2818.19, w: 15.92, h: 31 },
          { x: 90, y: 2860.19, w: 19.09, h: 31 },
        ],
        pad: { x: 90, y: 2771.19, w: 0, h: 756 },
        content: { x: 90, y: 2771.19, w: 0, h: 756 },
        word: { text: 'UTC', width: 20.48 },
        broken: [
          { text: '17', pieces: ['1', '7'] },
          { text: 'Aug', pieces: ['A', 'u', 'g'] },
          { text: 'UTC', pieces: ['U', 'T', 'C'] },
        ],
      }),
    ]),
    ariaHidden: [
      box({
        i: 236,
        end: 237,
        sel: 'tr > td.prl-review-table__net > span.prl-review-table__cell-label',
        tag: 'span',
        text: 'Result',
        rects: [
          { x: 90, y: 2310.59, w: 19.17, h: 28 },
          { x: 90, y: 2349.59, w: 14.5, h: 28 },
          { x: 90, y: 2388.59, w: 13.52, h: 28 },
          { x: 90, y: 2427.59, w: 14.89, h: 28 },
          { x: 90, y: 2466.59, w: 6.13, h: 28 },
          { x: 90, y: 2505.59, w: 7.98, h: 28 },
        ],
        pad: { x: 90, y: 2305.59, w: 0, h: 234 },
        content: { x: 90, y: 2305.59, w: 0, h: 234 },
        word: { text: 'Result', width: 19.17 },
        broken: [{ text: 'Result', pieces: ['R', 'e', 's', 'u', 'l', 't'] }],
      }),
    ],
  };
}

/**
 * The `letter-by-letter` control as Chrome measured it at 1024px: a 20.61px column, wider than any
 * letter in it, so the widest piece (20.39px) fits and `squeezed` has nothing to say.
 */
function tornParagraph() {
  return measurement([
    box({
      i: 150,
      end: 151,
      sel: 'div.prl-learn-page > header.prl-learn-page__head > p.prl-learn-page__lead',
      text: 'Seventeen lessons, numbered in the order the ideas depend on one another, and th',
      rects: [
        { x: 40, y: 224.11, w: 12.11, h: 20 },
        { x: 40, y: 251.11, w: 18.94, h: 20 },
        { x: 40, y: 278.11, w: 20, h: 20 },
      ],
      pad: { x: 40, y: 221.11, w: 20.61, h: 3618 },
      content: { x: 40, y: 221.11, w: 20.61, h: 3618 },
      word: { text: 'lessons,', width: 20.39 },
      broken: [
        { text: 'Seventeen', pieces: ['S', 'ev', 'en', 'te', 'en'] },
        { text: 'follows', pieces: ['fol', 'lo', 'w', 's'] },
      ],
    }),
  ]);
}

describe('a word broken letter by letter', () => {
  it('reports the stacked "Result" on /review, aria-hidden or not (REGRESSION)', () => {
    const { findings, counts } = findTextDefects(reviewRow(), { route: '/review', width: 360, scale: 2 });
    const broken = findings.filter((f) => f.check === 'broken');
    assert.deepEqual(
      broken.map((f) => [f.word, f.ariaHidden]),
      [
        ['17', false],
        ['Result', true],
      ],
    );
    assert.deepEqual(broken[1].pieces, ['R', 'e', 's', 'u', 'l', 't']);
    assert.match(
      formatFinding(broken[1]),
      /BROKEN .*\(aria-hidden\)\n.*"Result" is torn over 6 lines: R \| e/u,
    );
    assert.equal(counts.breakTests, 4, 'every word on two lines, in the cell and the hidden label');
  });

  it('says "at least" when the page sent only the first pieces of a longer word', () => {
    const finding = { check: 'broken', route: '/review', theme: 'light', width: 360, sel: 'td', text: '' };
    const many = Array.from({ length: 80 }, () => 'a');
    assert.match(formatFinding({ ...finding, word: 'a', pieces: many }), /torn over at least 80 lines/u);
    assert.match(formatFinding({ ...finding, word: 'Result', pieces: ['R', 'e'] }), /torn over 2 lines/u);
  });

  it('judges aria-hidden text for nothing else: its overlaps are often decorative', () => {
    const { findings } = findTextDefects(reviewRow(), {});
    for (const finding of findings) {
      if (finding.check !== 'broken') assert.doesNotMatch(finding.sel, /cell-label/u);
    }
  });

  it('catches a column a letter wide, where squeezed is silent because every piece fits', () => {
    const { findings } = findTextDefects(tornParagraph(), { route: '/learn', width: 1024 });
    assert.deepEqual(
      findings.map((f) => f.check),
      ['broken'],
    );
    assert.equal(findings[0].word, 'Seventeen');
  });

  it('is not excused by a block that scrolls sideways', () => {
    const scroller = tornParagraph();
    scroller.boxes[0].blockScrolls = true;
    assert.deepEqual(
      findTextDefects(scroller, {}).findings.map((f) => f.check),
      ['broken'],
    );
  });

  it('leaves a token wrapped across full lines alone, however its breaks were allowed', () => {
    // The deal's Merkle root on /review/hand-0042 at 360px, 200%: `overflow-wrap: anywhere`, six a line.
    const root = ['9e1f07', 'f25216', '506575', 'ad44f6', '2e0827', '411aad', 'b092a9', 'a1fe53', '52df3b'];
    assert.equal(letterByLetter([...root, '69045b', '1612']), null);
    // At 1024px it wraps 31, 31, 2: a short last line is a full token, not a torn one.
    assert.equal(
      letterByLetter(['9e1f07f25216506575ad44f62e08274', '11aadb092a9a1fe5352df3b69045b16', '12']),
      null,
    );
    // The same root in a column two characters wide is unreadable, and `anywhere` does not excuse it.
    assert.notEqual(letterByLetter(['9e', '1f', '07', 'f2', '52']), null);
  });

  it('is not cleared by one piece of three characters or more (REGRESSION)', () => {
    assert.deepEqual(letterByLetter(['Br', 'illi', 'an', 't']), ['Br', 'illi', 'an', 't']);
    assert.notEqual(letterByLetter(['R', 'e', 's', 'u', 'l', 'ti', 'lli', 'ng']), null);
    assert.notEqual(letterByLetter(['ab', 'cdef', 'gh']), null, 'two of three pieces are short');
    assert.equal(letterByLetter(['abcdef', 'gh']), null, 'one short piece of two is a last line');
    assert.equal(letterByLetter(['abcdef', 'ghijkl', 'mn']), null, 'one short piece of three');
  });

  it('judges only the full lines where the browser fills, since the ends are leftovers', () => {
    assert.equal(letterByLetter(['ex', 'traordinari', 'ly'], true), null);
    assert.notEqual(letterByLetter(['Br', 'illi', 'an', 't'], true), null, '"an" filled a whole line');
    assert.equal(letterByLetter(['ex', 'traordin', 'arily'], true), null);
    assert.notEqual(letterByLetter(['Br', 'il', 'li', 'ant'], true), null);
    assert.notEqual(letterByLetter(['abcd', 'ef', 'gh', 'i', 'jklm'], true), null);
  });

  it('keeps a one-character tail out of the short-piece rule', () => {
    // `/learn/sample-size-and-risk-of-ruin` at 360px, 200%.
    assert.equal(letterByLetter(['reachin', 'g']), null);
    assert.equal(letterByLetter(['sensible', '.']), null);
  });

  it('counts a break after a hyphen, dash or slash as the text own, and judges each side of it', () => {
    assert.equal(letterByLetter(['(open-', 'raise)']), null);
    assert.equal(letterByLetter(['a-', 'b']), null);
    assert.deepEqual(letterByLetter(['br', 'ea', 'k-', 'ev', 'en']), ['br', 'ea', 'k-']);
    assert.deepEqual(letterByLetter(['d', 'o', 'c', 's', '/', 'T', 'H']), ['d', 'o', 'c', 's', '/']);
    assert.equal(letterByLetter(['a\u200b', 'b']), null);
  });

  it('needs three pieces where the browser itself splits words to fill a line', () => {
    // Under `word-break: break-all` "the" at a line end is "t" and "he", which is filling, not tearing.
    assert.equal(letterByLetter(['t', 'he'], true), null);
    assert.notEqual(letterByLetter(['t', 'he']), null);
    assert.deepEqual(letterByLetter(['U', 'T', 'C'], true), ['U', 'T', 'C']);
    const filled = tornParagraph();
    filled.boxes[0].broken = [{ text: 'the', pieces: ['th', 'e'] }];
    filled.boxes[0].fills = true;
    assert.deepEqual(findTextDefects(filled, {}).findings, []);
  });

  it('counts the words it judged, so a dead line count or piece split examines nothing (REGRESSION)', () => {
    // What the walker sends when lineCount never finds a second line, and when piecesOf never splits.
    const deadLines = measurement([box({ broken: [] }), box({ broken: [] })]);
    assert.equal(findTextDefects(deadLines, {}).counts.breakTests, 0);
    const deadPieces = measurement([box({ broken: [{ text: 'Result', pieces: ['Result'] }] })]);
    assert.equal(findTextDefects(deadPieces, {}).counts.breakTests, 0);
    const problems = coverageFailures({
      ...FULL_UNGATED_RUN,
      detector: { ...FULL_UNGATED_RUN.detector, breakTests: 0 },
    });
    assert.match(problems.join('\n'), /only 0 words on two lines or more judged/u);
    // A torn word is reported once, and the words after it are still counted.
    assert.equal(findTextDefects(tornParagraph(), {}).counts.breakTests, 2);
  });

  it('counts a box the walker sent no break data for as unexamined', () => {
    const { counts } = findTextDefects(measurement([box({})]), {});
    assert.equal(counts.breakTests, 0);
    const exempted = tornParagraph();
    exempted.boxes[0].exempt = [0];
    const rules = [{ check: 'broken', selector: '.prl-learn-page__lead', why: 'because' }];
    const result = findTextDefects(exempted, {}, rules);
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.usedExemptions, [0]);
  });
});

describe('mid-word tears', () => {
  it('finds the segment crossing the break even when punctuation or other word parts are on its line', () => {
    assert.deepEqual(segmentsCrossingBreaks(['aggres', 'sive.'], []), [[0, 10]]);
    assert.deepEqual(segmentsCrossingBreaks(['3-bett', 'ing'], []), [[2, 9]]);
    assert.deepEqual(segmentsCrossingBreaks(['no-', 'furt', 'her-', 'bett', 'ing'], []), [
      [3, 10],
      [11, 18],
    ]);
    assert.deepEqual(segmentsCrossingBreaks(['Cafe\u0301', 'teria'], []), [[0, 10]]);
    assert.deepEqual(segmentsCrossingBreaks(['10', '0BB'], []), [[0, 5]]);
  });

  it('leaves authored breaks and a drawn automatic hyphen alone', () => {
    for (const mark of '/._-:?&=@\u200b') {
      assert.deepEqual(segmentsCrossingBreaks([`a${mark}`, 'b'], []), [], mark);
      assert.equal(letterByLetter([`a${mark}`, 'b']), null, mark);
    }
    assert.deepEqual(segmentsCrossingBreaks(['sensible', '.'], []), []);
    assert.deepEqual(segmentsCrossingBreaks(['aggres\u00ad', 'sive.'], [true]), []);
    assert.deepEqual(segmentsCrossingBreaks(['aggres\u00ad', 'sive.'], [false]), [[0, 11]]);
    assert.deepEqual(segmentsCrossingBreaks(['foundat', 'ions'], [true]), []);
    assert.deepEqual(segmentsCrossingBreaks(['found', 'at', 'ions'], [false, true]), [[0, 11]]);
  });

  it('measures split segments in prose, links, paths and identifiers with the same offsets', () => {
    assert.deepEqual(segmentsCrossingBreaks(['bet/chec', 'k-raise'], []), [[4, 9]]);
    assert.deepEqual(segmentsCrossingBreaks(['risk/rew', 'ard/vari', 'ance'], []), [
      [5, 11],
      [12, 20],
    ]);
    assert.deepEqual(segmentsCrossingBreaks(['stac', 'k-', 'to-', 'pot'], []), [[0, 5]]);
    assert.deepEqual(segmentsCrossingBreaks(['someone', '@exampl', 'e.com'], []), [[8, 15]]);
    assert.deepEqual(segmentsCrossingBreaks(['a.k.a.aggres', 'sive'], []), [[6, 16]]);
  });

  const reports = (pieces, segmentWidth, fills = false) => {
    const word = { text: pieces.join(''), pieces, segmentWidth };
    const page = measurement([box({ broken: [word], fills })]);
    return findTextDefects(page, {}).findings.some((finding) => finding.check === 'broken');
  };

  it('reports torn prose where neither piece overflows its box (REGRESSION)', () => {
    assert.equal(reports(['aggres', 'sive.'], 96), true, 'aggressive. was torn into two long pieces');
    assert.equal(reports(['Fundamen', 'talist'], 98), true);
    assert.equal(reports(['reachin', 'g'], 78), true);
    assert.equal(reports(['abcdef', 'ghijkl', 'mn'], 98), true);
    assert.equal(reports(['winner-ta', 'ke-all'], 40, true), true);
    assert.equal(reports(['3-bett', 'ing'], 80, true), true);
    assert.equal(reports(['stack-to-p', 'ot'], 30, true), true);
  });

  it('reports only when a split segment can fit on an unindented line', () => {
    for (const pieces of [
      ['bet/chec', 'k-raise'],
      ['prl.tour.dism', 'issed'],
      ['aggres', 'sive.'],
    ]) {
      assert.equal(reports(pieces, 100), true, pieces.join('|'));
      assert.equal(reports(pieces, 100.01), false, pieces.join('|'));
    }
    assert.equal(reports(['bet/', 'check-', 'raise'], undefined), false);
  });

  it('requires each browser control to reproduce the advertised tear', () => {
    for (const id of ['word-halves', 'compound-tear', 'digit-word-tear', 'slash-compound-tear']) {
      const control = CONTROLS.find((entry) => entry.id === id);
      assert.ok(control?.tear, id);
      const { word, pieces } = control.tear;
      assert.equal(pieces.join(''), word);
      assert.ok(pieces.every((piece) => piece.length > 2));
      assert.equal(letterByLetter(pieces), null);
      assert.equal(letterByLetter(pieces, true), null);
      assert.equal(judgeControl(control, [{ word, pieces }]).caught, true);
      assert.equal(judgeControl(control, [{ word, pieces: ['a', 'b'] }]).caught, false);
      assert.equal(judgeControl(control, [{ word: 'elsewhere', pieces }]).caught, false);
    }
  });
});

describe('the page itself', () => {
  it('reports a document that scrolls sideways', () => {
    const wide = healthyRow();
    wide.page = { scrollWidth: 412, clientWidth: 360, innerWidth: 360, rootFontSize: 16 };
    const { findings } = findTextDefects(wide, { route: '/', theme: 'dark', width: 360 });
    const finding = findings.find((f) => f.check === 'page');
    assert.ok(finding !== undefined);
    assert.equal(finding.past, 52);
    assert.match(formatFinding(finding), /scrolls sideways/u);
  });

  it('reports 2px of sideways scroll, which the scenario link on /learn/counting-outs made (REGRESSION)', () => {
    const nudged = healthyRow();
    nudged.page = { scrollWidth: 362, clientWidth: 360, innerWidth: 360, rootFontSize: 16 };
    const { findings } = findTextDefects(nudged, {
      route: '/learn/counting-outs',
      theme: 'dark',
      width: 360,
    });
    assert.equal(findings.find((f) => f.check === 'page')?.past, 2);
  });
});

describe('exemptions', () => {
  const rules = [{ check: 'squeezed', selector: '.whatever', why: 'because' }];

  it('suppresses only the check they name, and only for the element that matched', () => {
    const withRule = collapsedCoachRow();
    withRule.boxes[0].exempt = [0];
    const { findings, usedExemptions } = findTextDefects(withRule, {}, rules);
    assert.ok(!findings.some((finding) => finding.check === 'squeezed'));
    assert.ok(
      findings.some((finding) => finding.check === 'escapes'),
      'an exemption for one check must not silence the others',
    );
    assert.deepEqual(usedExemptions, [0]);
  });

  it('a rule that matched nothing anywhere fails the gate (REGRESSION)', () => {
    const problems = exemptionFailures(exemptionReport([{ scale: 1, narrowed: false }], {}, rules));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /matched nothing/u);
    assert.deepEqual(exemptionFailures(exemptionReport([{ scale: 1 }], { 0: 3 }, rules)), []);
  });

  it('a pass that does not say whether it was narrowed is held to its rules', () => {
    assert.equal(exemptionReport([{}], {}, rules)[0].status, 'stale');
  });

  // The radar labels were the last rule; since the plot gives way to larger text they clip nowhere.
  it('ships none', () => {
    assert.deepEqual(EXEMPTIONS, []);
  });
});

/** A rule above 100% text, held to the clipper it names, as the radar labels' rule was. */
const LABEL_RULES = [
  {
    check: 'clipped',
    selector: 'text.prl-radar__label',
    also: ['prl-radar'],
    aboveScale: 1,
    why: 'a fixture: the label clipped by its own radar, at a text size above 100% only',
  },
];
const RADAR_RULE = 0;
const RADAR = 'article.prl-legend-card > div.prl-radar.prl-legend-radar > svg.prl-radar__svg';

function radarLabel(clipperSel = RADAR) {
  const label = { x: 395.5, y: 140, w: 9, h: 20 };
  return measurement(
    [
      box({
        i: 300,
        end: 301,
        sel: 'svg.prl-radar__svg > g.prl-radar__labels > text.prl-radar__label.prl-index',
        tag: 'text',
        text: '04',
        rects: [label],
        pad: label,
        word: { text: '04', width: 9 },
        exempt: [RADAR_RULE],
      }),
    ],
    {
      clippers: [{ i: 298, end: 302, sel: clipperSel, pad: { x: 100, y: 0, w: 300, h: 300 } }],
      page: {
        scrollWidth: 768,
        clientWidth: 768,
        innerWidth: 768,
        rootFontSize: 32,
        headerHeight: 109,
        headerSticks: true,
        scrollPaddingStart: 125,
      },
    },
  );
}

describe('an exemption above a text size, held to the clipper it names', () => {
  const defects = (m, context) => findTextDefects(m, context, LABEL_RULES);
  const clippedAt = (m, context) => defects(m, context).findings.filter((f) => f.check === 'clipped');

  it('suppresses the label clipped by its own radar at 200% text, and counts it', () => {
    const result = defects(radarLabel(), { route: '/legends', width: 768, scale: 2 });
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.usedExemptions, [RADAR_RULE]);
    assert.deepEqual(result.suppressed, { [RADAR_RULE]: 1 });
  });

  it('still reports the same finding at 100% text, or with no size given (REGRESSION)', () => {
    assert.equal(clippedAt(radarLabel(), { route: '/legends', width: 768, scale: 1 })[0]?.past, 4.5);
    assert.equal(clippedAt(radarLabel(), { route: '/legends', width: 768 }).length, 1);
    assert.deepEqual(defects(radarLabel(), { scale: 1 }).usedExemptions, []);
  });

  it('still reports the label cut off by an ancestor that is not the radar', () => {
    const byCard = radarLabel('section.prl-legend-section > div.prl-legend-grid > article.prl-legend-card');
    assert.equal(clippedAt(byCard, { scale: 2 }).length, 1);
  });

  it('suppresses no other shape on the same label', () => {
    const framed = radarLabel();
    framed.clippers = [];
    framed.frames.push({
      i: 298,
      end: 302,
      sel: RADAR,
      border: { x: 100, y: 0, w: 300, h: 300 },
      left: true,
      right: true,
    });
    const checks = defects(framed, { scale: 2 }).findings.map((f) => f.check);
    assert.deepEqual(checks, ['spills']);
  });

  it('is held to having matched by a full pass above 100%, and said aloud when none ran', () => {
    const report = (argv, suppressed) =>
      exemptionReport(sweepPasses(parseArgs(argv)), suppressed, LABEL_RULES)[RADAR_RULE].status;
    assert.equal(report([], { [RADAR_RULE]: 312 }), 'used');
    assert.equal(report([], {}), 'stale', 'the default run reaches the rule through its large-text pass');
    assert.equal(report(['--text-scale', '2'], {}), 'stale');
    assert.equal(report(['--text-scale', '1'], {}), 'unreached', 'a 100% run cannot use it');
    assert.equal(report(['--routes', '/learn'], {}), 'unreached', 'a narrowed run cannot prove it stale');
    const stale = exemptionReport(sweepPasses(parseArgs([])), {}, LABEL_RULES);
    assert.match(exemptionFailures(stale)[0], /text\.prl-radar__label\) matched nothing/u);
  });

  it('prints its reason and what it suppressed', () => {
    const [used] = exemptionReport(sweepPasses(parseArgs([])), { [RADAR_RULE]: 312 }, LABEL_RULES);
    assert.match(formatExemption(used), /^clipped text\.prl-radar__label above 100% text: 312 finding/u);
    assert.match(formatExemption(used), /why: a fixture/u);
    const [unreached] = exemptionReport(sweepPasses(parseArgs(['--text-scale', '1'])), {}, LABEL_RULES);
    assert.match(formatExemption(unreached), /not reached/u);
  });
});

/** The 100% text pass of the 2026-12-09 sweep without gated age-check servers. */
const FULL_UNGATED_RUN = {
  measurements: 250,
  measurementsWanted: 250,
  textBoxes: 45504,
  detector: { ownBox: 45504, clipTests: 4280, frameTests: 32930, pairs: 38032, breakTests: 218 },
  routesLoaded: 50,
  routesWanted: 50,
  usedExemptions: new Set(),
};

/** 62 routes, light only, 360px only, 200% text: the shape of a small CI pass, measured the same day. */
const ONE_WIDTH_ONE_THEME = {
  measurements: 62,
  measurementsWanted: 62,
  textBoxes: 8761,
  detector: { ownBox: 8761, clipTests: 780, frameTests: 5166, pairs: 1648, breakTests: 648 },
  routesLoaded: 62,
  routesWanted: 62,
  usedExemptions: new Set(),
};

describe('a sweep of nothing is not a pass', () => {
  const healthy = FULL_UNGATED_RUN;

  it('a full sweep of this app clears every floor', () => {
    assert.deepEqual(coverageFailures(healthy), []);
  });

  it('the default run is held at least as hard as main held it, in both passes (REGRESSION)', () => {
    // verify passes --start, which is the run these floors were measured on.
    const passes = sweepPasses(parseArgs(['--start'], {}));
    assert.deepEqual(passCoverageFailures(passes, [FULL_UNGATED_RUN, LARGE_TEXT_RUN]), []);
    // 5% of the pairs and 20% of the clip and frame tests cleared the per-measurement rates.
    const thinned = (run, share) => ({
      ...run,
      detector: {
        ...run.detector,
        pairs: Math.floor(run.detector.pairs * 0.05),
        clipTests: Math.floor(run.detector.clipTests * share),
        frameTests: Math.floor(run.detector.frameTests * share),
      },
    });
    const problems = passCoverageFailures(passes, [
      thinned(FULL_UNGATED_RUN, 0.2),
      thinned(LARGE_TEXT_RUN, 0.2),
    ]);
    assert.equal(problems.length, 6, problems.join('\n'));
    assert.match(problems[0], /^100% text pass: only 856 text blocks .*clipping ancestor \(floor 2000 /u);
    assert.match(problems.join('\n'), /100% text pass: only 1901 pairs .*\(floor 12501 /u);
    // main's fixed floors for the full 100% sweep, before they were scaled.
    const main = { textBoxes: 5000, ownBox: 8000, clipTests: 2000, frameTests: 8000, pairs: 8000 };
    for (const [key, floor] of Object.entries(main)) {
      const held = coverageChecks(FULL_UNGATED_RUN, passes[0].floors).find((c) => c.key === key);
      assert.ok(
        held.floor >= floor,
        `${key} is held to ${String(held.floor)}, below main's ${String(floor)}`,
      );
    }
  });

  it('a narrowed run is held to floors scaled to its size, never the default run floors', () => {
    for (const argv of [
      ['--routes', '/legends'],
      ['--routes', '/age-check?next=/play'],
      ['--widths', '360'],
      ['--themes', 'dark'],
      ['--text-scale', '2'],
    ]) {
      for (const pass of sweepPasses(parseArgs(argv))) assert.equal(pass.floors, null, argv.join(' '));
    }
    assert.ok(sweepPasses(parseArgs(['--no-self-test'])).every((pass) => pass.floors !== null));
    for (const { floor } of coverageChecks({ measurementsWanted: 1, textBoxes: 0, detector: {} })) {
      assert.ok(floor >= 1, 'a floor of zero would pass a sweep of nothing');
    }
  });

  it('a run of one width and one theme is held to its own size, not refused (REGRESSION)', () => {
    // The fixed floors asked every run for 100 measurements and 8,000 pairs, so this was refused four times.
    assert.deepEqual(coverageFailures(ONE_WIDTH_ONE_THEME), []);
    assert.equal(coverageFloor('pairs', 62), 496);
    assert.equal(coverageFloor('pairs', 200), 1600);
  });

  it('the floor follows the matrix asked for and is never zero', () => {
    for (const key of ['textBoxes', 'ownBox', 'clipTests', 'frameTests', 'pairs', 'breakTests']) {
      assert.ok(coverageFloor(key, 1) >= 1, `${key} has no floor for a single measurement`);
      assert.equal(coverageFloor(key, 0), 1, `${key} must still ask for something when nothing was asked`);
      assert.ok(coverageFloor(key, 200) > coverageFloor(key, 62));
    }
  });

  it('refuses a run that measured almost nothing', () => {
    const problems = coverageFailures({ ...healthy, measurements: 2, textBoxes: 40 });
    assert.equal(problems.length, 2);
    for (const problem of problems) assert.match(problem, /a sweep of nothing is not a pass/u);
    assert.match(problems[0], /only 2 of 250 page measurement/u);
  });

  it('refuses a sweep that asked for nothing, or reports no matrix at all [empty subject: verdict]', () => {
    const empty = {
      ...healthy,
      measurements: 0,
      measurementsWanted: 0,
      textBoxes: 0,
      detector: { ownBox: 0, clipTests: 0, frameTests: 0, pairs: 0, breakTests: 0 },
    };
    const problems = coverageFailures(empty);
    assert.match(problems[0], /asked for no measurement/u);
    assert.ok(problems.length >= 7, problems.join('\n'));
    const { measurementsWanted: _, ...unsized } = healthy;
    assert.match(coverageFailures(unsized)[0], /asked for no measurement/u);
  });

  it('a run that measured less than it asked cannot lower its own floor', () => {
    // Twelve rich measurements still have to meet the floor based on the matrix asked for.
    const short = { ...healthy, measurements: 12, textBoxes: 10000 };
    const problems = coverageFailures(short);
    assert.match(problems[0], /only 12 of 250/u);
    assert.match(problems[1], /floor 11250 for 250 measurement/u);
  });

  it('refuses a run where a detector examined nothing, even with pages measured', () => {
    // A busy sweep with one detector out of the loop must still fail.
    for (const key of ['ownBox', 'clipTests', 'frameTests', 'pairs', 'breakTests']) {
      const problems = coverageFailures({ ...healthy, detector: { ...healthy.detector, [key]: 0 } });
      assert.equal(problems.length, 1, `${key} at zero must be reported`);
      assert.match(problems[0], /a detector that examined nothing/u);
    }
  });

  it('refuses a narrow run in which a detector examined nothing, naming the floor it missed', () => {
    // `/learn`, dark, 1024px, as measured: no text sits inside a clipping ancestor, no word breaks.
    const learn = {
      measurements: 1,
      measurementsWanted: 1,
      textBoxes: 216,
      detector: { ownBox: 216, clipTests: 0, frameTests: 180, pairs: 146, breakTests: 0 },
      routesLoaded: 1,
      routesWanted: 1,
      usedExemptions: new Set(),
    };
    const problems = coverageFailures(learn);
    assert.equal(problems.length, 2);
    assert.match(problems[0], /only 0 text blocks measured against a clipping ancestor \(floor 4 for 1 /u);
    assert.match(problems[1], /only 0 words on two lines or more judged .*\(floor 1 for 1 /u);
  });

  it('counts a detector missing from the tally as one that examined nothing', () => {
    const { frameTests: _, ...withoutFrames } = healthy.detector;
    const problems = coverageFailures({ ...healthy, detector: withoutFrames });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /frame drawn around them/u);
  });

  it('refuses a run where a route never loaded', () => {
    const problems = coverageFailures({ ...healthy, routesLoaded: 30 });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /20 route\(s\) never loaded/u);
  });
});

describe('the sticky-header scroll-padding budget', () => {
  const shellPage = (headerHeight, scrollPaddingStart, headerSticks = true) => ({
    scrollWidth: 1024,
    clientWidth: 1024,
    innerWidth: 1024,
    rootFontSize: 16,
    headerHeight,
    headerSticks,
    scrollPaddingStart,
  });

  it('fails when the measured header is taller than the space anchors reserve for it', () => {
    const { findings } = findTextDefects(measurement([], { page: shellPage(109, 93) }), {});
    const finding = findings.find((entry) => entry.check === 'header-padding');
    assert.ok(finding !== undefined, `nothing reported: ${JSON.stringify(findings)}`);
    assert.equal(finding.headerHeight, 109);
    assert.equal(finding.scrollPaddingStart, 93);
    assert.equal(finding.short, 16);
  });

  it('passes when the reserved space is at least the measured header', () => {
    const { findings } = findTextDefects(measurement([], { page: shellPage(77, 93) }), {});
    assert.deepEqual(findings, []);
  });

  it('allows a released header to leave only the ordinary anchor gap', () => {
    const { findings } = findTextDefects(measurement([], { page: shellPage(272, 48, false) }), {});
    assert.deepEqual(findings, []);
  });

  it('is loud when the shell header was not measured at all', () => {
    const page = shellPage(null, 93);
    const { findings } = findTextDefects(measurement([], { page }), {});
    assert.ok(findings.some((entry) => entry.check === 'header-padding'));
  });

  it('has a negative control that takes the reserved space away', () => {
    const control = CONTROLS.find((entry) => entry.id === 'header-padding');
    assert.ok(control !== undefined, 'no control makes the header taller than its scroll padding');
    assert.equal(control.expect, 'header-padding');
    assert.ok(ROUTES.includes(control.route));
    assert.ok(WIDTHS.includes(control.width));
    assert.match(control.css, /scroll-padding-block-start/u);
  });
});

describe('geometry', () => {
  it('intersection is zero for rectangles that only touch', () => {
    assert.deepEqual(intersection({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 }), {
      dx: 0,
      dy: 0,
      area: 0,
    });
  });

  it('a real overlap needs area, width and a share of the height', () => {
    const a = { x: 0, y: 0, w: 100, h: 16 };
    assert.equal(isRealOverlap(intersection(a, { x: 0, y: 0, w: 100, h: 16 }), a, a), true);
    const grazing = { x: 0, y: 15, w: 100, h: 16 };
    assert.equal(isRealOverlap(intersection(a, grazing), a, grazing), false);
    const sliver = { x: 99, y: 0, w: 100, h: 16 };
    assert.equal(isRealOverlap(intersection(a, sliver), a, sliver), false);
  });

  it('escapeAmount reports the worst side and nothing when the text fits', () => {
    const inside = escapeAmount([{ x: 10, y: 0, w: 50, h: 16 }], { x: 0, y: 0, w: 100, h: 16 });
    assert.deepEqual(inside, { amount: 0, side: '' });
    const over = escapeAmount([{ x: 10, y: 0, w: 120, h: 16 }], { x: 0, y: 0, w: 100, h: 16 });
    assert.deepEqual(over, { amount: 30, side: 'right' });
    const under = escapeAmount([{ x: -12, y: 0, w: 50, h: 16 }], { x: 0, y: 0, w: 100, h: 16 });
    assert.deepEqual(under, { amount: 12, side: 'left' });
  });
});

describe('the scope of the sweep', () => {
  it('covers the five widths the brief names, both themes and every route', () => {
    for (const width of [360, 768, 1024, 1440, 1920]) {
      assert.ok(WIDTHS.includes(width), `${String(width)} is not swept`);
    }
    assert.deepEqual(THEMES, ['dark', 'light']);
    assert.ok(ROUTES.includes('/play?state=decision'), 'the route the defect was on must be swept');
    assert.ok(ROUTES.includes('/play?state=complete'));
    assert.ok(ROUTES.length >= 12, `only ${String(ROUTES.length)} route(s) are swept`);
  });

  it('covers the undealt table in layout, painted contrast and the accessibility tree (REGRESSION)', () => {
    const path = '/play?state=undealt';
    assert.ok(ROUTES.includes(path), 'the undealt table is missing from layout');
    assert.ok(LARGE_TEXT_PHONE_ROUTES.includes(path), 'the undealt table is missing at 360px and 200% text');
    assert.ok(PAINTED_ROUTES.includes(path), 'the undealt table is missing from painted contrast');
    const table = JOURNEYS.find(({ key }) => key === 'table');
    const route = table?.routes.find((route) => route.path === path);
    assert.ok(route, 'the undealt table is missing from the accessibility tree journey');
    assert.ok(!route.cards && !route.interact, 'the undealt table has neither cards nor a decision');
  });

  it('covers the enrolment refusal in the text sweep and the accessibility tree', () => {
    const path = '/play?state=enrolment-refused';
    assert.ok(ROUTES.includes(path), 'the enrolment refusal is missing from layout');
    assert.ok(LARGE_TEXT_PHONE_ROUTES.includes(path), 'the enrolment refusal is missing at 360px and 200%');
    const control = CONTROLS.find((entry) => entry.route === path);
    assert.equal(control?.expect, 'clipped', 'clipped text in the refusal must fail the layout audit');

    const table = JOURNEYS.find(({ key }) => key === 'table');
    const route = table?.routes.find((entry) => entry.path === path);
    assert.ok(route?.expect, 'the AX audit must verify that the refusal is on the page');
    assert.deepEqual(route.liveRegions, [{ politeness: 'assertive', atLeast: 1 }]);
    assert.ok(!route.cards && !route.interact, 'a learner refused a seat has no cards or decision');
  });

  it('covers both seated-reader fixture states in the browser gates', () => {
    const table = JOURNEYS.find(({ key }) => key === 'table');
    for (const [path, cards] of [
      ['/play?state=undealt-reader', false],
      ['/play?state=seated-out', true],
    ]) {
      assert.ok(ROUTES.includes(path), `${path} is missing from layout`);
      assert.ok(LARGE_TEXT_PHONE_ROUTES.includes(path), `${path} is missing at 360px and 200% text`);
      assert.ok(PAINTED_ROUTES.includes(path), `${path} is missing from painted contrast`);
      const route = table?.routes.find((entry) => entry.path === path);
      assert.ok(route, `${path} is missing from the accessibility tree journey`);
      assert.equal(Boolean(route.cards), cards, `${path} has the wrong card audit`);
      assert.ok(!route.interact, `${path} has no decision to drive`);
    }
  });

  it('the matrix is every combination, and a narrowed one is smaller', () => {
    const full = sweepMatrix(parseArgs(['--start'], {})).filter((cell) => cell.scale === 1);
    const plain = full.filter((cell) => cell.state === undefined);
    assert.equal(plain.length, ROUTES.length * THEMES.length * WIDTHS.length);
    const gated = full.filter((cell) => cell.state !== undefined);
    assert.equal(gated.length, AGE_GATE_PAGES.length * THEMES.length * WIDTHS.length);
    const unasked = sweepMatrix(parseArgs([], {})).filter((cell) => cell.state !== undefined);
    assert.equal(unasked.length, 0, 'a run that did not ask for the gated servers still measured them');
    assert.ok(full.length >= 100, `${String(full.length)} measurements is not a sweep`);
    const narrow = sweepMatrix(parseArgs(['--routes', '/learn', '--widths', '360', '--themes', 'dark']));
    assert.deepEqual(narrow, [{ route: '/learn', theme: 'dark', width: 360, scale: 1 }]);
  });

  it('every check has a negative control that runs on every invocation', () => {
    const covered = new Set(CONTROLS.map((control) => control.expect));
    for (const check of CHECKS) {
      assert.ok(covered.has(check), `${check} has no negative control, so nobody has seen it fire`);
    }
    for (const control of CONTROLS) {
      const swept =
        ROUTES.includes(control.route) ||
        AGE_GATE_PAGES.some((page) => page.route === control.route && page.state === control.state);
      assert.ok(swept, `${control.id} runs on a route the gate does not sweep`);
      assert.ok(WIDTHS.includes(control.width));
      assert.match(control.css, /\{/u);
    }
    assert.match(CONTROLS[0].css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*auto/u);
    assert.equal(CONTROLS[0].route, '/play?state=decision');
  });
});

describe('the age check with the gate on', () => {
  const cells = (argv) => sweepMatrix(parseArgs(['--start', ...argv], {}));

  it('measures the question, the refusal and a misread setting, and leaves the unset page in place', () => {
    assert.ok(ROUTES.includes('/age-check'));
    assert.deepEqual(
      AGE_GATE_PAGES.map((page) => page.state),
      ['question', 'refused', 'error'],
    );
    assert.equal(
      AGE_GATE_PAGES.find((page) => page.state === 'refused').route.includes('declined=yes'),
      true,
    );
    assert.notEqual(
      AGE_GATE_PAGES.find((page) => page.state === 'question').origin,
      AGE_GATE_PAGES.find((page) => page.state === 'error').origin,
    );
    const gated = cells([]).filter((cell) => cell.state !== undefined);
    assert.ok(gated.length > 0);
    assert.ok(gated.every((cell) => cell.route.startsWith('/age-check?')));
    assert.deepEqual(
      cells(['--routes', '/age-check']).map((cell) => cell.route),
      Array.from({ length: cells(['--routes', '/age-check']).length }, () => '/age-check'),
    );
    assert.deepEqual(
      [...new Set(cells(['--routes', '/age-check?next=/play']).map((cell) => cell.state))],
      ['question', 'error'],
    );
  });

  it('has a negative control that overlaps text on the gated question', () => {
    const control = CONTROLS.find((entry) => entry.id === 'age-gate-overlap');
    assert.ok(control);
    assert.equal(control.expect, 'collision');
    assert.equal(control.origin, 'age-gate');
    assert.equal(control.state, 'question');
    assert.equal(control.route, AGE_GATE_PAGES.find((page) => page.state === 'question').route);
    const finding = {
      check: 'collision',
      route: control.route,
      state: 'question',
      theme: 'dark',
      width: 1024,
      sel: 'form.prl-gate__form',
      text: 'I am 21 or older',
      other: 'p.prl-gate__caveat',
      otherText: 'self-declaration',
      area: 40,
      dx: 20,
      dy: 8,
    };
    assert.match(formatFinding(finding), /\/age-check\?next=\/play {2}question {2}dark {2}1024px/u);
  });
});

describe('a run that did not ask for the gated age check', () => {
  const states = (options) => [
    ...new Set(sweepMatrix(options).flatMap((cell) => (cell.state === undefined ? [] : [cell.state]))),
  ];

  it('skips the gated cells and the overlap control, and says what was not measured', () => {
    // Putting both origins back into ageGateOrigins() measures these cells and this test fails.
    const options = parseArgs([], {});
    assert.deepEqual(states(options), []);
    assert.equal(
      controlsFor(options).some((control) => control.id === 'age-gate-overlap'),
      false,
    );
    const covered = new Set(controlsFor(options).map((control) => control.expect));
    for (const check of CHECKS) assert.ok(covered.has(check), `${check} lost its control`);
    assert.equal(
      ageGateSkipLine(options),
      'not measured: gated /age-check (question, refused, error) and control age-gate-overlap — ' +
        'neither PRL_LAYOUT_AGE_GATE_ORIGIN nor PRL_LAYOUT_AGE_GATE_ERROR_ORIGIN is set, and ' +
        '--start was not passed',
    );
    assert.equal(ageGateSkipLine(parseArgs(['--no-self-test'], {})).includes('age-gate-overlap'), false);
  });

  it('holds that run to the floors from before those cells existed, not the higher table', () => {
    const passes = sweepPasses(parseArgs([], {}));
    assert.deepEqual(passes[0].floors, {
      textBoxes: 14225,
      ownBox: 14225,
      clipTests: 2000,
      frameTests: 10153,
      pairs: 12012,
      breakTests: 78,
    });
    assert.deepEqual(passes[1].floors, {
      textBoxes: 5507,
      ownBox: 5507,
      clipTests: 570,
      frameTests: 3877,
      pairs: 2199,
      breakTests: 76,
    });
    const started = sweepPasses(parseArgs(['--start'], {}));
    assert.deepEqual(started[0].floors, {
      textBoxes: 14735,
      ownBox: 14735,
      clipTests: 2000,
      frameTests: 10371,
      pairs: 12501,
      breakTests: 84,
    });
    assert.deepEqual(started[1].floors, {
      textBoxes: 5678,
      ownBox: 5678,
      clipTests: 571,
      frameTests: 3954,
      pairs: 2263,
      breakTests: 82,
    });
    assert.ok(passes[0].floors.pairs < started[0].floors.pairs);
    assert.equal(ageGateSkipLine(parseArgs(['--start'], {})), null);
  });

  it('scales the floors by the share of gated states the caller named', () => {
    // One state is the misread setting; two are the question and the refusal.
    assert.equal(runFloors('main', 1).pairs, 12175);
    assert.equal(runFloors('main', 2).pairs, 12338);
    assert.equal(runFloors('large-text', 1).clipTests, 570);
    assert.equal(runFloors('large-text', 2).breakTests, 80);
    for (const passId of ['main', 'large-text']) {
      const none = runFloors(passId, 0);
      const some = runFloors(passId, 1);
      const most = runFloors(passId, 2);
      const all = runFloors(passId, 3);
      for (const key of Object.keys(all)) {
        assert.ok(some[key] >= none[key] && some[key] <= all[key], `${passId} ${key} left the range`);
        assert.ok(most[key] >= some[key] && most[key] <= all[key], `${passId} ${key} left the range`);
      }
    }
    const one = parseArgs([], { PRL_LAYOUT_AGE_GATE_ERROR_ORIGIN: 'http://127.0.0.1:9' });
    assert.deepEqual(sweepPasses(one)[0].floors, runFloors('main', 1));
    const two = parseArgs(['--age-gate-url', 'http://127.0.0.1:9'], {});
    assert.deepEqual(sweepPasses(two)[0].floors, runFloors('main', 2));
  });

  it('measures an origin the caller named, and only that origin, without --start', () => {
    const byEnv = parseArgs([], { PRL_LAYOUT_AGE_GATE_ORIGIN: 'http://127.0.0.1:9' });
    assert.deepEqual(states(byEnv), ['question', 'refused']);
    assert.equal(byEnv.ageGateUrl, 'http://127.0.0.1:9');
    assert.equal(
      controlsFor(byEnv).some((control) => control.id === 'age-gate-overlap'),
      true,
    );
    assert.match(ageGateSkipLine(byEnv), /gated \/age-check \(error\) — PRL_LAYOUT_AGE_GATE_ERROR_ORIGIN/u);
    assert.equal(ageGateSkipLine(byEnv).includes('age-gate-overlap'), false);

    const byFlag = parseArgs(['--age-gate-error-url', 'http://127.0.0.1:10'], {});
    assert.deepEqual(states(byFlag), ['error']);
    assert.equal(
      controlsFor(byFlag).some((control) => control.id === 'age-gate-overlap'),
      false,
    );
    assert.match(ageGateSkipLine(byFlag), /question, refused/u);
    assert.match(ageGateSkipLine(byFlag), /control age-gate-overlap/u);
    assert.match(ageGateSkipLine(byFlag), /PRL_LAYOUT_AGE_GATE_ORIGIN is not set/u);

    const both = parseArgs([], {
      PRL_LAYOUT_AGE_GATE_ORIGIN: 'http://127.0.0.1:9',
      PRL_LAYOUT_AGE_GATE_ERROR_ORIGIN: 'http://127.0.0.1:10',
    });
    assert.deepEqual(states(both), ['question', 'refused', 'error']);
    assert.equal(ageGateSkipLine(both), null);
    assert.equal(originBlank(parseArgs([], { PRL_LAYOUT_AGE_GATE_ORIGIN: '   ' })), true);
  });

  it('a narrowed run scales its per-measurement floors when the gated cells are left out', () => {
    const without = sweepMatrix(parseArgs(['--widths', '360'], {})).length;
    const withStart = sweepMatrix(parseArgs(['--widths', '360', '--start'], {})).length;
    assert.ok(without < withStart, `${String(without)} is not smaller than ${String(withStart)}`);
    assert.ok(coverageFloor('pairs', without) < coverageFloor('pairs', withStart));
    assert.ok(sweepPasses(parseArgs(['--widths', '360'], {})).every((pass) => pass.floors === null));
  });
});

function originBlank(options) {
  return (
    sweepMatrix(options).every((cell) => cell.state === undefined) &&
    options.ageGateUrl === 'http://127.0.0.1:3466'
  );
}

// The 200% text pass of the 2026-12-09 sweep without gated age-check servers.
const LARGE_TEXT_RUN = {
  measurements: 100,
  measurementsWanted: 100,
  textBoxes: 17559,
  detector: { ownBox: 17559, clipTests: 1712, frameTests: 12609, pairs: 7438, breakTests: 202 },
  routesLoaded: 50,
  routesWanted: 50,
};

describe('the large-text pass', () => {
  // `--start` is how verify measures this pass, gated cells included.
  const cells = (argv) => sweepMatrix(parseArgs(['--start', ...argv], {}));
  const large = (argv) => cells(argv).filter((cell) => cell.scale !== 1);

  it('the default run also measures every route at 200% text, light, at 768, 1024 and 1440', () => {
    const extra = large([]).filter((cell) => cell.width !== 360 && cell.state === undefined);
    assert.equal(extra.length, ROUTES.length * 3, 'the default run has no large-text pass');
    assert.deepEqual([...new Set(extra.map((cell) => cell.scale))], [2]);
    assert.deepEqual([...new Set(extra.map((cell) => cell.theme))], ['light']);
    assert.deepEqual([...new Set(extra.map((cell) => cell.width))], [768, 1024, 1440]);
    assert.deepEqual([...new Set(extra.map((cell) => cell.route))], ROUTES);
    const gatedWide = large([]).filter((cell) => cell.width !== 360 && cell.state !== undefined);
    assert.equal(gatedWide.length, AGE_GATE_PAGES.length * 3);
    const total =
      (ROUTES.length + AGE_GATE_PAGES.length) * (THEMES.length * WIDTHS.length + 3) +
      LARGE_TEXT_PHONE_ROUTES.length +
      AGE_GATE_PAGES.length;
    assert.equal(cells([]).length, total);
  });

  it('and the routes clean there at 360px, where content wider than a phone fits 768 (REGRESSION)', () => {
    // The twelve-track grid below 600px puts 560px of /lab in the window: 768 and 1024 hold it.
    const phone = large([]).filter((cell) => cell.width === 360 && cell.state === undefined);
    assert.deepEqual(
      phone.map((cell) => cell.route),
      LARGE_TEXT_PHONE_ROUTES,
    );
    const gatedPhone = large([]).filter((cell) => cell.width === 360 && cell.state !== undefined);
    assert.deepEqual(
      gatedPhone.map((cell) => cell.state),
      AGE_GATE_PAGES.map((page) => page.state),
    );
    assert.ok(phone.every((cell) => cell.theme === 'light' && cell.scale === 2));
    // Every route has to fit at 360px and 200% text with hyphenation off.
    for (const route of [
      '/',
      '/learn',
      '/learn/pot-odds',
      '/learn/counting-outs',
      '/learn/glossary',
      '/play',
      '/play?state=undealt',
      '/play?state=undealt-reader',
      '/play?state=seated-out',
      '/play?state=decision',
      '/play?state=complete',
      '/lab',
      '/lab/fl-same-cards-under-the-gun',
      '/lab/spots',
      '/lab/spots/edit?from=fl-same-cards-under-the-gun',
      '/legends',
      '/legends/adaptive-exploiter',
      '/review',
      '/legends/hand-review/demo',
      '/terms',
      '/privacy',
      '/responsible-use',
      '/age-check',
      '/checks',
    ]) {
      assert.ok(LARGE_TEXT_PHONE_ROUTES.includes(route), `${route} is no longer measured at 360px`);
    }
    for (const route of LARGE_TEXT_PHONE_ROUTES) assert.ok(ROUTES.includes(route), `${route} is not swept`);
    const [, pass] = sweepPasses(parseArgs(['--start'], {}));
    assert.match(pass.also[0].why, /360px/u, 'the run prints why these routes and no others');
  });

  it('measures the 360px cell with hyphenation off, and no other cell (REGRESSION)', () => {
    // CI's Linux Chrome may have no dictionary, so a word that fits only hyphenated passes only locally.
    assert.equal(NO_HYPHENATION, '* { hyphens: manual !important; }');
    const [main, pass] = sweepPasses(parseArgs(['--start'], {}));
    const hyphenOff = pass.also.filter((block) => block.unhyphenated === true);
    assert.ok(hyphenOff.length >= 1);
    for (const block of hyphenOff) assert.deepEqual(block.widths, [LARGE_TEXT.phoneWidth]);
    const routePhone = hyphenOff.find((block) => block.origin === undefined);
    assert.deepEqual(routePhone.routes, LARGE_TEXT_PHONE_ROUTES);
    const gatedPhone = hyphenOff.filter((block) => block.origin !== undefined);
    assert.deepEqual(
      gatedPhone.flatMap((block) => block.pages.map((page) => page.state)),
      AGE_GATE_PAGES.map((page) => page.state),
    );
    for (const block of [...passBlocks(main), passBlocks(pass)[0]]) assert.notEqual(block.unhyphenated, true);
    for (const block of pass.also) {
      if (block.unhyphenated === true) continue;
      assert.notEqual(block.widths[0], LARGE_TEXT.phoneWidth);
    }
  });

  it('has a negative control measured as that cell is: a word that fits only hyphenated', () => {
    const control = CONTROLS.find((entry) => entry.unhyphenated === true);
    assert.ok(control, 'no negative control is measured with hyphenation off');
    assert.equal(control.expect, 'squeezed');
    assert.ok(LARGE_TEXT_PHONE_ROUTES.includes(control.route));
    assert.equal(control.width, LARGE_TEXT.phoneWidth);
    assert.equal(control.scale, LARGE_TEXT.scale);
    assert.ok(LARGE_TEXT.themes.includes(control.theme));
    // Without `normal` the word breaks mid-word instead, which no check reports.
    assert.match(control.css, /hyphens: auto; overflow-wrap: normal;/u);
  });

  it('measures at 360px only the phone routes --routes keeps', () => {
    const [phone, other] = LARGE_TEXT_PHONE_ROUTES;
    assert.deepEqual(
      large(['--routes', phone]).map((cell) => `${cell.route} ${String(cell.width)}`),
      [`${phone} 768`, `${phone} 1024`, `${phone} 1440`, `${phone} 360`],
    );
    assert.ok(!large(['--routes', phone]).some((cell) => cell.route === other), `${other} was measured`);
  });

  it('follows --routes, so one route can be checked the way the gate checks it', () => {
    assert.deepEqual(large(['--routes', '/terms']), [
      { route: '/terms', theme: 'light', width: 768, scale: 2 },
      { route: '/terms', theme: 'light', width: 1024, scale: 2 },
      { route: '/terms', theme: 'light', width: 1440, scale: 2 },
      { route: '/terms', theme: 'light', width: 360, scale: 2 },
    ]);
    assert.deepEqual(
      sweepPasses(parseArgs(['--routes', '/terms'])).map((pass) => pass.narrowed),
      [true, true],
    );
  });

  it('is replaced by exactly the matrix --text-scale, --widths or --themes names', () => {
    const asked = cells(['--text-scale', '2', '--themes', 'light', '--widths', '768,1024']);
    const named = (ROUTES.length + AGE_GATE_PAGES.length) * 2;
    assert.equal(asked.length, named, 'the cells a --text-scale run named, and no more');
    assert.ok(asked.every((cell) => cell.scale === 2));
    assert.ok(cells(['--text-scale', '1']).every((cell) => cell.scale === 1));
    assert.ok(cells(['--text-scale', '1.5']).every((cell) => cell.scale === 1.5));
    assert.deepEqual(large(['--widths', '360']), []);
    assert.deepEqual(large(['--themes', 'dark']), []);
    assert.deepEqual(
      sweepPasses(parseArgs(['--text-scale', '2'])).map((pass) => [pass.scale, pass.narrowed]),
      [[2, false]],
    );
  });

  it('cannot borrow coverage from the 100% pass (REGRESSION)', () => {
    const passes = sweepPasses(parseArgs(['--start'], {}));
    const unclipped = { ...LARGE_TEXT_RUN, detector: { ...LARGE_TEXT_RUN.detector, clipTests: 0 } };
    const problems = passCoverageFailures(passes, [FULL_UNGATED_RUN, unclipped]);
    assert.equal(problems.length, 1, '4,280 clip tests at 100% must not cover a pass with none');
    assert.match(
      problems[0],
      /^200% text pass: only 0 text blocks .*clipping ancestor \(floor 571 for 100 /u,
    );
    assert.deepEqual(passCoverageFailures(passes, [FULL_UNGATED_RUN, LARGE_TEXT_RUN]), []);
  });

  it('is a large size Chrome can set, in a theme and widths the audit knows', () => {
    assert.ok(LARGE_TEXT.scale > 1);
    assert.doesNotThrow(() => parseArgs(['--text-scale', String(LARGE_TEXT.scale)]));
    for (const theme of LARGE_TEXT.themes) assert.ok(THEMES.includes(theme));
    for (const width of LARGE_TEXT.widths) assert.ok(WIDTHS.includes(width));
  });

  it('holds its own cells to the coverage floors, as its first run measured them', () => {
    const { floors } = sweepPasses(parseArgs(['--start'], {}))[1];
    assert.deepEqual(coverageFailures(LARGE_TEXT_RUN, floors), []);
    const unclipped = { ...LARGE_TEXT_RUN, detector: { ...LARGE_TEXT_RUN.detector, clipTests: 100 } };
    assert.match(
      coverageFailures(unclipped, floors)[0],
      /only 100 text blocks .*clipping ancestor \(floor 571 for 100 /u,
    );
    assert.match(coverageFailures(unclipped)[0], /\(floor 400 for 100 /u, 'the same cells, narrowed');
  });
});

describe('the large-text negative control', () => {
  const header = CONTROLS.find((control) => control.id === 'header-px-breakpoint');
  const styles = ['apps/web/src/styles/nav.css', 'apps/web/src/app/globals.css'].map((path) =>
    readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'),
  );

  it('puts the desktop header back under px breakpoints, at the pass size and a pass cell', () => {
    assert.ok(header !== undefined, 'no control re-creates the header that only 200% text catches');
    assert.equal(header.expect, 'page');
    assert.equal(header.scale, LARGE_TEXT.scale);
    assert.ok(LARGE_TEXT.themes.includes(header.theme));
    assert.ok(LARGE_TEXT.widths.includes(header.width));
    assert.ok(ROUTES.includes(header.route));
    assert.match(header.css, /\.prl-shell__header-inner \{ grid-template-columns: auto 1fr auto; \}/u);
    assert.doesNotMatch(header.css, /\d+(\.\d+)?em\)/u, 'an em condition would move with the text');
  });

  it('mirrors breakpoints the stylesheets still state in em, so it re-creates their px forms', () => {
    const px = [...header.css.matchAll(/min-width: (\d+)px/gu)].map((m) => Number(m[1]));
    assert.deepEqual(px, [600, 860]);
    for (const width of px) {
      const em = `(min-width: ${String(width / 16)}em)`;
      assert.ok(
        styles.some((css) => css.includes(em)),
        `${em} is no longer in the stylesheets`,
      );
    }
    assert.ok(styles[0].includes('grid-template-columns: auto 1fr auto;'));
  });

  it('counts only when caught at its size and silent at 100% text', () => {
    const page = [{ check: 'page' }];
    assert.deepEqual(judgeControl(header, page, []), { caught: true, why: '' });
    assert.deepEqual(judgeControl(header, page, page), { caught: false, why: 'fires at 100% text' });
    assert.deepEqual(judgeControl(header, page, undefined).caught, false, 'never measured at 100%');
    assert.deepEqual(judgeControl(header, [], []), { caught: false, why: 'missed' });
  });

  it('every control with its own size needs more than 100%, and the others need no second look', () => {
    for (const control of CONTROLS.filter((c) => c.scale !== undefined)) assert.ok(control.scale > 1);
    const plain = CONTROLS.find((control) => control.id === 'coach-track');
    assert.equal(plain.scale, undefined);
    assert.equal(judgeControl(plain, [{ check: 'squeezed' }], undefined).caught, true);
  });
});

describe("the audit's own Chrome", () => {
  it('takes a port and a profile from the environment, or its own defaults', () => {
    assert.deepEqual(chromeTarget({ PRL_LAYOUT_CDP_PORT: '9985', PRL_LAYOUT_PROFILE: 'scratch/p' }), {
      port: 9985,
      profile: 'scratch/p',
    });
  });

  // Two gates whose `9650 + pid % 140` ports met attached to each other's Chrome on CI.
  it('lets Chrome pick its port in a profile of its own by default', () => {
    assert.deepEqual(chromeTarget({}), { port: 0, freshProfile: 'prl-text-layout-audit-' });
  });

  it('refuses an empty or non-numeric port and an empty profile at start', () => {
    for (const bad of ['', ' ', 'abc', '99x', '0', '70000', '-1', '9985.5']) {
      assert.throws(() => chromeTarget({ PRL_LAYOUT_CDP_PORT: bad }), /PRL_LAYOUT_CDP_PORT/u, `"${bad}"`);
    }
    // Chrome given an empty --user-data-dir opens the user's own profile.
    for (const bad of ['', '  ']) {
      assert.throws(() => chromeTarget({ PRL_LAYOUT_PROFILE: bad }), /PRL_LAYOUT_PROFILE is set but empty/u);
    }
  });
});

describe('the command line', () => {
  it('refuses combinations that would leave nothing to measure', () => {
    assert.throws(() => parseArgs(['--controls-only', '--no-self-test']), /nothing to run/u);
    assert.throws(() => parseArgs(['--themes', 'sepia']), /dark and light/u);
    assert.throws(() => parseArgs(['--widths', '10']), /at least 200/u);
    assert.throws(() => parseArgs(['--ready-timeout', '0']), /positive whole number/u);
    assert.throws(() => parseArgs(['--nonsense']), /unknown option/u);
    assert.throws(() => parseArgs(['--routes']), /needs a value/u);
  });

  it('refuses an empty list, which would ask for a sweep of nothing', () => {
    assert.throws(() => parseArgs(['--routes', ',']), /--routes was given an empty list/u);
    assert.throws(() => parseArgs(['--themes', '']), /--themes was given an empty list/u);
    assert.throws(() => parseArgs(['--widths', '']), /at least 200/u);
  });

  it('self-test is on unless it is turned off', () => {
    assert.equal(parseArgs([]).selfTest, true);
    assert.equal(parseArgs(['--no-self-test']).selfTest, false);
  });
});

describe("the reader's text size", () => {
  it('is 1 unless asked, and takes Chrome sizes from 1 to 3', () => {
    assert.equal(parseArgs([]).textScale, 1);
    assert.equal(parseArgs(['--text-scale', '2']).textScale, 2);
    assert.equal(parseArgs(['--text-scale', '1.5']).textScale, 1.5);
    assert.equal(parseArgs(['--text-scale', '3']).textScale, 3);
  });

  it('refuses a size out of range, one that is not a number, and one Chrome cannot set exactly', () => {
    for (const bad of ['0.5', '0', '3.5', '4', '-2']) {
      assert.throws(() => parseArgs(['--text-scale', bad]), /from 1 to 3/u, `${bad} was accepted`);
    }
    for (const bad of ['big', '', '2x', 'NaN', 'Infinity']) {
      assert.throws(() => parseArgs(['--text-scale', bad]), /from 1 to 3/u, `${bad} was accepted`);
    }
    // 1.3 is 20.8px, and Page.setFontSizes takes whole pixels.
    assert.throws(() => parseArgs(['--text-scale', '1.3']), /sixteenths/u);
    assert.throws(() => parseArgs(['--text-scale']), /needs a value/u);
  });

  it('accepts the 320px reflow width', () => {
    assert.deepEqual(parseArgs(['--widths', '320,360']).widths, [320, 360]);
  });

  it('sends Chrome whole pixels for both faces', () => {
    assert.deepEqual(fontSizesFor(1), { standard: 16, fixed: 13 });
    assert.deepEqual(fontSizesFor(2), { standard: 32, fixed: 26 });
    assert.deepEqual(fontSizesFor(1.5), { standard: 24, fixed: 20 });
  });
});

/** A DevTools socket that answers every call, refusing the ones `refuse` picks as Chrome does. */
class FakeSocket {
  sent = [];
  #onMessage = [];

  constructor(refuse = () => false) {
    this.refuse = refuse;
  }

  addEventListener(type, listener) {
    if (type === 'message') this.#onMessage.push(listener);
  }

  send(text) {
    const call = JSON.parse(text);
    this.sent.push(call);
    const reply = this.refuse(call, this.sent.length)
      ? { id: call.id, error: { code: -32601, message: `'${call.method}' wasn't found` } }
      : { id: call.id, result: {} };
    queueMicrotask(() => {
      for (const listener of this.#onMessage) listener({ data: JSON.stringify(reply) });
    });
  }
}

/** Returns a value from the expression, so a test can see which page script a call site ran. */
class AnsweringSocket {
  sent = [];
  #onMessage = [];

  constructor(answer) {
    this.answer = answer;
  }

  addEventListener(type, listener) {
    if (type === 'message') this.#onMessage.push(listener);
  }

  send(text) {
    const call = JSON.parse(text);
    this.sent.push(call);
    const value = this.answer(call);
    queueMicrotask(() => {
      const reply = { id: call.id, result: { result: { value } } };
      for (const listener of this.#onMessage) listener({ data: JSON.stringify(reply) });
    });
  }
}

describe("Chrome's text size setting", () => {
  const fontCalls = (socket) =>
    socket.sent.filter((call) => call.method === 'Page.setFontSizes').map((call) => call.params.fontSizes);

  it('refuses the run when Chrome refuses a size other than 100%, naming the refusal', async () => {
    const socket = new FakeSocket(() => true);
    const page = new Page(socket);
    await assert.rejects(page.setTextScale(2), /refused Page\.setFontSizes for 200% text .*wasn't found/u);
    assert.equal(page.textScale, 1, 'a refused size must not be reported as the one measured');
  });

  it('sends nothing at 100%, so the default run does not depend on the method at all', async () => {
    const socket = new FakeSocket(() => true);
    const page = new Page(socket);
    await page.setTextScale(1);
    assert.deepEqual(socket.sent, []);
    assert.match(page.textSizeMethod, /default/u);
  });

  it('goes back to 16px and 13px after 200%, and refuses a refused return', async () => {
    const socket = new FakeSocket();
    const page = new Page(socket);
    await page.setTextScale(2);
    await page.setTextScale(1);
    assert.deepEqual(fontCalls(socket), [
      { standard: 32, fixed: 26 },
      { standard: 16, fixed: 13 },
    ]);
    assert.equal(page.textScale, 1);
    const stuck = new Page(new FakeSocket((_, n) => n > 1));
    await stuck.setTextScale(2);
    await assert.rejects(stuck.setTextScale(1), /refused Page\.setFontSizes for 100% text/u);
    assert.equal(stuck.textScale, 2, 'the page is still at 200%, and says so');
  });
});

describe('a page that ignores the reader text size', () => {
  const at = (rootFontSize, scale) => {
    const page = healthyRow();
    page.page = { ...page.page, rootFontSize };
    const context = { route: '/lab', theme: 'light', width: 600 };
    if (scale !== undefined) context.scale = scale;
    return findTextDefects(page, context).findings.filter((f) => f.check === 'unscaled');
  };

  it('is reported when the root stays at 16px under a 200% setting, with both numbers', () => {
    const [finding] = at(16, 2);
    assert.ok(finding !== undefined, 'a 16px root under 32px text was not reported');
    assert.equal(finding.rootFontSize, 16);
    assert.equal(finding.expected, 32);
    assert.equal(finding.scale, 2);
    assert.match(formatFinding(finding), /600px {2}200% text\n.*UNSCALED .*16px where the reader set 32px/u);
  });

  it('is reported for a root pinned in px at the default size too', () => {
    assert.equal(at(10).length, 1);
  });

  it('is reported when the root size could not be read, so a missing measurement cannot pass', () => {
    assert.equal(at(undefined, 2).length, 1);
    assert.equal(at(Number.NaN, 1).length, 1);
  });

  it('says nothing when the root follows the setting', () => {
    assert.deepEqual(at(32, 2), []);
    assert.deepEqual(at(24, 1.5), []);
    assert.deepEqual(at(16), []);
  });
});

describe('a page is measured only once it has settled', () => {
  // The numbers are the frame read the instant setDeviceMetricsOverride returned, on a cold profile
  // at 200% text: home scrolled at 472px in a 360px viewport, and the age-check error page still had
  // 14 animations with its gate short of the width it held a frame later.
  const stale = {
    innerWidth: 360,
    scrollWidth: 472,
    clientWidth: 360,
    rootFontSize: 32,
    fonts: 'loaded',
    hydrated: true,
    animations: 14,
    widthSum: 18000,
    busy: null,
  };
  const settled = {
    innerWidth: 360,
    scrollWidth: 360,
    clientWidth: 360,
    rootFontSize: 32,
    fonts: 'loaded',
    hydrated: true,
    animations: 0,
    widthSum: 23330,
    busy: null,
  };

  /** The call sites are observable only if evaluate returns the sample the expression asked for. */
  function scriptedPage(onPaint) {
    const seen = { paints: 0, order: [], samplers: new Set(), frames: [] };
    const socket = new AnsweringSocket((call) => {
      if (call.method !== 'Runtime.evaluate') return {};
      const expr = String(call.params?.expression ?? '');
      if (expr.includes('requestAnimationFrame')) {
        seen.order.push('frame');
        seen.frames.push(expr);
      }
      if (expr.includes('dataset.theme')) seen.order.push('theme');
      if (expr.includes('widthSum')) seen.order.push('paint');
      if (expr.includes('readyState')) {
        return { ready: 'complete', url: 'http://127.0.0.1:3847/lab/spots/edit?from=x' };
      }
      if (expr.includes('widthSum')) {
        seen.paints += 1;
        seen.samplers.add(expr);
        return onPaint(seen.paints);
      }
      if (expr.includes('adoptedStyleSheets')) return 3;
      return {};
    });
    return { page: new Page(socket), seen };
  }

  /** Two samples read inside one frame always match, so a frame must pass between consecutive samples. */
  function assertFramesApart(order, label) {
    const paints = order.flatMap((kind, at) => (kind === 'paint' ? [at] : []));
    for (let i = 1; i < paints.length; i += 1) {
      const between = order.slice(paints[i - 1] + 1, paints[i]);
      assert.ok(between.includes('frame'), `${label} read two samples in one frame`);
    }
  }

  const spotUrl = 'http://127.0.0.1:3847/lab/spots/edit?from=x';

  it('goto keeps sampling until two settled frames at the width setWidth recorded', async () => {
    const frames = [stale, settled, settled];
    const harness = scriptedPage((n) => frames[n - 1]);
    await harness.page.setWidth(360);
    await harness.page.goto(spotUrl);
    assert.equal(harness.seen.paints, 3, 'goto returned without two settled samples');
    assertFramesApart(harness.seen.order, 'goto');
    // The gate must sample with the shared reader, not a variant that, say, asks only main for aria-busy.
    assert.deepEqual([...harness.seen.samplers], [PAINT_SAMPLE]);
    assert.equal(harness.page.viewportWidth, 360);
  });

  it('goto waits out a header session read that stays busy for longer than 60 frames', async () => {
    const reading = { ...settled, busy: 'span.prl-shell__units-scope' };
    const harness = scriptedPage((n) => (n <= 200 ? reading : settled));
    await harness.page.setWidth(360);
    await harness.page.goto(spotUrl);
    assert.equal(harness.seen.paints, 202);
  });

  // A bare requestAnimationFrame never resolves in a tab whose frames stop, and the CDP call would wait 300 s.
  it('goto waits each frame through the timed frame, never past the deadline', async () => {
    const reading = { ...settled, busy: 'span.prl-shell__units-scope' };
    const harness = scriptedPage((n) => (n <= 5 ? reading : settled));
    await harness.page.setWidth(360);
    await harness.page.goto(spotUrl);
    assert.ok(harness.seen.frames.length >= 5, 'goto waited no frames');
    for (const expr of harness.seen.frames) {
      const prefix = `(${nextPaintFrame})(`;
      assert.ok(expr.startsWith(prefix) && expr.endsWith(')'), `untimed frame: ${expr.slice(0, 80)}`);
      const remaining = Number(expr.slice(prefix.length, -1));
      assert.ok(remaining > 0 && remaining <= LAYOUT_PAINT_LIMITS.deadlineMs, `frame timer ${remaining} ms`);
    }
  });

  it('goto refuses a paint whose viewport is not the width setWidth recorded', async () => {
    const harness = scriptedPage(() => ({ ...settled, innerWidth: 999 }));
    await harness.page.setWidth(360);
    await assert.rejects(() => harness.page.goto(spotUrl), /viewport is 999px, asked for 360px/u);
  });

  it('measure keeps sampling until two settled frames at the width it set', async () => {
    const frames = [stale, settled, settled];
    const harness = scriptedPage((n) => frames[n - 1]);
    const result = await measure(harness.page, '/lab', 'dark', 360);
    assert.equal(harness.seen.paints, 3, 'measure returned without two settled samples');
    assertFramesApart(harness.seen.order, 'measure');
    assert.deepEqual([...harness.seen.samplers], [PAINT_SAMPLE]);
    assert.ok(
      harness.seen.order.indexOf('theme') < harness.seen.order.indexOf('paint'),
      'measure sampled the paint before the theme it measures was applied',
    );
    assert.equal(result.context.width, 360);
    assert.equal(harness.page.viewportWidth, 360);
  });

  it('injectSheet keeps sampling until two settled frames at the recorded viewport', async () => {
    const frames = [stale, settled, settled];
    const harness = scriptedPage((n) => frames[n - 1]);
    await harness.page.setWidth(360);
    await injectSheet(harness.page, 'p { color: red }');
    assert.equal(harness.seen.paints, 3, 'injectSheet returned without two settled samples');
    assertFramesApart(harness.seen.order, 'injectSheet');
    assert.deepEqual([...harness.seen.samplers], [PAINT_SAMPLE]);
    assert.equal(harness.page.viewportWidth, 360);
  });

  it('injectSheet refuses a paint whose viewport is not the width setWidth recorded', async () => {
    const harness = scriptedPage(() => ({ ...settled, innerWidth: 999 }));
    await harness.page.setWidth(360);
    await assert.rejects(
      () => injectSheet(harness.page, 'p { color: red }'),
      /viewport is 999px, asked for 360px/u,
    );
  });
});

describe('the lesson whose title has the longest word', () => {
  it('is measured at 360px with 200% text, where its finish button overflowed (REGRESSION)', () => {
    // The button cannot be narrower than that word. `product-counts` keeps the lesson's body bundled.
    const dataDir = join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      'packages',
      'content',
      'data',
      'lessons',
    );
    const lessons = readdirSync(dataDir)
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) => JSON.parse(readFileSync(join(dataDir, name), 'utf8')));
    assert.ok(
      lessons.length >= 17,
      `only ${lessons.length} lesson(s) read; a sweep of nothing is not a pass`,
    );
    const longestWord = (title) => Math.max(...title.split(/\s+|(?<=-)/u).map((word) => word.length));
    const widest = lessons.reduce((a, b) => (longestWord(b.title) > longestWord(a.title) ? b : a));
    const route = `/learn/${widest.id}`;
    const cell = sweepMatrix(parseArgs([], {})).find(
      (c) => c.route === route && c.width === 360 && c.scale === 2,
    );
    assert.ok(cell, `${route} is not in the default sweep at 360px with 200% text`);
  });
});

describe('the 300% sideways-scroll pass', () => {
  it('measures every painted-text route, bundled lesson, scenario and profile at both widths', () => {
    const plan = sidewaysPlan(parseArgs([]));
    assert.deepEqual(plan.widths, [360, 390]);
    assert.equal(plan.scale, 3);
    for (const route of [
      ...ROUTES,
      '/legends/compare',
      '/legends/hand-review',
      '/record',
      '/review/hand-0042',
      ...LAB_SCENARIOS.map(({ id }) => `/lab/${id}`),
      ...LEARN_LESSONS.map(({ id }) => `/learn/${id}`),
      ...LEGEND_PROFILE_FIXTURES.map(({ id }) => `/legends/${id}`),
    ]) {
      assert.ok(plan.routes.includes(route), route);
    }
    assert.equal(new Set(plan.routes).size, plan.routes.length);
    assert.equal(plan.measurementsWanted, plan.routes.length * 2);
    assert.ok(plan.floor >= 100 && plan.measurementsWanted >= plan.floor);
    assert.deepEqual(sidewaysFailures(plan, plan.measurementsWanted), []);
    assert.match(sidewaysFailures(plan, plan.measurementsWanted - 1)[0], /sideways-scroll measurements/u);
  });

  it('fails a default run whose route list shrank below the floor', () => {
    const shrunk = sidewaysPlan(parseArgs([]), ['/']);
    assert.equal(shrunk.measurementsWanted, 2);
    assert.match(sidewaysFailures(shrunk, 2)[0], /only 2 of 100/u);
  });

  it('holds a narrowed run to its own size', () => {
    const plan = sidewaysPlan(parseArgs(['--routes', '/learn']));
    assert.equal(plan.floor, 2);
    assert.match(sidewaysFailures(plan, 0)[0], /only 0 of 2/u);
    assert.deepEqual(sidewaysFailures(null, 0), []);
    assert.equal(sidewaysSkipLine(parseArgs(['--routes', '/learn'])), null);
  });

  for (const args of [
    ['--widths', '360'],
    ['--themes', 'light'],
    ['--text-scale', '1'],
    ['--controls-only'],
    ['--routes', '/age-check?next=/play'],
  ]) {
    it(`skips the sweep and names ${args[0]} in the summary`, () => {
      const options = parseArgs(args);
      assert.equal(sidewaysPlan(options), null);
      assert.ok(sidewaysSkipLine(options).startsWith('not measured: 300% sideways-scroll sweep'));
      assert.ok(sidewaysSkipLine(options).includes(args[0]));
    });
  }

  it('records an overflowing page and counts the clean width', async () => {
    const route = '/lab/rk-counting-the-combos-that-beat-you';
    const origin = 'http://127.0.0.1:3940';
    const plan = sidewaysPlan(parseArgs(['--routes', route]));
    const page = {
      viewportWidth: 360,
      goto(url) {
        assert.equal(url, origin + route);
      },
      setTextScale(scale) {
        assert.equal(scale, 3);
      },
      setWidth(width) {
        this.viewportWidth = width;
      },
      waitUntilPainted(width) {
        assert.equal(width, this.viewportWidth);
      },
      evaluate(script) {
        if (!script.includes('scrollWidth')) return 1;
        return {
          scrollWidth: 390,
          clientWidth: this.viewportWidth,
          fontSize: 48,
          heading: 'counting the combos that beat you',
        };
      },
    };
    const tally = { measurements: 0 };
    const findings = [];
    const failures = [];
    await auditSideways(page, origin, plan, tally, findings, failures);
    assert.equal(tally.measurements, 2);
    assert.deepEqual(failures, []);
    assert.deepEqual(findings, [
      {
        check: 'page',
        route,
        width: 360,
        theme: 'light',
        scale: 3,
        sel: 'html',
        text: '',
        scrollWidth: 390,
        clientWidth: 360,
        past: 30,
      },
    ]);
  });

  it('counts a clean page and refuses a missing page, an error page or the wrong text size', async () => {
    const route = '/lab/flop-flush-draw-price';
    const plan = sidewaysPlan(parseArgs(['--routes', route]));
    const cases = [
      [{}, null],
      [{ heading: '' }, 'did not render a page heading'],
      [{ heading: 'page not found' }, 'did not render a page heading'],
      [{ fontSize: 16 }, 'expected 48px text'],
      [{ skipScale: true }, 'expected 48px text'],
    ];
    for (const [fault, reason] of cases) {
      let scale = 1;
      const page = {
        viewportWidth: 360,
        goto: () => undefined,
        setTextScale(value) {
          if (!fault.skipScale) scale = value;
        },
        setWidth(width) {
          this.viewportWidth = width;
        },
        waitUntilPainted: () => undefined,
        evaluate(script) {
          if (!script.includes('scrollWidth')) return 1;
          return {
            scrollWidth: this.viewportWidth,
            clientWidth: this.viewportWidth,
            fontSize: fault.fontSize ?? 16 * scale,
            heading: fault.heading ?? 'flop flush draw',
          };
        },
      };
      const tally = { measurements: 0 };
      const failures = [];
      await auditSideways(page, 'http://127.0.0.1:3940', plan, tally, [], failures);
      if (reason === null) {
        assert.deepEqual([tally.measurements, failures], [2, []], 'a clean page at 300% text is counted');
        continue;
      }
      assert.equal(tally.measurements, 0, JSON.stringify(fault));
      assert.equal(failures.length, 1, JSON.stringify(fault));
      assert.match(failures[0], new RegExp(reason, 'u'));
    }
  });
});
