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
  readonly top: number;
  readonly left: number;
  readonly right: number;
}

/** Where a focused rail marker must start: below the sticky band when the band covers the rail. */
export function railFocusTop(
  replay: Element | null,
  focused: Span,
  scrollPadding: number,
  padding: number,
): number {
  // The band, not the step buttons inside it: it is opaque across the rail past their edges.
  const band = replay?.querySelector('.prl-replay__transport-column')?.getBoundingClientRect();
  const covers =
    band !== undefined && band.top <= scrollPadding && band.left < focused.right && band.right > focused.left;
  return covers ? Math.max(scrollPadding, band.bottom + padding) : scrollPadding;
}
