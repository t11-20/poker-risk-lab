/** A lesson's stated reading time follows its text, so a rewrite cannot leave the number behind. */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { lessonReading, readingTimeProblems } from './lesson-text.mjs';

const LESSONS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'packages/content/data/lessons');

function bundledLessons() {
  return readdirSync(LESSONS)
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => JSON.parse(readFileSync(join(LESSONS, name), 'utf8')));
}

describe('lesson reading times', () => {
  const lessons = bundledLessons();

  it('reads every bundled lesson', () => {
    assert.ok(lessons.length >= 17, `read ${lessons.length} lessons`);
    for (const lesson of lessons) assert.ok(lessonReading(lesson).words > 100, `${lesson.id} has no text`);
  });

  it('states each lesson at its words and calculators, within a minute', () => {
    assert.deepEqual(readingTimeProblems(lessons), []);
  });

  it('refuses a lesson that claims five minutes more than its text', () => {
    const [first] = lessons;
    const inflated = { ...first, estimatedMinutes: lessonReading(first).minutes + 5 };
    assert.equal(readingTimeProblems([inflated]).length, 1);
  });

  it('counts calculators and rounds up to the two-minute floor', () => {
    const block = { kind: 'liveCalculation', caption: 'one two three', calculation: {} };
    const lesson = { title: 'T', summary: 'S', keyTakeaways: [], blocks: [block, block, block] };
    assert.deepEqual(lessonReading(lesson), { words: 11, calculators: 3, minutes: 4 });
    assert.equal(lessonReading({ ...lesson, blocks: [] }).minutes, 2);
  });
});
