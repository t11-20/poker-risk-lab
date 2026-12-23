/**
 * `short` is the meaning a novice reads first. The shape rules live in the content validator.
 * Sentence length of the full definition is checked here, because the held rule-of-2-and-4 quotes
 * do not fit the three-sentence limit and a validator refusal would reject the shipped bundle.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { glossaryParts } from '@prl/contracts';
import { collectContentProblems, content, readRawContent } from '../src/index.ts';

function withShort(id: string, short: unknown): readonly string[] {
  const raw = structuredClone(readRawContent());
  const glossary = raw.glossary as Record<string, unknown>[];
  const index = glossary.findIndex((one) => one['id'] === id);
  const entry = glossary[index];
  assert.ok(entry !== undefined, `no glossary entry ${id}`);
  if (short === undefined) {
    glossary[index] = Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'short'));
  } else entry['short'] = short;
  return collectContentProblems(raw).filter((problem) => problem.includes('.short'));
}

describe('a glossary short meaning', () => {
  it('is present and well formed on every shipped term', () => {
    assert.deepEqual(collectContentProblems(readRawContent()), []);
  });

  it('is refused when it is missing, three words, fourteen words, or two sentences', () => {
    const missing = withShort('bet', undefined);
    assert.ok(
      missing.some((problem) => problem.includes('expected a string, got undefined')),
      missing.join('\n'),
    );

    const brief = withShort('bet', 'too few words');
    assert.ok(
      brief.some((problem) => problem.includes('needs 5 to 12 words, got 3')),
      brief.join('\n'),
    );

    const long = withShort(
      'bet',
      'one two three four five six seven eight nine ten eleven twelve thirteen fourteen',
    );
    assert.ok(
      long.some((problem) => problem.includes('needs 5 to 12 words, got 14')),
      long.join('\n'),
    );

    const two = withShort('bet', 'This has five words now. And five words more here.');
    assert.ok(
      two.some((problem) => problem.includes('must be one sentence')),
      two.join('\n'),
    );
  });

  it('is refused when it only repeats the term, or names a term filed later', () => {
    const named = withShort('bet', 'Bet bet bet bet bet');
    assert.ok(
      named.some((problem) => problem.includes("must say more than the term's own name")),
      named.join('\n'),
    );

    const later = withShort('check', 'a bluff when nothing is owed now');
    assert.ok(
      later.some((problem) => problem.includes('uses "bluff"') && problem.includes('later topic')),
      later.join('\n'),
    );
  });
});

/** A word is a token that contains a letter or a digit, the same cut the copy audit uses. */
function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter((token) => /[a-z0-9]/i.test(token));
}

function sentencesOf(text: string): string[] {
  const trimmed = text.trim();
  return trimmed === '' ? [] : trimmed.split(/(?<=[.!?])\s+/);
}

/**
 * The rule-of-2-and-4 entry is the exception: its held quotes do not fit in three sentences
 * without a sentence over 25 words. The exception must keep firing, or a quiet pass hides it.
 */
function definitionShapeProblems(
  entries: readonly { readonly id: string; readonly definition: string }[],
): string[] {
  const problems: string[] = [];
  for (const entry of entries) {
    const sentences = sentencesOf(entry.definition);
    if (entry.id === 'rule-of-2-and-4') {
      if (sentences.length <= 3) {
        problems.push(`${entry.id}: the sentence-count exception fired for a definition within the limit`);
      }
    } else if (sentences.length > 3) {
      problems.push(`${entry.id}: ${sentences.length} sentences, limit 3`);
    }
    for (const sentence of sentences) {
      const count = wordsOf(sentence).length;
      if (count > 25) problems.push(`${entry.id}: sentence of ${count} words`);
    }
  }
  return problems;
}

/** Two openings that must differ: one quotes held figures, one states the bar a clean out needs. */
const OPENS_ITS_OWN_WAY = ['dirty-out', 'rule-of-2-and-4'];

/** Entries that print their short meaning, then nearly the same sentence again. */
function saidTwice(
  entries: readonly { readonly id: string; readonly short?: string; readonly definition: string }[],
): string[] {
  const long = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]{4,}/gu) ?? []);
  return entries
    .filter((entry) => {
      const { lead, rest } = glossaryParts(entry);
      if (lead === null || rest === null) return false;
      const words = [...long(lead)];
      const next = long(sentencesOf(rest)[0] ?? '');
      return words.length > 0 && words.filter((word) => next.has(word)).length / words.length >= 0.6;
    })
    .map((entry) => entry.id);
}

describe('a glossary definition', () => {
  it('does not say its short meaning twice', () => {
    const entries = content().glossary;
    assert.ok(entries.length >= 100, `only ${entries.length} definitions read`);
    assert.deepEqual(saidTwice(entries).sort(), OPENS_ITS_OWN_WAY);
  });

  it('keeps every shipped sentence at 25 words or fewer, and at most three sentences', () => {
    const entries = content().glossary.map((entry) => ({ id: entry.id, definition: entry.definition }));
    assert.ok(entries.length >= 100, `only ${entries.length} definitions read`);
    assert.deepEqual(definitionShapeProblems(entries), []);
  });

  it('reports a fourth sentence and a 26-word sentence', () => {
    const four = definitionShapeProblems([
      { id: 'bet', definition: 'One word here. Two words here. Three words here. Four words here.' },
    ]);
    assert.ok(
      four.some((problem) => problem.includes('4 sentences')),
      four.join('\n'),
    );

    const long = definitionShapeProblems([
      {
        id: 'bet',
        definition:
          'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour twentyfive twentysix.',
      },
    ]);
    assert.ok(
      long.some((problem) => problem.includes('sentence of 26 words')),
      long.join('\n'),
    );
  });
});
