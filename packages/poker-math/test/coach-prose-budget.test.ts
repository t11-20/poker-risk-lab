/**
 * Word ceilings for the Coach prose: what a reader sees at every decision without opening anything, then
 * what the panel's disclosures hold. They hold over every golden view, so a template that grows on one
 * street fails here. Words are whitespace tokens, so "27.8%" and "/" each count as one. The outs working
 * is left out, because a range written out in full is data, not prose.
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
  { field: 'potOdds.summary', text: (report) => [report.potOdds.summary ?? ''], total: 51 },
  { field: 'suggestion.plain', text: (report) => [report.suggestion.plain], total: 26, perSentence: 25 },
  { field: 'suggestion.reason', text: (report) => [report.suggestion.reason], total: 52, perSentence: 19 },
  { field: 'assumptions', text: (report) => report.assumptions, total: 86, perItem: 29 },
  {
    field: 'uncertainty.summary and limitations',
    text: (report) => [report.uncertainty.summary, ...report.uncertainty.limitations],
    total: 55,
  },
  {
    field: 'potOdds.explanation',
    text: (report) => [report.potOdds.explanation],
    total: 97,
    perSentence: 25,
  },
  {
    field: 'stackContext.explanation',
    text: (report) => [report.stackContext.explanation],
    total: 114,
    perSentence: 25,
  },
  {
    field: 'suggestion.whatWouldChangeIt',
    text: (report) => report.suggestion.whatWouldChangeIt,
    total: 88,
    perSentence: 25,
  },
  { field: 'teachingNotes', text: (report) => report.teachingNotes, total: 171, perSentence: 25 },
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
  const padding = Array.from({ length: 164 }, () => 'word').join(' ');
  const { report } = first;
  const last = (items: readonly string[]) => [...items.slice(0, -1), `${items.at(-1) ?? ''} ${padding}`];
  const padded: CoachReport = {
    ...report,
    potOdds: {
      ...report.potOdds,
      summary: `${report.potOdds.summary ?? ''} ${padding}`,
      explanation: `${report.potOdds.explanation} ${padding}`,
    },
    suggestion: {
      ...report.suggestion,
      plain: `${report.suggestion.plain} ${padding}`,
      reason: `${report.suggestion.reason} ${padding}`,
      whatWouldChangeIt: last(report.suggestion.whatWouldChangeIt),
    },
    assumptions: last(report.assumptions),
    uncertainty: { ...report.uncertainty, summary: `${report.uncertainty.summary} ${padding}` },
    stackContext: { ...report.stackContext, explanation: `${report.stackContext.explanation} ${padding}` },
    teachingNotes: last(report.teachingNotes),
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
