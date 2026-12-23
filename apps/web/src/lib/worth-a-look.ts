/**
 * The decision a review points to: the reader's own choice furthest behind the Coach's reading, measured
 * and forgiven as the Legends comparison does. It never reads who won the hand.
 */

import type { ActionCandidate, CoachReport } from '@prl/contracts';
import {
  candidateFor,
  readsFromStartingGuide,
  suggestedCandidate,
  withinReadingMargin,
} from '@prl/poker-math';
import { formatChips, formatUnits } from '@prl/ui/format';
import type { HandReplay, ReplayStep } from './hand-replay.ts';

const isSized = ({ action }: ActionCandidate): boolean => action === 'bet' || action === 'raise';

/** What one point of the reader's share is worth to a row: the pot it plays for when called, over 100. */
export function unitsPerPoint({ pot, toCall }: CoachReport['potOdds'], row: ActionCandidate): number {
  if (row.action === 'fold') return 0;
  const callerAdds = isSized(row) ? row.cost - toCall : 0;
  return ((1 - (row.foldEquityAssumed ?? 0)) * (pot + row.cost + callerAdds)) / 100;
}

/**
 * An opponent all in splits the pot, so the row has several shares and the Coach publishes none. A check
 * is left in, because its pots add up to the one `unitsPerPoint` counts.
 */
function hasNoOneShare({ potOdds }: CoachReport, row: ActionCandidate): boolean {
  return potOdds.splitAcrossPots === true || (isSized(row) && row.potShareIfCalled === undefined);
}

/** True where the sampling error could close the gap, or where split pots leave no one share to move. */
function insideTheError(report: CoachReport, chosen: ActionCandidate, reading: ActionCandidate): boolean {
  const { method, confidenceHalfWidthPoints: points } = report.equity;
  if (method === 'exact-enumeration') return false;
  if (points === null || hasNoOneShare(report, chosen) || hasNoOneShare(report, reading)) return true;
  const { potOdds } = report;
  const moved = points * Math.abs(unitsPerPoint(potOdds, reading) - unitsPerPoint(potOdds, chosen));
  // Written this way round so a figure that is not a number stays silent.
  return !(reading.ev - chosen.ev > moved);
}

/** The panel names every size in its range as its own suggestion. */
function suggestsSize({ suggestion }: CoachReport, action: string, to: number): boolean {
  const { sizeRange } = suggestion;
  return (
    action === suggestion.action && sizeRange !== undefined && to >= sizeRange.min && to <= sizeRange.max
  );
}

/**
 * Low confidence usually means the two best lines are close, which excuses neither a fold nor a shove far
 * behind both. Before the flop it doubts the figures themselves, and a call is worth more than its row says
 * when others may still call too, so a low fold reading never questions one.
 */
function doubtsItsOwnReading({ street, suggestion }: CoachReport, chosen: string): boolean {
  if (suggestion.confidence !== 'low') return false;
  return street === 'preflop' || (suggestion.action === 'fold' && chosen === 'call');
}

/** How far a decision was behind the reading, or `null` where nothing may be said. */
function gapOf(
  step: ReplayStep,
  bigBlind: number,
): { readonly units: number; readonly reading: ActionCandidate } | null {
  const { decision, analysis } = step;
  // The server's fold for a reader whose clock ran out was not their choice.
  if (decision === null || analysis === null || !step.isViewerDecision || decision.wasAutomatic) return null;
  const { action, to } = decision;
  if (readsFromStartingGuide(analysis) || doubtsItsOwnReading(analysis, action)) return null;

  let size: number | undefined;
  if (action === 'bet' || action === 'raise') {
    if (to === null || suggestsSize(analysis, action, to)) return null;
    size = to;
  }
  // Legends uses the nearest priced size and says so. One line has no room to, so it needs an exact one.
  const chosen = candidateFor(analysis, action, size);
  const reading = suggestedCandidate(analysis);
  if (chosen === null || reading === null) return null;

  const units = reading.ev - chosen.ev;
  if (withinReadingMargin(units / bigBlind) || insideTheError(analysis, chosen, reading)) return null;
  return { units, reading };
}

/** As the panel names it, all in included. */
function nameOf({ action, to, allIn }: ActionCandidate): string {
  switch (action) {
    case 'fold':
      return 'folding';
    case 'check':
      return 'checking';
    case 'call':
      return allIn === true ? 'calling all in' : 'calling';
    default: {
      const size = to === undefined ? '' : `${action === 'raise' ? ' to' : ''} ${formatChips(to)}`;
      return `${action === 'bet' ? 'betting' : 'raising'}${size}${allIn === true ? ', all in,' : ''}`;
    }
  }
}

/** The earlier decision wins a tie, because the hand is read in order. */
export function worthALook(
  replay: Pick<HandReplay, 'steps' | 'bigBlind'>,
): { readonly index: number; readonly sentence: string } | null {
  // The margin is a share of the blind, so without one nothing can be forgiven or not.
  if (replay.bigBlind === null) return null;
  let found: { readonly index: number; readonly units: number; readonly sentence: string } | null = null;
  const own = replay.steps.filter((step) => step.isViewerDecision);
  for (const [position, step] of own.entries()) {
    const gap = gapOf(step, replay.bigBlind);
    if (gap === null || (found !== null && gap.units <= found.units)) continue;
    // One decimal, as the panel's table prints both rows.
    const amount = formatUnits(gap.units, { decimals: 1 });
    const sentence = `Decision ${position + 1} is worth a look: ${nameOf(gap.reading)} was ahead by ${amount}.`;
    found = { index: step.index, units: gap.units, sentence };
  }
  return found === null ? null : { index: found.index, sentence: found.sentence };
}
