/**
 * How far to scroll so a reader can reach the bet sizer on a narrow column. Below 46rem the action row
 * sticks to the viewport bottom, and following it by its nearest edge paints it over the sizer, so a
 * tap on a preset hits a button (390x844).
 * The kept region runs from the street line, where drawn, to the row's in-flow bottom. When it does not
 * fit, the street line goes first, then the row's place in flow, so it sticks over the sizer's readout.
 * The price and `HandGlance` (cards and board) stay while the sizer's controls clear the stuck row,
 * because a bet must not be sized without seeing the price and the cards. A call or fold has no sizer,
 * so the last of the price and the glance stands in for it. Pure, so `node --test` drives it with
 * measured rectangles.
 */

/** Viewport coordinates, as `getBoundingClientRect` gives them. */
export interface SizerGeometry {
  /** The first thing in the band worth keeping: the street line, else (at a call or fold too) the price. */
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
  /** The table heading's rows (title, chips, street spine) as [top, bottom], top to bottom. */
  readonly headerRows: readonly (readonly [number, number])[];
}

/**
 * The nearest edge left the buttons flush with the viewport and hid the top seats at 1440x900.
 * Keep the highest-priority parts visible when the table cannot fit in full.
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
  const by = Math.trunc(Math.min(Math.max(0, low), high));
  return roundToHeaderRows(by, geometry, low, high);
}

/**
 * A heading row cut by the header's rule, or with its glyphs flush under it, reads as a rendering fault
 * (834x1112). Move to the nearer whole state, the row hidden or a quarter of the air below the rule,
 * within the limits the wishes above set.
 */
function roundToHeaderRows(by: number, geometry: InFlowGeometry, low: number, high: number): number {
  const { headerRows, coverBottom, air } = geometry;
  const clear = coverBottom + air / 4;
  let result = by;
  for (let pass = 0; pass < headerRows.length * 2; pass += 1) {
    const cut = headerRows.find(([top, bottom]) => bottom - result > coverBottom + 1 && top - result < clear);
    if (cut === undefined) return result;
    const from = result;
    const options = [Math.ceil(cut[1] - coverBottom), Math.floor(cut[0] - clear)]
      .filter((option) => option >= low && option <= high)
      .sort((a, b) => Math.abs(a - from) - Math.abs(b - from));
    if (options[0] === undefined) return result;
    result = options[0];
  }
  return result;
}

export interface ReaderPosition {
  /** `scrollY` at the reader's last act, carried along by the follow's own scrolls. Null before one. */
  readonly anchor: number | null;
  /** How far the table has moved on the page since then, down being positive. */
  readonly shifted?: number;
  readonly scrollY: number;
  /** A page that shrank below the anchor clamps `scrollY` without the reader moving. */
  readonly maxScroll: number;
  readonly viewHeight: number;
}

/** A smooth scroll the follow started. */
export interface Glide {
  readonly from: number;
  readonly to: number;
  /** The furthest it has taken the page. */
  readonly reached: number;
  readonly movedAt: number;
  readonly startedAt: number;
}

/** Longer than any smooth scroll Chrome runs, so an old glide is never believed. */
const GLIDE_MS = 1_000;
/** Six frames. A page still for longer has arrived, or the reader stopped it. */
export const STILL_MS = 100;
/** Less than one wheel notch. */
const OFF_COURSE_PX = 8;

export function glideIsLive(glide: Glide, now: number): boolean {
  return now - glide.startedAt <= GLIDE_MS;
}

/** How far the page still has to go, or 0 when nothing is moving it. */
export function glideAhead(glide: Glide | null, scrollY: number, maxScroll: number, now: number): number {
  if (glide === null || !glideIsLive(glide, now) || now - glide.movedAt > STILL_MS) return 0;
  const ahead = Math.min(glide.to, maxScroll) - scrollY;
  return ahead * (glide.to - glide.from) > 0 ? ahead : 0;
}

/** Whether something else moved the page: back from the furthest point, or past the end. */
export function glideOffCourse(glide: Glide, scrollY: number): boolean {
  const way = Math.sign(glide.to - glide.from);
  return Math.max((glide.reached - scrollY) * way, (scrollY - glide.to) * way) > OFF_COURSE_PX;
}

/** Keeps the furthest point through small moves back, so a slow drag still adds up. */
export function glideAfterScroll(glide: Glide, scrollY: number, now: number): Glide {
  const back = (glide.reached - scrollY) * Math.sign(glide.to - glide.from) > 0;
  const nudged = back && !glideOffCourse(glide, scrollY);
  return { ...glide, reached: nudged ? glide.reached : scrollY, movedAt: now };
}

/** The turn region still announces the next turn when the reader has moved away from the band. */
export function readerScrolledAway(position: ReaderPosition): boolean {
  const { anchor, shifted = 0, scrollY, maxScroll, viewHeight } = position;
  if (anchor === null) return false;
  // Chrome mostly scrolls along with content that moves, but not at the top of the page. Either way the
  // reader is still in place.
  return [anchor, anchor + shifted].every(
    (place) => Math.abs(Math.min(place, maxScroll) - scrollY) > viewHeight / 4,
  );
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
  /** Not at a deal: a new hand is the reader's to play wherever they were looking. */
  readonly readerAway?: boolean;
  readonly showdown?: { readonly top: number; readonly centreTop: number };
  /**
   * A deal, or a hand's end for a reader at or below their plate, brings up a band below the view. `held`
   * is the rest of a hand the reader has decided in on a phone: the band keeps its height and its glance
   * shows the board and the latest action, so bringing the table back would cost ~600px each way.
   */
  readonly edge: 'dealt' | 'decided' | 'complete' | 'held';
}

/** Viewport tops at a hand's end, as measured. */
export interface ShowdownMarks {
  /** The bar with the result and the buttons, or null where no list of shown hands is drawn under it. */
  readonly barTop: number | null;
  /** Whether that list carries the pot and board itself, as on a narrow column. */
  readonly glanceHasBoard: boolean;
  /** The felt's pot and board, or null where there is no field. */
  readonly centreTop: number | null;
  /** Opponents' face-up cards on the felt. */
  readonly revealedTops: readonly number[];
}

/** What `watchDelta` keeps at a showdown: `top` if it fits with the band, else at least `centreTop`. */
export function showdownKeep(marks: ShowdownMarks): WatchGeometry['showdown'] {
  const { barTop, glanceHasBoard, centreTop, revealedTops } = marks;
  // The list follows the bar, so keeping the bar's top never scrolls the result off to show the cards.
  if (barTop !== null && glanceHasBoard) return { top: barTop, centreTop: barTop };
  if (centreTop === null) return undefined;
  // A short wide table lists the hands in the band, so the felt's board is kept only if both fit.
  if (barTop !== null) return { top: Math.min(centreTop, barTop), centreTop: barTop };
  return { centreTop, top: Math.min(centreTop, ...revealedTops) };
}

/** Pixels to scroll by (negative is up the page), or 0 to leave the page where it is. */
export function watchDelta(geometry: WatchGeometry): number {
  const { bandTop, bandBottom, tableBottom, viewTop, viewBottom, edge, readerAway, showdown } = geometry;
  if (edge === 'held' || (readerAway === true && edge !== 'dealt')) return 0;
  if (edge === 'complete' && showdown !== undefined) {
    if (tableBottom > viewBottom && bandTop > viewBottom) return 0;
    const keepReveals = showdown.top - viewTop;
    const keepBoard = showdown.centreTop - viewTop;
    const showNext = bandBottom - viewBottom;
    // Keep early revealed cards if they fit with the next action. Give up the lower edge before the board.
    const limit = showNext <= keepReveals ? keepReveals : keepBoard;
    return Math.trunc(Math.min(Math.max(0, showNext), limit));
  }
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

/** Where a follow's own scroll ends, clamped to the page, so that movement is not read as the reader's. */
export function anchorAfterFollow(scrollY: number, by: number, maxScroll: number): number {
  return Math.min(Math.max(scrollY + by, 0), maxScroll);
}
