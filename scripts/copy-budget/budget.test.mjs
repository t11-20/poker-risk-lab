/**
 * The copy ratchet. Ceilings start at the measured text and may only sit a little above it.
 * Each control mutates a copy, so the repository files stay at the real ceilings.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { budgetProblems, formatTotals, longSlack, parseBudgets, wordSlack } from './budget.mjs';
import { collectUnits, EXCLUDED_FILE_NAMES } from './collect.mjs';
import { extractReaderChunks } from './extract.mjs';
import { joinReaderChunks, measureText } from './measure.mjs';

const BUDGETS = join(dirname(fileURLToPath(import.meta.url)), 'budgets.tsv');

function words(count) {
  return Array.from({ length: count }, () => 'alpha').join(' ');
}

function replaceUnit(units, id, text) {
  return units.map((unit) => (unit.id === id ? { ...unit, text, ...measureText(text) } : unit));
}

describe('measureText', () => {
  it('counts words, sentences, and a sentence of 26 words but not 25', () => {
    const measured = measureText(`Hello world. ${words(25)}. ${words(26)}.`);
    assert.equal(measured.words, 2 + 25 + 26);
    assert.equal(measured.sentences, 3);
    assert.equal(measured.longSentences, 1);
    assert.equal(measured.longestSentence, `${words(26)}.`);
    assert.equal(measureText('').words, 0);
    assert.equal(measureText('— —').words, 0);
    assert.equal(measureText('Call for 25.').words, 3);
  });

  it('keeps the static words of an interpolation and ignores a comment', () => {
    const hole = '$' + '{count}';
    const source = [
      `const label = \`You need ${hole} chips to call.\`;`,
      'const path = "app/learn";',
      '// Uses large sizes when it wants you to make a decision for real money.',
      'export function View() { return <p>Fold now.</p>; }',
    ].join('\n');
    const chunks = extractReaderChunks(source);
    const measured = measureText(joinReaderChunks(chunks));
    assert.match(joinReaderChunks(chunks), /You need chips to call/);
    assert.equal(measured.words, 7);
    assert.doesNotMatch(joinReaderChunks(chunks), /real money/);
    assert.match(joinReaderChunks(chunks), /Fold now/);
    const prose = extractReaderChunks(
      "export function View() { return <p>The lesson's body is here. The next sentence stays.</p>; }",
    );
    assert.deepEqual(prose, ["The lesson's body is here. The next sentence stays."]);
    const afterRegex = extractReaderChunks(
      "if (/[\"']/.test(text)) problems.push('has a second sentence');\nconst tip = 'Equity is how often you win.';",
    );
    assert.deepEqual(afterRegex, ['has a second sentence', 'Equity is how often you win.']);
  });
});

describe('copy budgets', () => {
  const units = collectUnits();
  const entries = parseBudgets(readFileSync(BUDGETS, 'utf8'));

  it('measures a non-empty set and every unit meets its ceiling', () => {
    const count = (prefix) => units.filter((unit) => unit.id.startsWith(prefix)).length;
    assert.ok(count('lesson/') >= 17, `lessons ${count('lesson/')}`);
    assert.ok(count('quiz/') >= 17, `quizzes ${count('quiz/')}`);
    assert.ok(count('glossary/') >= 80, `glossary ${count('glossary/')}`);
    assert.ok(count('scenario/') >= 36, `scenarios ${count('scenario/')}`);
    assert.ok(count('scenario-bundled/') >= 6, `bundled ${count('scenario-bundled/')}`);
    assert.ok(count('profile/') >= 12, `profiles ${count('profile/')}`);
    assert.ok(count('page/') >= 10, `pages ${count('page/')}`);
    assert.ok(EXCLUDED_FILE_NAMES.size >= 3);
    for (const name of ['commentary.ts', 'coach-views.json', 'legal-config.ts', '/terms/', '/privacy/']) {
      assert.equal(
        units.some((unit) => unit.id.includes(name)),
        false,
        name,
      );
    }
    const problems = budgetProblems(units, entries);
    assert.deepEqual(problems, [], problems.join('\n'));
    console.log(formatTotals(units));
  });

  it('NEGATIVE CONTROL — thirty extra words exceed the word ceiling', () => {
    const target = units.find((unit) => unit.id === 'lesson/hand-flow');
    assert.ok(target);
    const next = replaceUnit(units, target.id, `${target.text}\n${words(30)}.`);
    const problems = budgetProblems(next, entries);
    const line = problems.find(
      (problem) => problem.startsWith('lesson/hand-flow: ') && problem.includes('words exceeds'),
    );
    console.log(`NEGATIVE CONTROL extra words: ${line ?? problems.join(' | ')}`);
    assert.ok(line);
  });

  it('NEGATIVE CONTROL — a 40-word sentence exceeds the long-sentence ceiling', () => {
    const target = units.find((unit) => unit.id === 'lesson/hand-flow');
    assert.ok(target);
    const next = replaceUnit(units, target.id, `${target.text}\n${words(40)}.`);
    const problems = budgetProblems(next, entries);
    const line = problems.find((problem) => problem.includes('sentences over 25 words exceeds'));
    console.log(`NEGATIVE CONTROL long sentence: ${line ?? problems.join(' | ')}`);
    assert.ok(line);
  });

  it('NEGATIVE CONTROL — a missing budget entry is refused', () => {
    const next = entries.filter((entry) => entry.id !== 'lesson/hand-flow');
    const problems = budgetProblems(units, next);
    const line = problems.find((problem) => problem === 'lesson/hand-flow: no budget entry');
    console.log(`NEGATIVE CONTROL missing entry: ${line ?? problems.join(' | ')}`);
    assert.ok(line);
  });

  it('NEGATIVE CONTROL — an entry for a unit that is gone is refused', () => {
    const orphan = { id: 'lesson/not-a-real-lesson', words: 10, longSentences: 0 };
    const problems = budgetProblems(units, [...entries, orphan]);
    const line = problems.find((problem) => problem.includes('does not exist'));
    console.log(`NEGATIVE CONTROL orphan entry: ${line ?? problems.join(' | ')}`);
    assert.ok(line);
  });

  it('NEGATIVE CONTROL — a ceiling looser than the slack is refused', () => {
    const target = units.find((unit) => unit.id === 'lesson/hand-flow');
    assert.ok(target);
    const slack = wordSlack(target.words);
    const next = entries.map((entry) =>
      entry.id === target.id ? { ...entry, words: target.words + slack + 1 } : entry,
    );
    const problems = budgetProblems(units, next);
    const line = problems.find((problem) => problem.includes('word ceiling'));
    console.log(`NEGATIVE CONTROL loose ceiling: ${line ?? problems.join(' | ')}`);
    assert.ok(line);
    assert.equal(longSlack(0), 1);
  });

  it('refuses a budgets file that names nothing', () => {
    let thrown = null;
    try {
      parseBudgets('# only a comment\n\n');
    } catch (error) {
      thrown = error;
    }
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    console.log(`NEGATIVE CONTROL empty budgets: ${message}`);
    assert.match(message, /no entries/);
  });
});
