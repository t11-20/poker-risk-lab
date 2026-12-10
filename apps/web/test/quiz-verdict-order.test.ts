/**
 * Each answer is posted as it is given, and responses can arrive in any order. A verdict belongs on
 * screen only while the answer it graded is still the latest one posted for its question, or a slow
 * response for an earlier answer replaces the verdict on the answer showing.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { quizForLesson } from '@prl/content';
import type { Quiz } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { isLatestPosted, type QuizAnswer, type QuizVerdict } from '../src/lib/quiz-attempts.ts';
import { importPage, markup } from './page-render.ts';

const QUESTION = 'q-pot-odds';
const WRONG: QuizAnswer = { kind: 'choice', index: 0 };
const RIGHT: QuizAnswer = { kind: 'choice', index: 2 };
const graded = (correct: boolean): QuizVerdict => ({
  state: 'live',
  correct,
  explanation: '',
  expected: null,
});

describe('a verdict lands only for the latest answer posted', () => {
  it('drops the earlier answer’s response when it arrives after the later one’s', () => {
    const posted = new Map<string, QuizAnswer>();
    const verdicts = new Map<string, QuizVerdict>();
    const land = (sent: QuizAnswer, verdict: QuizVerdict): void => {
      if (isLatestPosted(posted, QUESTION, sent)) verdicts.set(QUESTION, verdict);
    };

    posted.set(QUESTION, WRONG);
    posted.set(QUESTION, RIGHT);
    land(RIGHT, graded(true));
    land(WRONG, graded(false));

    assert.deepEqual(verdicts.get(QUESTION), graded(true));
  });

  it('compares identity, so the same choice pressed again is a new post', () => {
    const again: QuizAnswer = { kind: 'choice', index: 0 };
    const posted = new Map<string, QuizAnswer>([[QUESTION, again]]);
    assert.equal(isLatestPosted(posted, QUESTION, WRONG), false);
    assert.equal(isLatestPosted(posted, QUESTION, again), true);
  });

  it('is asked by the runner before it stores a response', () => {
    const source = readFileSync(new URL('../src/components/QuizRunner.tsx', import.meta.url), 'utf8');
    const landing = source.slice(source.indexOf('await submitQuizAttempt('));
    const guard = landing.indexOf('isLatestPosted(posted.current, questionId, answerSent)');
    assert.ok(guard > 0, 'the response is stored without asking whether its answer is still the latest');
    assert.ok(
      guard < landing.indexOf('.set(questionId, { answer: answerSent, verdict })'),
      'the guard runs after the store',
    );
  });

  it('shows pending immediately when the reader checks the same choice again', async () => {
    const runner = '../src/components/QuizRunner.tsx';
    const runnerUrl = new URL(runner, import.meta.url).href;
    const react = JSON.stringify(import.meta.resolve('react'));
    const seededReact = `data:text/javascript,${encodeURIComponent(`
      import { useState as reactUseState } from ${react};
      export * from ${react};
      let values = [];
      export function seed(...state) { values = state; }
      export function useState(initial) { return reactUseState(values.length ? values.shift() : initial); }
    `)}`;
    const { seed } = (await import(seededReact)) as { seed(...values: unknown[]): void };
    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'react' && context.parentURL === runnerUrl) {
          return { url: seededReact, shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
    });
    const { QuizRunner } = await importPage<{
      QuizRunner(props: { quiz: Quiz; lessonTitleId: null; lessonTitle: null }): ReactElement;
    }>(runner).finally(() => hook.deregister());
    const fixture = quizForLesson('pot-odds');
    const question = fixture?.questions.find((entry) => entry.kind === 'multipleChoice');
    assert.ok(fixture && question);
    const quiz = { ...fixture, questions: [question] };
    const verdicts = new Map([[question.id, { answer: WRONG, verdict: graded(false) }]]);

    const render = (answer: QuizAnswer) => {
      seed(0, 0, new Map([[question.id, answer]]), verdicts, true);
      return markup(createElement(QuizRunner, { quiz, lessonTitleId: null, lessonTitle: null }));
    };
    assert.match(render(WRONG), /Recorded on your record as a question you have answered\./u);
    const pending = render({ ...WRONG });
    const note = pending.match(/role="status"[^>]*>.*?<p class="prl-note">([^<]*)<\/p>/u)?.[1];
    assert.match(note ?? '', /^Checking your answer\./u);
  });
});
