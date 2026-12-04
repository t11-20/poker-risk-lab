/**
 * The default strength table and the ranges built on it. The table is read from a checked-in copy; the
 * measuring code is in `strength-table.ts`, which this file's data never feeds, so the generator can
 * rewrite a broken copy.
 */

import { type ParsedRange, parseRange } from './ranges.ts';
import {
  type HandClassStrength,
  HandRankingError,
  type StrengthTable,
  strengthTableFromCopy,
} from './strength-table.ts';
import { DEFAULT_STRENGTH_TABLE } from './strength-table-data.ts';

/**
 * The package's only cached state. Safe because `strengthTable()` takes no arguments, so the memo
 * changes when the work happens, never the answer.
 */
let memoisedDefaultTable: StrengthTable | null = null;

/**
 * `computeStrengthTable()` at the defaults, read from its checked-in output: building it costs about
 * 3 CPU-s in every process and thread that asks. `hand-ranking.test.ts` recomputes it and compares.
 */
export function strengthTable(): StrengthTable {
  memoisedDefaultTable ??= strengthTableFromCopy(DEFAULT_STRENGTH_TABLE);
  return memoisedDefaultTable;
}

/**
 * The strongest classes covering at least `percent` of dealt hands, including the class that crosses it.
 * Classes come in lumps of 6, 4 or 12 combos, so `fractionOfAllHands` reports what was covered.
 * Built through `parseRange` so range construction has one code path.
 */
export function topPercentRange(percent: number): ParsedRange {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) {
    throw new HandRankingError(`percent must be a finite number, received ${String(percent)}`);
  }
  if (percent <= 0 || percent > 100) {
    throw new HandRankingError(`percent must be greater than 0 and at most 100, received ${percent}`);
  }

  const table = strengthTable();
  const labels: string[] = [];
  for (const entry of table.entries) {
    labels.push(entry.label);
    if (entry.cumulativePercent >= percent) break;
  }
  if (labels.length === 0) {
    throw new HandRankingError('the strength table is empty, so no top-percentage range can be built');
  }
  return parseRange(labels.join(', '));
}

/** The measured entry for one class label, or `null` if the label is not a class. */
export function strengthOf(label: string, table: StrengthTable = strengthTable()): HandClassStrength | null {
  for (const entry of table.entries) {
    if (entry.label === label) return entry;
  }
  return null;
}
