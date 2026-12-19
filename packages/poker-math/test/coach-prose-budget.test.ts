/**
 * Word ceilings for the Coach prose a reader sees at every decision without opening anything. They hold
 * over every golden view, so a template that grows on one street fails here. Words are whitespace
 * tokens, so "27.8%" and "/" each count as one.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { CoachReport } from '@prl/contracts';

const PINNED = JSON.parse(
  readFileSync(new URL('./fixtures/coach-views.json', import.meta.url), 'utf8'),
) as readonly { readonly name: string; readonly report: CoachReport }[];

const words = (text: string): number => text.split(/\s+/u).filter(Boolean).length;
const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+(?=[A-Z0-9])/u).filter(Boolean);

interface Budget {
  readonly field: string;
  readonly text: (report: CoachReport) => readonly string[];
  readonly total: number;
  readonly perItem?: number;
  readonly perSentence?: number;
}

const BUDGETS: readonly Budget[] = [
  { field: 'potOdds.summary', text: (report) => [report.potOdds.summary ?? ''], total: 60 },
  { field: 'suggestion.reason', text: (report) => [report.suggestion.reason], total: 60, perSentence: 25 },
  { field: 'assumptions', text: (report) => report.assumptions, total: 100, perItem: 30 },
  {
    field: 'uncertainty.summary and limitations',
    text: (report) => [report.uncertainty.summary, ...report.uncertainty.limitations],
    total: 60,
  },
];

/** Every way `report` breaks a budget, as sentences a failure can print. */
function overruns(report: CoachReport, budgets: readonly Budget[] = BUDGETS): string[] {
  const found: string[] = [];
  for (const budget of budgets) {
    const items = budget.text(report);
    const total = words(items.join(' '));
    if (total > budget.total) found.push(`${budget.field}: ${total} words, ceiling ${budget.total}`);
    for (const item of items) {
      if (budget.perItem !== undefined && words(item) > budget.perItem) {
        found.push(`${budget.field}: an item of ${words(item)} words, ceiling ${budget.perItem}: ${item}`);
      }
      for (const sentence of sentences(item)) {
        if (budget.perSentence !== undefined && words(sentence) > budget.perSentence) {
          found.push(`${budget.field}: a sentence of ${words(sentence)} words: ${sentence}`);
        }
      }
    }
  }
  return found;
}

test('the budgets read real prose from every golden view', () => {
  assert.equal(PINNED.length, 5, 'a sweep of nothing is not a pass');
  for (const { name, report } of PINNED) {
    for (const budget of BUDGETS) {
      assert.ok(words(budget.text(report).join(' ')) > 0, `${budget.field} is empty in ${name}`);
    }
  }
});

for (const { name, report } of PINNED) {
  test(`the Coach's visible prose fits its budget: ${name}`, () => {
    assert.deepEqual(overruns(report), []);
  });
}

test('each field padded past its ceiling fails (control)', () => {
  const [first] = PINNED;
  assert.ok(first !== undefined);
  const padding = Array.from({ length: 61 }, () => 'word').join(' ');
  const { report } = first;
  const padded: CoachReport = {
    ...report,
    potOdds: { ...report.potOdds, summary: `${report.potOdds.summary ?? ''} ${padding}` },
    suggestion: { ...report.suggestion, reason: `${report.suggestion.reason} ${padding}` },
    assumptions: [...report.assumptions.slice(0, -1), `${report.assumptions.at(-1) ?? ''} ${padding}`],
    uncertainty: { ...report.uncertainty, summary: `${report.uncertainty.summary} ${padding}` },
  };
  const found = overruns(padded);
  for (const budget of BUDGETS) {
    assert.ok(
      found.some((line) => line.startsWith(`${budget.field}:`)),
      `${budget.field} did not fail: ${found.join('\n')}`,
    );
  }
  assert.ok(
    found.some((line) => line.includes('an item of')),
    'the per-item ceiling did not fail',
  );
  assert.ok(
    found.some((line) => line.includes('a sentence of')),
    'the per-sentence ceiling did not fail',
  );
});
