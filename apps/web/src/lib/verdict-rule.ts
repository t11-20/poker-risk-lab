/**
 * The plain sentence above the Lab's verdict figures, saying what the verdict judges. Without it the
 * correct figures read as contradictory, a call "consistent" beside a better raise row.
 */

import { formatSignedUnits, formatUnits } from '@prl/ui/format';
import type { Consistency, ScenarioAction } from './consistency.ts';

const ACTION_NAME: Readonly<Record<ScenarioAction, string>> = {
  fold: 'folding',
  check: 'checking',
  call: 'calling',
  bet: 'betting',
  raise: 'raising',
};

/** Below this, two figures print the same at the panel's precision. */
const LEVEL = 0.05;

/** `null` for an unpriced action. States the rule and the reading, never the outcome the chip says. */
export function verdictRuleSentence(judgement: Consistency, action: ScenarioAction): string | null {
  if (judgement.behindBenchmarkUnits === null || judgement.chosenEv === null) return null;
  const allowance = formatUnits(judgement.toleranceUnits);

  if (action === 'fold') {
    const benchmark = formatSignedUnits(judgement.benchmarkEv, { decimals: 1 });
    return (
      'A fold is judged the other way round. It counts as consistent unless another row beats it by ' +
      `more than ${allowance}. Rows that rely on an assumed fold rate are left out. ` +
      `The best of the rest here is worth ${benchmark}.`
    );
  }

  // Named only when its figure differs, or the action would be "beaten" by itself. Only a row the
  // reading set aside can read higher than it, so that case points at the Coach's reason.
  const { reading } = judgement;
  const gap = reading === null ? 0 : reading.ev - judgement.chosenEv;
  const name = ACTION_NAME[action];
  const capital = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  const named =
    reading === null || Math.abs(gap) < LEVEL
      ? ''
      : gap > 0
        ? ` The Coach's reading, ${reading.name}, is there for comparison and does not have to be matched.`
        : ` ${capital} shows a higher figure than the Coach's reading, ${reading.name}. The Coach's reading sets aside the rows that read higher, and says why.`;
  return (
    `The verdict asks one thing: is ${name} worth at least as much as folding? Folding is worth 0. ` +
    `${capital} counts as consistent if it falls up to ${allowance} short.${named}`
  );
}
