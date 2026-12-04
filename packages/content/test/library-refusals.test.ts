/**
 * A shape the validator accepts but the maths library refuses ships as a 500 on the learner's answer,
 * so each refusal here names the question or lesson that owns the bad item.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collectContentProblems, readRawContent } from '../src/index.ts';

type Editable = Record<string, unknown>;

function byId(list: readonly unknown[], id: string): Editable {
  const found = list.find(
    (entry): entry is Editable =>
      typeof entry === 'object' && entry !== null && (entry as Editable)['id'] === id,
  );
  assert.ok(found !== undefined, `no record "${id}"`);
  return found;
}

function withQuestion(id: string, edit: (question: Editable) => void): readonly string[] {
  const raw = structuredClone(readRawContent());
  edit(
    byId(
      raw.quizzes.flatMap((quiz) => (quiz as { questions: unknown[] }).questions),
      id,
    ),
  );
  return collectContentProblems(raw);
}

function withCalculation(id: string, edit: (calculation: Editable) => void): readonly string[] {
  return withQuestion(id, (question) => edit(question['calculation'] as Editable));
}

function exactlyOne(problems: readonly string[], pattern: RegExp): void {
  const matched = problems.filter((problem) => pattern.test(problem));
  assert.equal(matched.length, 1, `expected one match for ${pattern}, got: ${problems.join('; ')}`);
  assert.equal(problems.length, 1, `nothing else is refused: ${problems.join('; ')}`);
}

describe('a multiple-choice question', () => {
  it('is refused when two options say the same thing', () => {
    const problems = withQuestion('hand-flow-q1', (question) => {
      const options = question['options'] as string[];
      options[2] = options[0] as string;
    });
    exactlyOne(problems, /\.options\[2\]: question "hand-flow-q1": repeats option 0, "Two face down, five/);
  });

  it('is refused when the repeat differs only in case and spacing', () => {
    const problems = withQuestion('hand-flow-q1', (question) => {
      (question['options'] as string[])[3] = '  two face DOWN,   five community cards ';
    });
    exactlyOne(problems, /\.options\[3\]: question "hand-flow-q1": repeats option 0/);
  });
});

describe('a rule-of-2-and-4 calculation', () => {
  it('is refused above the out count the shortcut can price', () => {
    const problems = withCalculation('rule24-q2', (calculation) => {
      calculation['outs'] = 30;
    });
    exactlyOne(problems, /\.calculation\.outs: question "rule24-q2": .* 30 outs .* \(30 x 4 is 120%\)/);
  });

  it('is accepted at the ceiling for each street count', () => {
    for (const [outs, cardsToCome] of [
      [25, 2],
      [47, 1],
    ]) {
      const problems = withCalculation('rule24-q2', (calculation) => {
        calculation['outs'] = outs;
        calculation['cardsToCome'] = cardsToCome;
      });
      assert.deepEqual(problems, [], `${outs} outs, ${cardsToCome} to come`);
    }
    exactlyOne(
      withCalculation('rule24-q2', (calculation) => {
        calculation['outs'] = 26;
      }),
      /question "rule24-q2": .* at most 25/,
    );
  });

  it('names the lesson when the calculation is in a lesson block', () => {
    const raw = structuredClone(readRawContent());
    const blocks = byId(raw.lessons, 'rule-of-2-and-4')['blocks'] as Editable[];
    const block = blocks.find(
      (entry) => (entry['calculation'] as Editable | undefined)?.['kind'] === 'ruleOf24',
    );
    assert.ok(block !== undefined, 'the lesson has a rule-of-2-and-4 block');
    (block['calculation'] as Editable)['outs'] = 40;
    (block['calculation'] as Editable)['cardsToCome'] = 2;
    exactlyOne(collectContentProblems(raw), /\.calculation\.outs: lesson "rule-of-2-and-4": .* 40 outs/);
  });
});

describe('the other closed-form calculations', () => {
  it('refuse a fold-equity bet of 0', () => {
    exactlyOne(
      withCalculation('fold-equity-q2', (calculation) => {
        calculation['betSize'] = 0;
      }),
      /\.calculation\.betSize: question "fold-equity-q2": a bet of 0 is a check/,
    );
  });

  it('refuse a risk-of-ruin bankroll of 0', () => {
    exactlyOne(
      withCalculation('ror-q2', (calculation) => {
        calculation['bankrollBb'] = 0;
      }),
      /\.calculation\.bankrollBb: question "ror-q2": a bankroll of 0 is already ruined/,
    );
  });

  it('refuse ICM with no paid place', () => {
    exactlyOne(
      withCalculation('icm-q6', (calculation) => {
        calculation['payouts'] = [];
      }),
      /\.calculation\.payouts: question "icm-q6": ICM needs at least one paid place/,
    );
  });

  it('refuse ICM where every stack is zero', () => {
    exactlyOne(
      withCalculation('icm-q6', (calculation) => {
        calculation['stacks'] = (calculation['stacks'] as number[]).map(() => 0);
      }),
      /\.calculation\.stacks: question "icm-q6": every stack is zero/,
    );
  });

  it('accept one zero stack beside chips, which ICM prices', () => {
    const problems = withCalculation('icm-q6', (calculation) => {
      (calculation['stacks'] as number[])[0] = 0;
    });
    assert.deepEqual(problems, []);
  });
});
