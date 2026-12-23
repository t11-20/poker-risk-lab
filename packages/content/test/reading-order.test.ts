/**
 * The curriculum number is the order a novice reads. A filename sort teaches pot odds before the
 * rule it was written to follow, so a pointer at "the next lesson" has to name the numbered neighbour.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HAND_RANKINGS, type Lesson, type LessonBlock } from '@prl/contracts';
import { collectContentProblems, content, lessonsInReadingOrder, readRawContent } from '../src/index.ts';

/** Novice order. Prerequisites already sit earlier; difficulty labels are unchanged. */
const NOVICE_ORDER = [
  'hand-flow',
  'betting-actions',
  'reading-the-board',
  'position-basics',
  'blinds-and-the-option',
  'counting-outs',
  'rule-of-2-and-4',
  'pot-odds',
  'expected-value',
  'all-ins-and-side-pots',
  'fold-equity',
  'bet-sizing',
  'stack-to-pot-ratio',
  'variance',
  'ranges-and-combos',
  'sample-size-and-risk-of-ruin',
  'tournament-chips-and-icm',
] as const;

const POINTER = new RegExp(
  [
    String.raw`\bthe next lesson\b`,
    String.raw`\bthe previous lesson\b`,
    String.raw`\bthe next topic\b`,
    String.raw`\blater in the syllabus\b`,
    String.raw`\bthe pot-odds topic\b`,
    String.raw`\bthe blinds lesson\b`,
    String.raw`\bthe variance lesson\b`,
    String.raw`\bthe stack-to-pot ratio lesson\b`,
  ].join('|'),
  'i',
);

interface PointerClaim {
  readonly relation: 'next' | 'previous' | 'later' | 'earlier';
  readonly targetId: string;
}

interface Classifier {
  readonly name: string;
  readonly claim: (lessonId: string, sentence: string) => PointerClaim | null;
}

const CLASSIFIERS: readonly Classifier[] = [
  {
    name: 'hand-flow names the actions lesson next',
    claim: (lessonId, sentence) =>
      lessonId === 'hand-flow' && /the next lesson covers most of them/i.test(sentence)
        ? { relation: 'next', targetId: 'betting-actions' }
        : null,
  },
  {
    name: 'position names the heads-up lesson next',
    claim: (lessonId, sentence) =>
      lessonId === 'position-basics' && /which is the next lesson/i.test(sentence)
        ? { relation: 'next', targetId: 'blinds-and-the-option' }
        : null,
  },
  {
    name: 'outs names the shortcut lesson next',
    claim: (lessonId, sentence) =>
      lessonId === 'counting-outs' && /the next lesson is about the shortcut/i.test(sentence)
        ? { relation: 'next', targetId: 'rule-of-2-and-4' }
        : null,
  },
  {
    name: 'the shortcut names pot odds next',
    claim: (lessonId, sentence) =>
      lessonId === 'rule-of-2-and-4' && /the next topic supplies the other half/i.test(sentence)
        ? { relation: 'next', targetId: 'pot-odds' }
        : null,
  },
  {
    name: 'expected value names pot odds as previous',
    claim: (lessonId, sentence) =>
      lessonId === 'expected-value' && /the previous lesson/i.test(sentence)
        ? { relation: 'previous', targetId: 'pot-odds' }
        : null,
  },
  {
    name: 'blinds postpones minimum defence frequency',
    claim: (lessonId, sentence) =>
      lessonId === 'blinds-and-the-option' &&
      /minimum defence frequency, later in the syllabus/i.test(sentence)
        ? { relation: 'later', targetId: 'fold-equity' }
        : null,
  },
  {
    name: 'blinds postpones the pot-odds comparison',
    claim: (lessonId, sentence) =>
      lessonId === 'blinds-and-the-option' && /the pot-odds topic completes/i.test(sentence)
        ? { relation: 'later', targetId: 'pot-odds' }
        : null,
  },
  {
    name: 'actions postpones stack-to-pot ratio',
    claim: (lessonId, sentence) =>
      lessonId === 'betting-actions' && /later in the syllabus/i.test(sentence)
        ? { relation: 'later', targetId: 'stack-to-pot-ratio' }
        : null,
  },
  {
    name: 'hand-flow postpones the blinds lesson',
    claim: (lessonId, sentence) =>
      lessonId === 'hand-flow' && /the blinds lesson covers that separately/i.test(sentence)
        ? { relation: 'later', targetId: 'blinds-and-the-option' }
        : null,
  },
  {
    name: 'expected value postpones the variance lesson',
    claim: (lessonId, sentence) =>
      lessonId === 'expected-value' && /the subject of the variance lesson/i.test(sentence)
        ? { relation: 'later', targetId: 'variance' }
        : null,
  },
  {
    name: 'tournament chips names the stack-to-pot ratio lesson earlier',
    claim: (lessonId, sentence) =>
      lessonId === 'tournament-chips-and-icm' && /the stack-to-pot ratio lesson/i.test(sentence)
        ? { relation: 'earlier', targetId: 'stack-to-pot-ratio' }
        : null,
  },
];

function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
}

function blockChunks(block: LessonBlock): string[] {
  switch (block.kind) {
    case 'prose':
    case 'heading':
      return [block.text];
    case 'list':
      return [...block.items];
    case 'callout':
      return [block.title, block.text];
    case 'formula':
      return [block.expression, block.explanation];
    case 'liveCalculation':
      return block.title === undefined ? [block.caption] : [block.caption, block.title];
    case 'handRankings':
      return HAND_RANKINGS.flatMap((row) => [row.name, row.meaning]);
    case 'scenarioLink':
      return [block.prompt];
    default: {
      const unreachable: never = block;
      return unreachable;
    }
  }
}

function sentencesIn(lesson: Lesson): string[] {
  const chunks = [lesson.title, lesson.summary, ...lesson.keyTakeaways];
  for (const block of lesson.blocks) {
    for (const chunk of blockChunks(block)) chunks.push(chunk);
  }
  const sentences: string[] = [];
  for (const chunk of chunks) {
    for (const sentence of sentencesOf(chunk)) sentences.push(sentence);
  }
  return sentences;
}

/** Empty when every pointer sentence agrees with `ids`. One problem per disagreement. */
export function pointerProblems(ids: readonly string[], lessons: readonly Lesson[]): string[] {
  const problems: string[] = [];
  const hits = new Map<string, number>();
  let pointers = 0;
  for (const lesson of lessons) {
    for (const sentence of sentencesIn(lesson)) {
      if (!POINTER.test(sentence)) continue;
      pointers += 1;
      const matched = CLASSIFIERS.filter((classifier) => classifier.claim(lesson.id, sentence) !== null);
      if (matched.length !== 1) {
        problems.push(`${lesson.id}: ${matched.length} classifiers for ${JSON.stringify(sentence)}`);
        continue;
      }
      const classifier = matched[0];
      if (classifier === undefined) continue;
      hits.set(classifier.name, (hits.get(classifier.name) ?? 0) + 1);
      const claim = classifier.claim(lesson.id, sentence);
      if (claim === null) continue;
      const from = ids.indexOf(lesson.id);
      const target = ids.indexOf(claim.targetId);
      if (from < 0 || target < 0) {
        problems.push(`${classifier.name}: missing id`);
        continue;
      }
      if (claim.relation === 'next' && target !== from + 1) {
        problems.push(`${classifier.name}: next is ${ids[from + 1] ?? 'none'}, not ${claim.targetId}`);
      }
      if (claim.relation === 'previous' && target !== from - 1) {
        problems.push(`${classifier.name}: previous is ${ids[from - 1] ?? 'none'}, not ${claim.targetId}`);
      }
      if (claim.relation === 'later' && target <= from) {
        problems.push(`${classifier.name}: ${claim.targetId} is not later than ${lesson.id}`);
      }
      if (claim.relation === 'earlier' && target >= from) {
        problems.push(`${classifier.name}: ${claim.targetId} is not earlier than ${lesson.id}`);
      }
    }
  }
  if (pointers < CLASSIFIERS.length) problems.push(`found ${pointers} pointer sentences`);
  for (const classifier of CLASSIFIERS) {
    if (hits.get(classifier.name) !== 1) {
      problems.push(`${classifier.name} matched ${hits.get(classifier.name) ?? 0} sentences`);
    }
  }
  return problems;
}

describe('the numbered curriculum', () => {
  it('is the novice order, and every lesson carries that number', () => {
    const lessons = lessonsInReadingOrder();
    assert.ok(lessons.length >= 17, `read ${lessons.length} lessons`);
    assert.deepEqual(
      lessons.map((lesson) => lesson.id),
      [...NOVICE_ORDER],
    );
    lessons.forEach((lesson, index) => {
      assert.equal(lesson.readingOrder, index + 1, lesson.id);
    });
    const ids = lessons.map((lesson) => lesson.id);
    assert.ok(ids.indexOf('rule-of-2-and-4') < ids.indexOf('pot-odds'));
    assert.ok(ids.indexOf('reading-the-board') < ids.indexOf('position-basics'));
    assert.ok(ids.indexOf('position-basics') < ids.indexOf('blinds-and-the-option'));
  });

  it('agrees with every next-lesson, previous-lesson and syllabus pointer', () => {
    const lessons = content().lessons;
    assert.ok(lessons.length >= 17, `read ${lessons.length} lessons`);
    const problems = pointerProblems(
      lessonsInReadingOrder().map((lesson) => lesson.id),
      lessons,
    );
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('NEGATIVE CONTROL — putting stack-to-pot ratio after the tournament lesson breaks the pointer', () => {
    const ids = [...NOVICE_ORDER];
    const ratio = ids.indexOf('stack-to-pot-ratio');
    const tournament = ids.indexOf('tournament-chips-and-icm');
    const swapped = [...ids];
    const ratioId = swapped[ratio];
    const tournamentId = swapped[tournament];
    assert.ok(ratioId !== undefined && tournamentId !== undefined);
    swapped[ratio] = tournamentId;
    swapped[tournament] = ratioId;
    const problems = pointerProblems(swapped, content().lessons);
    const line = problems.find((problem) => problem.includes('stack-to-pot ratio lesson'));
    console.log(`NEGATIVE CONTROL earlier pointer: ${line ?? problems.join(' | ')}`);
    assert.ok(line, problems.join('\n'));
  });

  it('NEGATIVE CONTROL — swapping blinds with the board lesson breaks the heads-up pointer', () => {
    const ids = [...NOVICE_ORDER];
    const blinds = ids.indexOf('blinds-and-the-option');
    const board = ids.indexOf('reading-the-board');
    const swapped = [...ids];
    const blindsId = swapped[blinds];
    const boardId = swapped[board];
    assert.ok(blindsId !== undefined && boardId !== undefined);
    swapped[blinds] = boardId;
    swapped[board] = blindsId;
    const problems = pointerProblems(swapped, content().lessons);
    const line = problems.find((problem) => problem.includes('heads-up'));
    console.log(`NEGATIVE CONTROL lesson pointer: ${line ?? problems.join(' | ')}`);
    assert.ok(line, problems.join('\n'));
  });
});

describe('readingOrder validation', () => {
  it('accepts the shipped files', () => {
    assert.deepEqual(collectContentProblems(readRawContent()), []);
  });

  it('NEGATIVE CONTROL — a prerequisite numbered later is refused', () => {
    const raw = structuredClone(readRawContent());
    const lessons = raw.lessons as { id: string; readingOrder: number }[];
    const hand = lessons.find((lesson) => lesson.id === 'hand-flow');
    const betting = lessons.find((lesson) => lesson.id === 'betting-actions');
    assert.ok(hand !== undefined && betting !== undefined);
    const handOrder = hand.readingOrder;
    hand.readingOrder = betting.readingOrder;
    betting.readingOrder = handOrder;
    const problems = collectContentProblems(raw);
    const line = problems.find((problem) => problem.includes('readingOrder'));
    console.log(`NEGATIVE CONTROL readingOrder swap: ${line ?? problems.join(' | ')}`);
    assert.match(line ?? '', /readingOrder/);
  });

  it('NEGATIVE CONTROL — a gap in the numbers is refused', () => {
    const raw = structuredClone(readRawContent());
    const lessons = raw.lessons as { id: string; readingOrder: number }[];
    const hand = lessons.find((lesson) => lesson.id === 'hand-flow');
    assert.ok(hand !== undefined);
    hand.readingOrder = 99;
    const problems = collectContentProblems(raw);
    const line = problems.find((problem) => problem.includes('no lesson is numbered'));
    console.log(`NEGATIVE CONTROL readingOrder gap: ${line ?? problems.join(' | ')}`);
    assert.match(line ?? '', /no lesson is numbered 1/);
  });

  it('NEGATIVE CONTROL — difficulty that falls along the reading order is refused', () => {
    const raw = structuredClone(readRawContent());
    const lessons = raw.lessons as { id: string; readingOrder: number; difficulty: string }[];
    const first = lessons.find((lesson) => lesson.readingOrder === 1);
    assert.ok(first !== undefined && first.difficulty === 'intro');
    first.difficulty = 'advanced';
    const problems = collectContentProblems(raw);
    const line = problems.find((problem) => problem.includes('.difficulty'));
    console.log(`NEGATIVE CONTROL difficulty falls: ${line ?? problems.join(' | ')}`);
    assert.match(line ?? '', /is intro at 2, after advanced/);
  });

  it('NEGATIVE CONTROL — difficulty that falls at the last lesson is refused too', () => {
    const raw = structuredClone(readRawContent());
    const lessons = raw.lessons as { id: string; readingOrder: number; difficulty: string }[];
    const lastOrder = Math.max(...lessons.map((lesson) => lesson.readingOrder));
    const last = lessons.find((lesson) => lesson.readingOrder === lastOrder);
    assert.ok(last !== undefined && last.difficulty !== 'intro' && lastOrder > 2);
    last.difficulty = 'intro';
    const problems = collectContentProblems(raw);
    const line = problems.find((problem) => problem.includes(`"${last.id}".difficulty`));
    console.log(`NEGATIVE CONTROL difficulty falls last: ${line ?? problems.join(' | ')}`);
    assert.match(line ?? '', new RegExp(`is intro at ${lastOrder}, after`, 'u'));
  });

  it('NEGATIVE CONTROL — a lesson without readingOrder is refused', () => {
    const raw = structuredClone(readRawContent());
    const lessons = raw.lessons as { id: string; readingOrder?: number }[];
    const index = lessons.findIndex((lesson) => lesson.id === 'hand-flow');
    const { readingOrder: _readingOrder, ...without } = lessons[index] ?? { id: '' };
    lessons[index] = without;
    const problems = collectContentProblems(raw);
    const line = `lessons[${index}].readingOrder: expected an integer, got undefined`;
    assert.ok(problems.includes(line), problems.join('\n'));
  });
});
