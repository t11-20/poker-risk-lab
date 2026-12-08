import type { CoachReport } from '@prl/contracts';
import { formatProbability, NOT_A_PROBABILITY } from '@prl/ui/probability';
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

function figuresOf(report: CoachReport): SpotGlance['figures'] {
  const equity = { label: 'Equity', value: formatProbability(report.equity.heroEquity) ?? NOT_A_PROBABILITY };
  // `oddsRatio` is null only when the call is free, which the panel also words instead of pricing.
  if (report.potOdds.oddsRatio === null) return [equity, { label: 'Nothing to call', value: '' }];
  const breakEven = formatProbability(report.potOdds.breakEvenEquity) ?? NOT_A_PROBABILITY;
  return [equity, { label: 'Break-even', value: breakEven }];
}

/** While a new answer is worked out, the last one stays up, marked by the state word as out of date. */
export function spotGlance(state: ReportState): SpotGlance {
  const report = state.kind === 'ready' ? state.report : state.kind === 'working' ? state.previous : null;
  return { figures: report === null ? [] : figuresOf(report), state: statusText(state) };
}
