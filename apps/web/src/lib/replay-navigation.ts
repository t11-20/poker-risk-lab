export type TimelineSelectionSource = 'key' | 'pointer';

export function timelineClickSource(clickCount: number): TimelineSelectionSource {
  return clickCount > 0 ? 'pointer' : 'key';
}

export function revealReplayStage(
  replay: HTMLElement | null,
  transport: HTMLElement | null,
  viewportHeight: number,
): void {
  const stage = replay?.querySelector<HTMLElement>('.prl-replay__stage');
  if (stage == null || transport === null) return;

  const { top, bottom, height } = stage.getBoundingClientRect();
  const seen = Math.min(bottom, viewportHeight) - Math.max(top, 0);
  if (seen < Math.min(height, viewportHeight) / 2) {
    // The document's scroll padding already clears the site header.
    stage.style.scrollMarginBlockStart = `${transport.getBoundingClientRect().height}px`;
    stage.scrollIntoView({ block: 'start' });
  }
}

interface Span {
  readonly left: number;
  readonly right: number;
}

/** How far to scroll the page so `focused` sits between `viewportTop` and `viewportBottom`; 0 if it does. */
export function pageRevealDelta(
  focused: { readonly top: number; readonly bottom: number },
  viewportTop: number,
  viewportBottom: number,
): number {
  if (focused.top < viewportTop) return focused.top - viewportTop;
  if (focused.bottom > viewportBottom) return focused.bottom - viewportBottom;
  return 0;
}

export function railFocusTop(
  replay: Element | null,
  focused: Span,
  scrollPadding: number,
  padding: number,
): number {
  // The opaque band can cover a rail marker beyond the edges of the step buttons.
  const band = replay?.querySelector('.prl-replay__transport-column')?.getBoundingClientRect();
  const covers =
    band !== undefined && band.top <= scrollPadding && band.left < focused.right && band.right > focused.left;
  if (!covers) return scrollPadding;
  // Past the end of the grid the band has scrolled away with it, and sticks again once the marker is back.
  return Math.max(band.bottom, scrollPadding + band.height) + padding;
}
