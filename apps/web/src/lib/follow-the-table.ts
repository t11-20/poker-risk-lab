/**
 * How far to scroll so a reader can reach the bet sizer on a narrow column. Below 46rem the action row
 * sticks to the viewport bottom, and following it by its nearest edge paints it over the sizer, so a
 * tap on a preset hits a button (390x844).
 * The kept region runs from the street line to the row's in-flow bottom. When it does not fit, the
 * street line goes first, then the row's place in flow, so it sticks over the sizer's readout. The price
 * and `HandGlance` (cards and board) stay while the sizer's controls clear the stuck row, because a bet
 * must not be sized without seeing the price and the cards. A call or fold has no sizer, so the last of
 * the price and the glance stands in for it. Pure, so `node --test` drives it with measured rectangles.
 */

/** Viewport coordinates, as `getBoundingClientRect` gives them. */
export interface SizerGeometry {
  /** The top of the first thing in the band worth keeping: the street line (at a call or fold the price). */
  readonly regionTop: number;
  /** The top of the price row (pot and price to continue), or null where it is not drawn. */
  readonly priceTop: number | null;
  /** The top of `HandGlance`, or null where it is not drawn. */
  readonly handTop: number | null;
  /** The sizer's box, or with no sizer the box of the last of the price and the glance. */
  readonly sizerTop: number;
  readonly sizerBottom: number;
  /** The bottom of the sizer's slider and number field: what the stuck row must never cover. */
  readonly controlsBottom: number;
  /** Where the row's top is painted while it is stuck. */
  readonly rowStuckTop: number;
  /** Where the row sits when it is NOT stuck: the top of the block after it. */
  readonly rowFlowBottom: number;
  /** The row's box as painted, stuck or not. */
  readonly rowTop: number;
  /** The bottom of the street line, or null where there is none: what is given up first. */
  readonly streetBottom: number | null;
  /** The sticky header's bottom edge: what paints over the page above `viewTop`'s step of air. */
  readonly coverBottom: number;
  /** The root's `scroll-padding-block-start`: the bottom of the sticky header, and a step of air. */
  readonly viewTop: number;
  /** The viewport height less the root's `scroll-padding-block-end`: the top of the Coach peek. */
  readonly viewBottom: number;
}

/** Whether the row is painted over the sizer: the case where a tap on a preset lands on a button. */
export function rowCoversSizer(geometry: Pick<SizerGeometry, 'rowTop' | 'sizerBottom'>): boolean {
  return geometry.rowTop < geometry.sizerBottom;
}

/** Pixels to scroll by (positive is down the page), or 0 when the sizer and the row are both usable. */
export function sizerFollowDelta(geometry: SizerGeometry): number {
  const { regionTop, priceTop, handTop, sizerTop, streetBottom, coverBottom, rowFlowBottom } = geometry;
  const { controlsBottom, rowStuckTop, viewTop, viewBottom } = geometry;
  const covered = rowCoversSizer(geometry);
  if (!covered && regionTop >= viewTop && rowFlowBottom <= viewBottom) return 0;
  const room = viewBottom - viewTop;
  if (rowFlowBottom - regionTop <= room) {
    return regionTop < viewTop ? regionTop - viewTop : rowFlowBottom - viewBottom;
  }
  // The highest block that can sit at the top edge with the controls still clear of the stuck row.
  const keep =
    [priceTop, handTop].find((top) => top !== null && controlsBottom - (top - viewTop) <= rowStuckTop) ??
    sizerTop;
  // The cards down to the row fit. Drop the street line whole, because a 7px sliver of it under the
  // header reads as a rendering fault.
  const toBottom = rowFlowBottom - viewBottom;
  if (keep - toBottom < viewTop) return keep - viewTop;
  const whole = streetBottom === null ? toBottom : Math.max(toBottom, streetBottom - coverBottom);
  return keep - whole >= viewTop ? whole : toBottom;
}

/**
 * Where the row is in flow (from 46rem of column), what a decision brings into view, most needed first.
 * Following the row by its nearest edge left it flush with the bottom edge and the top third of the table
 * under the header at 1440x900. Pure, like the others, so it is driven with measured rectangles.
 */
export interface InFlowGeometry {
  /** The top of the pot and board. */
  readonly centreTop: number;
  /** The highest seat plate, the opponents' names. */
  readonly platesTop: number;
  /** The field's top edge, discs included. */
  readonly tableTop: number;
  readonly rowTop: number;
  readonly rowBottom: number;
  /** The bottom of the plate column beside the bar, or null where it is not drawn. */
  readonly columnBottom: number | null;
  readonly coverBottom: number;
  readonly viewTop: number;
  readonly viewBottom: number;
  /** Clearance kept under the row, so the buttons do not sit on the window's edge. */
  readonly air: number;
}

/**
 * Pixels to scroll by (positive is down the page). Each wish narrows the range the ones before it left,
 * and one that cannot be met is given up, except the air, which takes what fits. The smallest move wins.
 */
export function inFlowFollowDelta(geometry: InFlowGeometry): number {
  const { centreTop, platesTop, tableTop, rowTop, rowBottom, columnBottom } = geometry;
  const { coverBottom, viewTop, viewBottom, air } = geometry;
  const wishes: readonly (readonly [number, number, boolean?])[] = [
    [rowBottom - viewBottom, rowTop - viewTop],
    [Number.NEGATIVE_INFINITY, centreTop - viewTop],
    [Number.NEGATIVE_INFINITY, platesTop - coverBottom],
    [rowBottom + air - viewBottom, Number.POSITIVE_INFINITY, true],
    // The column repeats the reader's own plate, which is on the felt above by now.
    [columnBottom === null ? Number.NEGATIVE_INFINITY : columnBottom - viewBottom, Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY, tableTop - viewTop],
  ];
  let low = Number.NEGATIVE_INFINITY;
  let high = Number.POSITIVE_INFINITY;
  for (const [min, max, partial] of wishes) {
    if (Math.max(low, min) > Math.min(high, max)) {
      if (partial === true && min > high) low = high;
      continue;
    }
    low = Math.max(low, min);
    high = Math.min(high, max);
  }
  // Toward zero, so a whole pixel never crosses the limit it was clamped to.
  return Math.trunc(Math.min(Math.max(0, low), high));
}

/**
 * Scroll for when the decision is not the reader's, so the table is on screen again. When the table
 * is off the top and the band fits, the band goes to the bottom edge with the table above it. A reader
 * with any of their plate on screen is not moved, except at the end of a hand: the result arrives above
 * the band and pushes the deal control off the bottom.
 */
export interface WatchGeometry {
  readonly bandTop: number;
  readonly bandBottom: number;
  /** The reader's own plate, or the table's last block when they hold none: what "watching" sees. */
  readonly tableBottom: number;
  readonly viewTop: number;
  readonly viewBottom: number;
  /**
   * A deal, or a hand's end for a reader at or below their plate, brings up a band below the view. `held`
   * is the rest of a hand the reader has decided in on a phone: the band keeps its height and its glance
   * shows the board and the latest action, so bringing the table back would cost ~600px each way.
   */
  readonly edge: 'dealt' | 'decided' | 'complete' | 'held';
}

/** Pixels to scroll by (negative is up the page), or 0 to leave the page where it is. */
export function watchDelta(geometry: WatchGeometry): number {
  const { bandTop, bandBottom, tableBottom, viewTop, viewBottom, edge } = geometry;
  if (edge === 'held') return 0;
  if (bandBottom - bandTop > viewBottom - viewTop) {
    return edge === 'dealt' && bandTop > viewBottom ? bandTop - viewTop : 0;
  }
  // A reader who scrolled above their plate is left there when the hand ends.
  const follows = edge === 'dealt' || (edge === 'complete' && tableBottom <= viewBottom);
  if (bandBottom > viewBottom) return follows ? bandBottom - viewBottom : 0;
  if (tableBottom <= viewTop) return bandBottom - viewBottom;
  return 0;
}

/** Viewport coordinates when the Coach sheet opens on a phone. */
export interface CoachOpenGeometry {
  readonly priceTop: number;
  /** The bottom of `HandGlance`, else of the price. */
  readonly keepBottom: number;
  readonly viewTop: number;
  /** Where the stuck row's top sits with the sheet open: the viewport less the sheet and the row. */
  readonly rowTop: number;
  readonly viewHeight: number;
}

/**
 * Pixels to scroll so the price and the glance sit between the header and the row stuck on the open
 * sheet. A reader whose decision is off the screen is not moved.
 */
export function coachOpenDelta(geometry: CoachOpenGeometry): number {
  const { priceTop, keepBottom, viewTop, rowTop, viewHeight } = geometry;
  if (priceTop >= viewHeight || keepBottom <= 0) return 0;
  if (priceTop >= viewTop && keepBottom <= rowTop) return 0;
  return priceTop - viewTop;
}
