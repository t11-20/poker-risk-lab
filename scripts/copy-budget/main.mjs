/**
 * Prints each unit's measured words, long sentences and ceiling. `--lower` rewrites budgets.tsv and
 * raises.tsv, prints every line it adds, lowers or removes, and never raises a ceiling.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ceilingsToLower,
  formatBudgets,
  formatRaises,
  formatTotals,
  parseBudgets,
  parseRaises,
} from './budget.mjs';
import { collectUnits } from './collect.mjs';
import { closeParser } from './extract.mjs';
import { mergeBaseBudgets } from './history.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const file = join(here, 'budgets.tsv');
const raisesFile = join(here, 'raises.tsv');
const units = collectUnits();
closeParser();
const entries = parseBudgets(readFileSync(file, 'utf8'));
const raises = parseRaises(readFileSync(raisesFile, 'utf8'));
const lower = process.argv.includes('--lower');

function printReport(ceilingEntries) {
  const byId = new Map();
  for (const entry of ceilingEntries) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  const sorted = [...units].sort((left, right) => left.id.localeCompare(right.id));
  for (const unit of sorted) {
    const entry = byId.get(unit.id);
    const ceiling = entry === undefined ? 'none\tnone' : `${entry.words}\t${entry.longSentences}`;
    console.log(`${unit.id}\t${unit.words}\t${unit.longSentences}\t${ceiling}`);
  }
  console.log(formatTotals(units));
}

if (lower) {
  const history = mergeBaseBudgets();
  if (history.skip !== undefined) {
    console.error(`copy budget: new lines are not checked against the merge base: ${history.skip}`);
  }
  const result = ceilingsToLower(units, entries, raises, history.entries ?? null);
  if (result.entries === null) {
    console.error('copy budget: refusing to rewrite; these units are above their ceiling');
    for (const problem of result.over) console.error(problem);
    printReport(entries);
    process.exitCode = 1;
  } else {
    writeFileSync(file, formatBudgets(result.entries));
    writeFileSync(raisesFile, formatRaises(result.raises));
    printReport(result.entries);
    for (const entry of result.added) console.log(`added\t${entry}`);
    for (const entry of result.lowered) console.log(`lowered\t${entry}`);
    for (const entry of result.removed) console.log(`removed\t${entry}`);
    for (const raise of result.droppedRaises) console.log(`removed raise\t${raise}`);
  }
} else {
  printReport(entries);
}
