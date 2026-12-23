/**
 * The decision a review points to: the reader's own choice furthest behind the figure the Lab's rule
 * holds it to. It reads the choice and its analysis, never who won the hand.
 */

import { readsFromStartingGuide } from '@prl/poker-math';
import { formatUnits } from '@prl/ui/format';
import { judgeConsistency, type ScenarioAction } from './consistency.ts';
import type { HandReplay, ReplayStep } from './hand-replay.ts';
import { ACTION_NAME } from './verdict-rule.ts';

const isScenarioAction = (action: string): action is ScenarioAction => Object.hasOwn(ACTION_NAME, action);

/** How far behind a decision was and what was ahead of it, or `null` where the rule finds nothing to say. */
function gapOf(step: ReplayStep): { readonly units: number; readonly ahead: ScenarioAction } | null {
  const { decision, analysis } = step;
  // The server's fold for a reader whose clock ran out was not their choice.
  if (decision === null || analysis === null || !step.isViewerDecision || decision.wasAutomatic) return null;
  if (readsFromStartingGuide(analysis) || !isScenarioAction(decision.action)) return null;

  const { action, to } = decision;
  const sized = action === 'bet' || action === 'raise';
  const { bigBlind } = step.view.config;
  // Without a size or a blind the rule would guess the best row, or shrink its allowance to a quarter unit.
  if ((sized && to === null) || bigBlind <= 0) return null;

  const judged = judgeConsistency(analysis, action, sized && to !== null ? to : undefined, bigBlind);
  const units = judged.behindBenchmarkUnits;
  // The rule never accepts folding when checking is free, even level, so the allowance is asked for too.
  if (units === null || judged.consistent || units <= judged.toleranceUnits) return null;
  return { units, ahead: judged.benchmarkAction };
}

/** The earlier decision wins a tie, because the hand is read in order. */
export function worthALook(
  replay: Pick<HandReplay, 'steps'>,
): { readonly index: number; readonly sentence: string } | null {
  let found: { readonly index: number; readonly units: number; readonly sentence: string } | null = null;
  const own = replay.steps.filter((step) => step.isViewerDecision);
  for (const [position, step] of own.entries()) {
    const gap = gapOf(step);
    if (gap === null || (found !== null && gap.units <= found.units)) continue;
    // One decimal, as the panel's table prints the same row.
    const amount = formatUnits(gap.units, { decimals: 1 });
    const ahead = ACTION_NAME[gap.ahead];
    const sentence = `Decision ${position + 1} is worth a look: ${ahead} was ahead by ${amount}.`;
    found = { index: step.index, units: gap.units, sentence };
  }
  return found === null ? null : { index: found.index, sentence: found.sentence };
}
