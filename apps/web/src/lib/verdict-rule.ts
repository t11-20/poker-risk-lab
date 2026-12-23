/**
 * The Lab verdict in words: the result sentence a reader sees first, and the comparison with folding
 * that the verdict rests on, under the figures.
 */

import type { CoachReport } from '@prl/contracts';
import { formatPercent, formatUnits } from '@prl/ui/format';
import { isProbabilityFraction } from '@prl/ui/probability';
import { type Consistency, foldAssumingActions, type ScenarioAction } from './consistency.ts';

const ACTION_NAME: Readonly<Record<ScenarioAction, string>> = {
  fold: 'folding',
  check: 'checking',
  call: 'calling',
  bet: 'betting',
  raise: 'raising',
};

/** Below this, two figures print the same at the panel's precision. */
const LEVEL = 0.05;

const capitalised = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const amount = (value: number): string => formatUnits(Math.abs(value), { decimals: 1 });

/** The allowance as printed, unrounded, because a quarter of a blind is often a fraction. */
export function allowanceUnits(judgement: Consistency): string {
  const { toleranceUnits: units } = judgement;
  return formatUnits(units, { decimals: Number.isInteger(units) ? 0 : Number.isInteger(units * 10) ? 1 : 2 });
}

/** What the reader is told in place of a verdict when the scenario folds for something chips do not count. */
export function beyondTheCountNote(judgement: Consistency, reason: string): string {
  return (
    `In chips, ${ACTION_NAME[judgement.benchmarkAction]} is ahead by ${amount(judgement.benchmarkEv)}. ` +
    `This scenario folds for something the app does not count: ${reason}.`
  );
}

/**
 * The share of the pot against the share a call needs, or nothing when no single price decides the
 * call, or when the call row's sign disagrees with them, as implied odds can make it.
 */
function shareSentence(report: CoachReport): string {
  const { heroEquity } = report.equity;
  const { breakEvenEquity, splitAcrossPots } = report.potOdds;
  const call = report.candidates.find((row) => row.action === 'call');
  if (report.toCall <= 0 || splitAcrossPots === true || call === undefined) return '';
  if (!isProbabilityFraction(heroEquity) || !isProbabilityFraction(breakEvenEquity)) return '';
  if (Math.abs(call.ev) >= LEVEL && call.ev > 0 !== heroEquity >= breakEvenEquity) return '';
  return ` On average your hand wins ${formatPercent(heroEquity)} of the pot. A call needs ${formatPercent(breakEvenEquity)}.`;
}

/** `null` for an action the verdict did not judge, which has its own words. */
export function resultSentence(
  judgement: Consistency,
  action: ScenarioAction,
  report: CoachReport,
  setAside: readonly ScenarioAction[] = [],
): string | null {
  const { chosenEv, behindBenchmarkUnits: behind } = judgement;
  if (chosenEv === null || behind === null) return null;
  const share = action === 'call' || action === 'fold' ? shareSentence(report) : '';

  if (action === 'fold') {
    // A fold is judged on rows that assume no folds and are not set aside, so "best other" needs a qualifier.
    const qualified = foldAssumingActions(report).length > 0 || setAside.length > 0;
    const best = qualified ? 'the best choice it was compared with' : 'the best other choice';
    if (behind >= LEVEL) return `Folding was worth about ${amount(behind)} less than ${best}.${share}`;
    if (judgement.benchmarkEv > 0) return `Folding was worth about the same as ${best}.${share}`;
    const none = qualified ? 'Nothing it was compared with' : 'No other choice';
    return `${none} was worth more than folding.${share}`;
  }

  const name = capitalised(ACTION_NAME[action]);
  if (Math.abs(chosenEv) < LEVEL) return `${name} and folding were worth about the same.${share}`;
  const direction = chosenEv > 0 ? 'more' : 'less';
  return `${name} was worth about ${amount(chosenEv)} ${direction} than folding.${share}`;
}

/** For a figure higher than the reading beside it, which would otherwise look like a mistake. */
function aboveReading(judgement: Consistency, figure: number): string {
  const { reading } = judgement;
  return reading !== null && figure - reading.ev >= LEVEL
    ? ' The analysis in full, below, says why its reading is not the highest figure.'
    : '';
}

/** `null` for an action the verdict did not judge. States the comparison the verdict rests on. */
export function verdictRuleSentence(
  judgement: Consistency,
  action: ScenarioAction,
  report: CoachReport,
): string | null {
  const { behindBenchmarkUnits: behind, chosenEv, close } = judgement;
  if (behind === null || chosenEv === null) return null;
  const tie = 'That is too close to separate.';

  if (action === 'fold') {
    if (behind <= 0) {
      const leftOut =
        foldAssumingActions(report).length > 0
          ? ' Rows that count on the opponent folding are left out.'
          : '';
      return `No other choice here is worth more than folding.${leftOut}`;
    }
    const why = aboveReading(judgement, judgement.benchmarkEv);
    return close
      ? `The best other choice is only ${amount(behind)} ahead of folding. ${tie}${why}`
      : `${capitalised(ACTION_NAME[judgement.benchmarkAction])} is worth ${amount(behind)} more than folding.${why}`;
  }

  const name = capitalised(ACTION_NAME[action]);
  const why = aboveReading(judgement, chosenEv);
  if (close) return `${name} and folding are within ${allowanceUnits(judgement)} of each other. ${tie}${why}`;
  return `${name} is worth ${amount(chosenEv)} ${chosenEv >= 0 ? 'more' : 'less'} than folding.${why}`;
}
