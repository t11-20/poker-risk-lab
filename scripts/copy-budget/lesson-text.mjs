/**
 * The text a reader meets in a lesson, and the reading time it implies. The copy budget and the
 * `estimatedMinutes` check read lessons through this one file, so their word counts cannot disagree.
 */

import { HAND_RANKINGS } from '../../packages/contracts/src/hand-rankings.ts';
import { joinReaderChunks, wordsIn } from './measure.mjs';

/** A typical adult's silent reading speed for prose. */
export const WORDS_PER_MINUTE = 200;

/** A calculator asks the reader to stop and read a worked figure, which words alone undercount. */
export const MINUTES_PER_CALCULATOR = 1;

export const MIN_LESSON_MINUTES = 2;

/** How far a lesson's stated minutes may sit from the formula before the check fails. */
export const MINUTES_TOLERANCE = 1;

function blockChunks(block) {
  switch (block.kind) {
    case 'prose':
    case 'heading':
      return [block.text];
    case 'list':
      return block.items;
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
    default:
      throw new Error(`unknown lesson block ${block.kind}`);
  }
}

export function lessonChunks(lesson) {
  const chunks = [lesson.title, lesson.summary, ...lesson.keyTakeaways];
  for (const block of lesson.blocks) {
    for (const chunk of blockChunks(block)) chunks.push(chunk);
  }
  return chunks;
}

export function lessonReading(lesson) {
  const words = wordsIn(joinReaderChunks(lessonChunks(lesson))).length;
  const calculators = lesson.blocks.filter((block) => block.kind === 'liveCalculation').length;
  const minutes = Math.max(
    MIN_LESSON_MINUTES,
    Math.ceil(words / WORDS_PER_MINUTE + calculators * MINUTES_PER_CALCULATOR),
  );
  return { words, calculators, minutes };
}

export function readingTimeProblems(lessons) {
  const problems = [];
  for (const lesson of lessons) {
    const { words, calculators, minutes } = lessonReading(lesson);
    if (Math.abs(lesson.estimatedMinutes - minutes) > MINUTES_TOLERANCE) {
      problems.push(
        `${lesson.id}: estimatedMinutes is ${lesson.estimatedMinutes}, but ${words} words at ` +
          `${WORDS_PER_MINUTE} a minute and ${calculators} calculators make ${minutes}`,
      );
    }
  }
  return problems;
}
