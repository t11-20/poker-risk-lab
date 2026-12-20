/**
 * Prints each unit's measured words, long sentences and ceiling. `--lower` rewrites budgets.tsv
 * only where a ceiling falls, and refuses when any unit is already above its ceiling.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ceilingsToLower, formatBudgets, formatTotals, parseBudgets } from './budget.mjs';
import { collectUnits } from './collect.mjs';
import { closeParser } from './extract.mjs';

const file = join(dirname(fileURLToPath(import.meta.url)), 'budgets.tsv');
const units = collectUnits();
closeParser();
const entries = parseBudgets(readFileSync(file, 'utf8'));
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
  const result = ceilingsToLower(units, entries);
  if (result.entries === null) {
    console.error('copy budget: refusing to rewrite; these units are above their ceiling');
    for (const line of result.over) console.error(line);
    printReport(entries);
    process.exitCode = 1;
  } else {
    writeFileSync(file, formatBudgets(result.entries));
    printReport(result.entries);
  }
} else {
  printReport(entries);
}
