import type { CoachReport } from '@prl/contracts';
import { formatHalfWidth } from '@prl/ui/format';
import { isProbabilityPoints, NOT_A_PROBABILITY, percentFigure } from '@prl/ui/probability';
import { SPLIT_POTS } from '@prl/ui/tips';
import type { FieldKey } from './spot-validate.ts';
import type { ReportState } from './use-spot-report.ts';

export const CHECK_MARKED_FIELDS = 'Check the marked fields.';

function glanceReason(field: FieldKey | undefined): string {
  if (field === undefined) return CHECK_MARKED_FIELDS;
  if (field === 'hole') return 'Check your cards.';
  if (field === 'board') return 'Check the board.';
  return 'Check the spot details.';
}

export function statusText(state: ReportState): string {
  if (state.kind === 'idle') return state.previous === null ? 'No numbers yet' : 'Out of date';
  if (state.kind === 'refused') return 'No numbers for this spot';
  if (state.kind === 'working') return 'Updating';
  return 'Up to date';
}

/** The headline the editor keeps in view: the panel's equity and break-even figures, and its state. */
export interface GlanceFigure {
  readonly label: string;
  readonly value: string;
  /** On the equity only: a percentage with no method is a bug (design system §6.2). */
  readonly method?: CoachReport['equity']['method'];
  readonly interval?: string;
}

export interface SpotGlance {
  readonly figures: readonly GlanceFigure[];
  readonly state: string;
}

/** Through `Metric`'s own formatter, so the glance and the panel cannot round differently. */
function percent(fraction: number): string {
  const figure = percentFigure(fraction);
  return figure === null ? NOT_A_PROBABILITY : `${figure}%`;
}

/** The half-width `CoachPanel` prints beside the equity, by its rule: none unless it is in points. */
function intervalOf(report: CoachReport): string | undefined {
  const reported =
    report.equity.confidenceHalfWidthPoints ?? report.uncertainty.confidenceInterval?.halfWidthPoints ?? null;
  return reported !== null && isProbabilityPoints(reported) ? formatHalfWidth(reported) : undefined;
}

function figuresOf(report: CoachReport): SpotGlance['figures'] {
  const interval = intervalOf(report);
  const equity: GlanceFigure = {
    label: 'Equity',
    value: percent(report.equity.heroEquity),
    method: report.equity.method,
    ...(interval === undefined ? {} : { interval }),
  };
  // `oddsRatio` is null only when the call is free, which the panel also words instead of pricing.
  if (report.potOdds.oddsRatio === null) return [equity, { label: 'Nothing to call', value: '' }];
  // An all-in for less splits the middle, and no single share prices a call into separate pots.
  if (report.potOdds.splitAcrossPots === true) return [equity, { label: SPLIT_POTS.breakEven, value: '' }];
  return [equity, { label: 'Break-even', value: percent(report.potOdds.breakEvenEquity) }];
}

/** While a new answer is worked out, the last one stays up, marked by the state word as out of date. */
export function spotGlance(state: ReportState, waiting?: FieldKey): SpotGlance {
  const report = state.kind === 'ready' ? state.report : state.kind === 'working' ? state.previous : null;
  const status = statusText(state);
  return {
    figures: report === null ? [] : figuresOf(report),
    state: state.kind === 'idle' && state.previous !== null ? `${status}. ${glanceReason(waiting)}` : status,
  };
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
