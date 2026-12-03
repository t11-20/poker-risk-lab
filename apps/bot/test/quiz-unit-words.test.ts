// The prompt, the band and the verdict name the question's unit, and the working names the figure's.
// variance-q3 asked in big blinds, graded a big-blind figure, and told the reader to type units.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quizzes } from '@prl/content';
import { calculate, figureLine, figureText, parseNumber } from '../src/learn.ts';

test('a numeric question is answered in the unit its graded figure is printed in', () => {
  const checked: string[] = [];
  for (const quiz of quizzes()) {
    for (const question of quiz.questions) {
      if (question.kind !== 'numeric') continue;
      const figure = calculate(question.calculation).figures[question.field];
      assert.ok(figure !== undefined, `${question.id}: no ${question.field} figure`);
      // A bare number has no word to disagree with.
      if (figure.words === '') continue;
      assert.equal(
        figureLine(figure),
        `${figure.label}: ${figureText(figure.value, question.unit)}`,
        `${question.id}: the working and the answer name different units`,
      );
      checked.push(question.id);
    }
  }
  assert.ok(checked.includes('variance-q3'), `variance-q3 was not checked; only ${checked.join(', ')}`);
});

test('an answer typed with "big blinds" after it is read as the number', () => {
  assert.equal(parseNumber('2,846 big blinds'), 2846);
  assert.equal(parseNumber('1 big blind'), 1);
});
