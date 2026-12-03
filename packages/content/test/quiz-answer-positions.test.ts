/**
 * Options are shown in stored order, so where the answers sit is itself a hint. With 39 of 54 at the
 * second option, always picking it matched the lesson about 72% of the time.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quizzes } from '../src/index.ts';

const MAX_SHARE = 0.4;

function skewOf(positions: readonly number[], optionCount: number): string[] {
  const counts = Array.from({ length: optionCount }, () => 0);
  for (const position of positions) counts[position] = (counts[position] ?? 0) + 1;
  const problems: string[] = [];
  counts.forEach((count, position) => {
    const letter = 'ABCDEF'[position] ?? String(position);
    if (count === 0) problems.push(`option ${letter} is never the answer`);
    if (count > MAX_SHARE * positions.length) {
      problems.push(`option ${letter} is the answer ${count} times in ${positions.length}`);
    }
  });
  return problems;
}

test('the check refuses the spread the quizzes shipped with, and accepts an even one', () => {
  const shipped = [...Array(10).fill(0), ...Array(39).fill(1), ...Array(5).fill(2)];
  assert.deepEqual(skewOf(shipped, 4), [
    'option B is the answer 39 times in 54',
    'option D is never the answer',
  ]);
  assert.deepEqual(skewOf([0, 1, 2, 3, 0, 1, 2, 3], 4), []);
});

test('no option position holds a large share of the multiple-choice answers, and none holds none', () => {
  const byCount = new Map<number, number[]>();
  for (const quiz of quizzes()) {
    for (const question of quiz.questions) {
      if (question.kind !== 'multipleChoice') continue;
      const positions = byCount.get(question.options.length) ?? [];
      positions.push(question.correctIndex);
      byCount.set(question.options.length, positions);
    }
  }
  const swept = [...byCount.values()].reduce((sum, positions) => sum + positions.length, 0);
  assert.ok(swept >= 40, `only ${swept} multiple-choice question(s) read; a sweep of nothing is not a pass`);
  for (const [optionCount, positions] of byCount) {
    // A handful of questions with an unusual option count cannot be spread evenly.
    if (positions.length < optionCount * 3) continue;
    assert.deepEqual(skewOf(positions, optionCount), [], `${optionCount}-option questions`);
  }
});
