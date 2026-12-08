import type { CoachReport } from '@prl/contracts';
import { NOT_A_PROBABILITY, percentFigure } from '@prl/ui/probability';
import type { ReportState } from './use-spot-report.ts';

export function statusText(state: ReportState): string {
  if (state.kind === 'idle') return 'No numbers yet';
  if (state.kind === 'refused') return 'No numbers for this spot';
  if (state.kind === 'working') return 'Updating';
  return 'Up to date';
}

/** The headline the editor keeps in view: the panel's equity and break-even figures, and its state. */
export interface SpotGlance {
  readonly figures: readonly { readonly label: string; readonly value: string }[];
  readonly state: string;
}

/** Through `Metric`'s own formatter, so the glance and the panel cannot round differently. */
function percent(fraction: number): string {
  const figure = percentFigure(fraction);
  return figure === null ? NOT_A_PROBABILITY : `${figure}%`;
}

function figuresOf(report: CoachReport): SpotGlance['figures'] {
  const equity = { label: 'Equity', value: percent(report.equity.heroEquity) };
  // `oddsRatio` is null only when the call is free, which the panel also words instead of pricing.
  if (report.potOdds.oddsRatio === null) return [equity, { label: 'Nothing to call', value: '' }];
  return [equity, { label: 'Break-even', value: percent(report.potOdds.breakEvenEquity) }];
}

/** While a new answer is worked out, the last one stays up, marked by the state word as out of date. */
export function spotGlance(state: ReportState): SpotGlance {
  const report = state.kind === 'ready' ? state.report : state.kind === 'working' ? state.previous : null;
  return { figures: report === null ? [] : figuresOf(report), state: statusText(state) };
}

/** Read by the stylesheet, so the root's scroll padding clears the glance as well as the header. */
export const GLANCE_HEIGHT = '--prl-spot-glance-h';

/** Publishes the strip's height on the root while it is mounted, and returns the cleanup. */
export function trackGlanceHeight(
  strip: Element,
  root: ElementCSSInlineStyle,
  Observer: typeof ResizeObserver = ResizeObserver,
): () => void {
  const observer = new Observer(() => {
    root.style.setProperty(GLANCE_HEIGHT, `${Math.ceil(strip.getBoundingClientRect().height)}px`);
  });
  observer.observe(strip);
  return () => {
    observer.disconnect();
    root.style.removeProperty(GLANCE_HEIGHT);
  };
}
