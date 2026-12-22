/**
 * The Lab verdict in words: the result sentence a reader sees first, and the rule under the figures.
 * Without the rule the correct figures read as contradictory, a call "consistent" beside a better raise.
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

/** The allowance only matters to a choice behind its benchmark at the panel's precision. */
export function fallsShort(judgement: Consistency): boolean {
  const behind = judgement.behindBenchmarkUnits;
  return behind !== null && behind >= LEVEL;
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

/** `null` for an unpriced or set-aside action, which has no figure to put in words. */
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

/** `null` for an unpriced action. States the rule and the reading, never the outcome the chip says. */
export function verdictRuleSentence(judgement: Consistency, action: ScenarioAction): string | null {
  if (judgement.behindBenchmarkUnits === null || judgement.chosenEv === null) return null;
  const allowance = formatUnits(judgement.toleranceUnits);
  const short = fallsShort(judgement);

  // The benchmark's figure is the "Judged against" row's, so it is not repeated here.
  if (action === 'fold') {
    const rule = 'A fold is judged the other way round, against the best row that assumes no folds.';
    return short
      ? `${rule} It counts as consistent unless that row beats it by more than ${allowance}.`
      : rule;
  }

  // Named only when its figure differs, or the action would be "beaten" by itself. Only a row the
  // reading set aside can read higher than it, so that case points at the Coach's reason.
  const { reading } = judgement;
  const gap = reading === null ? 0 : reading.ev - judgement.chosenEv;
  const name = ACTION_NAME[action];
  const capital = capitalised(name);
  const named =
    reading === null || Math.abs(gap) < LEVEL
      ? ''
      : gap > 0
        ? ` The Coach's reading, ${reading.name}, is there for comparison and does not have to be matched.`
        : ` ${capital} shows a higher figure than the Coach's reading, ${reading.name}. The Coach's reading sets aside the rows that read higher, and says why.`;
  return (
    `The verdict asks one thing: is ${name} worth at least as much as folding? Folding is worth 0.` +
    (short ? ` ${capital} counts as consistent if it falls up to ${allowance} short.` : '') +
    named
  );
}
