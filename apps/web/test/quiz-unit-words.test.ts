// The answer label, the band and the verdict name the question's unit, and the working beside them names
// the figure's. variance-q3 asked in big blinds, graded a big-blind figure, and labelled it "units".

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { quizzes } from '@prl/content';
import { expectedAnswerFor, formatQuizValue } from '../src/lib/learn-calculations.ts';
import { QUIZ_UNIT_WORDS, quizAnswerLabel, quizBandWords } from '../src/lib/quiz-tolerance.ts';

const numeric = quizzes()
  .flatMap((quiz) => quiz.questions)
  .flatMap((question) => (question.kind === 'numeric' ? [question] : []));

describe('a numeric question names the unit of the figure it is graded against', () => {
  it('in the label, the band and the verdict', () => {
    const checked: string[] = [];
    for (const question of numeric) {
      const outcome = expectedAnswerFor(question);
      assert.ok(outcome.ok, `${question.id}: ${outcome.ok ? '' : outcome.reason}`);
      const shown = outcome.expected.figure.unit;
      if (typeof shown !== 'string') continue;
      const words = QUIZ_UNIT_WORDS[question.unit];
      assert.equal(words, shown, `${question.id} is answered in "${words}" beside a figure in "${shown}"`);
      assert.ok(quizAnswerLabel(question.unit).endsWith(` ${shown}`), `${question.id}: the label`);
      assert.equal(quizBandWords(question.unit), ` ${shown}`, `${question.id}: the band`);
      assert.ok(formatQuizValue(1, question.unit).endsWith(` ${shown}`), `${question.id}: the verdict`);
      checked.push(question.id);
    }
    assert.ok(checked.includes('variance-q3'), `variance-q3 was not checked; only ${checked.join(', ')}`);
  });

  it('says big blinds for a big-blind answer', () => {
    assert.equal(quizAnswerLabel('bigBlinds'), 'Your answer, in big blinds');
    assert.equal(quizBandWords('bigBlinds'), ' big blinds');
  });
});
