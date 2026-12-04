/**
 * Two options that read the same leave one of them unanswerable, whichever is marked correct, so the
 * validator refuses a question exactly when two of its options match after case and spacing.
 * Labels: property-tested (cases and seed printed below).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectContentProblems, type RawContent } from '../../src/index.ts';

const SEED = 20261204;

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function oneQuestion(question: Record<string, unknown>): RawContent {
  return {
    version: 'property',
    lessons: [],
    scenarios: [],
    glossary: [],
    quizzes: [
      {
        id: 'property-quiz',
        title: 'Property quiz',
        topic: 'pot-odds-and-ev',
        reviewAdvice: 'Generated for a property test.',
        questions: [
          { id: 'property-q', prompt: 'A generated question.', explanation: 'Generated.', ...question },
        ],
      },
    ],
  };
}

/** Pairwise over words, upper-cased: a different route from the validator's normalised map key. */
function sameOption(a: string, b: string): boolean {
  const words = (text: string): string => text.split(/\s+/u).filter(Boolean).join(' ').toUpperCase();
  return words(a) === words(b);
}

test('a multiple-choice question is refused exactly when two options read the same', () => {
  const next = rng(SEED + 1);
  const stems = ['Call', 'Fold', 'Raise to 3x', 'Two pair'];
  const variant = (stem: string): string => {
    const cased = next() < 0.3 ? stem.toLowerCase() : next() < 0.2 ? stem.toUpperCase() : stem;
    const spaced = next() < 0.3 ? cased.replace(' ', '   ') : cased;
    return next() < 0.2 ? ` ${spaced}\t` : spaced;
  };
  let repeated = 0;
  let distinct = 0;
  for (let index = 0; index < 2000; index += 1) {
    const count = 2 + Math.floor(next() * 5);
    const options = Array.from({ length: count }, () =>
      variant(stems[Math.floor(next() * stems.length)] as string),
    );
    const problems = collectContentProblems(
      oneQuestion({ kind: 'multipleChoice', options, correctIndex: 0 }),
    );
    const repeats = options.some((option, i) =>
      options.slice(0, i).some((earlier) => sameOption(earlier, option)),
    );
    assert.equal(
      problems.length > 0,
      repeats,
      `seed ${SEED + 1}, ${JSON.stringify(options)}: ${problems.join('; ')}`,
    );
    if (repeats) repeated += 1;
    else distinct += 1;
  }
  console.log(`      seed ${SEED + 1}: ${repeated} with a repeat, ${distinct} distinct`);
  assert.ok(
    repeated >= 200 && distinct >= 200,
    `too few of one side: ${repeated} repeated, ${distinct} distinct`,
  );
});
