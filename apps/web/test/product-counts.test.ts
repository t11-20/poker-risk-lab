/**
 * The counts the product prints about itself, checked against `contentStats()` and the bundle. They
 * are hand-typed literals in `.tsx` (read as text, because `node --test` cannot load `.tsx`). Prose is
 * pinned in `honesty-claims.test.ts`. Every phrase must be found, so a reworded page fails rather than going quiet.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { content, contentStats } from '@prl/content';
import { LEARN_GLOSSARY } from '../src/fixtures/learn-glossary.ts';
import { LEARN_LESSON_SUMMARIES } from '../src/fixtures/learn-lesson-summaries.ts';
import { LEARN_LESSONS } from '../src/fixtures/learn-lessons.ts';
import { LEARN_QUIZZES } from '../src/fixtures/learn-quizzes.ts';
import { RECORD_FIGURES } from '../src/lib/record-data.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');

const HOME = read('app', 'page.tsx');
const LEARN = read('app', 'learn', 'page.tsx');
// The evidence list and its counts moved off the home page to `/checks` in the 4.0 re-identity.
const CHECKS = read('lib', 'checks.ts');

interface StatedCount {
  readonly phrase: (n: number) => string;
  readonly page: string;
  readonly where: string;
  /** The figure, derived and never copied off the page. */
  readonly computed: () => number;
}

const stats = contentStats();
const bundle = content();

const STATED_COUNTS: readonly StatedCount[] = [
  {
    where: 'home page — lessons and topics',
    page: HOME,
    phrase: (n) => `${n} lessons across`,
    computed: () => stats.lessons,
  },
  {
    // The topics the lessons span. `topicsCovered` also counts the Lab's scenarios, which gave 11
    // beside a /learn index showing 10.
    where: 'home page — topics the lessons cover',
    page: HOME,
    phrase: (n) => `lessons across ${n} topics`,
    computed: () => new Set(bundle.lessons.map((lesson) => lesson.topic)).size,
  },
  {
    where: 'home page — glossary size',
    page: HOME,
    phrase: (n) => `A glossary of ${n} terms`,
    computed: () => stats.glossaryTerms,
  },
  {
    where: 'home page — scenario count',
    page: HOME,
    // The home bullet names the count. `/checks` still says every scenario carries a claim.
    phrase: (n) => `${n} scenarios`,
    computed: () => stats.scenarios,
  },
  {
    where: '/checks — every scenario carries a claim',
    page: CHECKS,
    phrase: (n) => `All ${n} scenarios carry qualitative claims`,
    computed: () => {
      const carrying = bundle.scenarios.filter((one) => one.expectedInsight.length > 0).length;
      assert.equal(carrying, stats.scenarios, 'the sentence is only true if every scenario carries one');
      return carrying;
    },
  },
  {
    where: '/checks — how many claims in total',
    page: CHECKS,
    phrase: (n) => `qualitative claims — ${n} of them`,
    computed: () => bundle.scenarios.reduce((sum, one) => sum + one.expectedInsight.length, 0),
  },
];

const SPELLED_OUT: readonly {
  readonly where: string;
  readonly word: string;
  readonly computed: () => number;
}[] = [
  { where: 'learn index — lessons', word: 'Seventeen lessons', computed: () => stats.lessons },
  { where: 'learn index — glossary', word: 'A hundred and two terms', computed: () => stats.glossaryTerms },
];

const WORDS: Readonly<Record<number, string>> = {
  17: 'Seventeen',
  36: 'Thirty-six',
  90: 'Ninety',
  102: 'A hundred and two',
};

describe('the counts the product prints about itself', () => {
  it('match the bundle it actually ships', () => {
    const problems: string[] = [];
    for (const stated of STATED_COUNTS) {
      const expected = stated.phrase(stated.computed());
      if (!stated.page.includes(expected)) {
        problems.push(
          `${stated.where}: the bundle supports "${expected}" and the page does not say it. ` +
            'Either the figure on the page is now false, or the sentence was reworded and this ' +
            'check went blind — both need a human.',
        );
      }
    }
    assert.deepEqual(
      problems,
      [],
      `product counts that no longer match the bundle:\n  - ${problems.join('\n  - ')}`,
    );
    assert.ok(STATED_COUNTS.length >= 6, 'the registry must cover the counts the page actually prints');
  });

  it('match it where the page spells them out in words', () => {
    for (const stated of SPELLED_OUT) {
      const value = stated.computed();
      const word = WORDS[value];
      assert.ok(word !== undefined, `no spelling for ${value} — add one rather than dropping the check`);
      assert.ok(
        stated.word.startsWith(word),
        `${stated.where}: the bundle has ${value} (${word}) and the page says "${stated.word}"`,
      );
      assert.ok(LEARN.includes(stated.word), `${stated.where}: "${stated.word}" is no longer on the page`);
    }
  });

  it('the lesson-summary fixture still says what the lessons say (REGRESSION)', () => {
    // `generateMetadata` serves these copied titles when the API is unreachable, so a retitled lesson
    // would keep its old tab title for as long as the API was down.
    const byId = new Map(bundle.lessons.map((lesson) => [lesson.id, lesson]));
    assert.equal(
      LEARN_LESSON_SUMMARIES.length,
      bundle.lessons.length,
      'the fixture and the bundle no longer describe the same number of lessons',
    );
    let compared = 0;
    for (const summary of LEARN_LESSON_SUMMARIES) {
      const real = byId.get(summary.id);
      assert.ok(real !== undefined, `${summary.id} is in the fixture and not in the content bundle`);
      assert.equal(summary.title, real.title, `${summary.id}: the fixture's title is stale`);
      assert.equal(summary.summary, real.summary, `${summary.id}: the fixture's summary is stale`);
      // The offline Learn index prints these minutes and their total.
      assert.equal(
        summary.estimatedMinutes,
        real.estimatedMinutes,
        `${summary.id}: the fixture's minutes are stale`,
      );
      compared += 3;
    }
    assert.ok(compared >= 45, `only ${compared} field(s) compared; a sweep of nothing is not a pass`);
  });

  /**
   * The other three fixtures (glossary, lesson bodies, quizzes) copied from `packages/content/data`.
   * `fixtures:check` covers only scenario analysis, and an id-only join would pass a corrected
   * definition that reached content and not the fixture, so definitions and question text are compared.
   */
  it('the glossary fixture still says what the content package says (REGRESSION)', () => {
    const byId = new Map(bundle.glossary.map((entry) => [entry.id, entry]));
    assert.equal(LEARN_GLOSSARY.length, bundle.glossary.length, 'the fixture lost or gained entries');
    let compared = 0;
    for (const entry of LEARN_GLOSSARY) {
      const real = byId.get(entry.id);
      assert.ok(real !== undefined, `${entry.id} is in the fixture and not in the content bundle`);
      assert.equal(entry.term, real.term, `${entry.id}: the fixture's term is stale`);
      assert.equal(entry.short, real.short, `${entry.id}: the fixture's short meaning is stale`);
      assert.equal(entry.definition, real.definition, `${entry.id}: the fixture's definition is stale`);
      compared += 3;
    }
    assert.ok(compared >= 150, `only ${compared} field(s) compared; a sweep of nothing is not a pass`);
  });

  it('the lesson fixture still says what the content package says (REGRESSION)', () => {
    // Eight chosen to exercise every `LessonBlock` variant, and the one with the longest title word,
    // so the count is pinned instead of matched.
    const byId = new Map(bundle.lessons.map((lesson) => [lesson.id, lesson]));
    assert.equal(LEARN_LESSONS.length, 9, 'the fixture no longer carries the nine lessons it documents');
    let compared = 0;
    for (const lesson of LEARN_LESSONS) {
      const real = byId.get(lesson.id);
      assert.ok(real !== undefined, `${lesson.id} is in the fixture and not in the content bundle`);
      assert.equal(lesson.title, real.title, `${lesson.id}: the fixture's title is stale`);
      assert.equal(lesson.summary, real.summary, `${lesson.id}: the fixture's summary is stale`);
      assert.equal(
        lesson.estimatedMinutes,
        real.estimatedMinutes,
        `${lesson.id}: the fixture's minutes are stale`,
      );
      assert.deepEqual(
        lesson.keyTakeaways,
        real.keyTakeaways,
        `${lesson.id}: the fixture's key takeaways are stale`,
      );
      // The fallback page links only the terms its fixture declares, so a stale list loses links.
      assert.deepEqual(
        lesson.glossaryTerms,
        real.glossaryTerms,
        `${lesson.id}: the fixture's glossary terms are stale`,
      );
      compared += 5;
      // `counting-outs` ends with an authored `scenarioLink` block, because no content lesson uses
      // that variant yet. Its other blocks are still joined.
      if (lesson.id === 'counting-outs') {
        assert.deepEqual(
          lesson.blocks.slice(0, real.blocks.length),
          real.blocks,
          `${lesson.id}: the fixture's blocks are stale ahead of its authored scenarioLink`,
        );
        assert.equal(
          lesson.blocks.at(-1)?.kind,
          'scenarioLink',
          'the documented counting-outs exception is gone; join its blocks like the others',
        );
      } else {
        assert.deepEqual(lesson.blocks, real.blocks, `${lesson.id}: the fixture's blocks are stale`);
      }
      compared += 1;
    }
    assert.ok(compared >= 47, `only ${compared} field(s) compared; a sweep of nothing is not a pass`);
  });

  it('bundles the lesson whose title holds the longest unbreakable word (REGRESSION)', () => {
    // `test:layout` starts no API, so it sees a lesson's finish button only when the body is bundled.
    // The button cannot be narrower than the title's longest word, which overflowed at 360/200%.
    const longestWord = (title: string): number =>
      Math.max(...title.split(/\s+|(?<=-)/u).map((word) => word.length));
    const ranked = [...bundle.lessons].sort((a, b) => longestWord(b.title) - longestWord(a.title));
    assert.ok(
      ranked.length >= 17,
      `only ${ranked.length} lesson(s) ranked; a sweep of nothing is not a pass`,
    );
    const widest = ranked[0];
    assert.ok(
      LEARN_LESSONS.some((lesson) => lesson.id === widest?.id),
      `${widest?.id} has the longest title word and is not bundled, so test:layout never measures its ` +
        'finish button. Bundle it and add its route to ROUTES in scripts/text-layout-audit.mjs',
    );
  });

  it('the quiz fixture still says what the content package says, answers included (REGRESSION)', () => {
    // A drifted `correctIndex` would mark a student wrong for a right answer on the offline path.
    // A subset of eight; the lessons add the tournament one for its long title word.
    const byId = new Map(bundle.quizzes.map((quiz) => [quiz.id, quiz]));
    assert.equal(LEARN_QUIZZES.length, 8, 'the fixture no longer carries the eight quizzes it documents');
    let compared = 0;
    for (const quiz of LEARN_QUIZZES) {
      const real = byId.get(quiz.id);
      assert.ok(real !== undefined, `${quiz.id} is in the fixture and not in the content bundle`);
      assert.deepEqual(quiz.questions, real.questions, `${quiz.id}: the fixture's questions are stale`);
      compared += 1;
    }
    assert.ok(compared >= 8, `only ${compared} quiz(zes) compared; a sweep of nothing is not a pass`);
  });

  it('does not let the quiz-question count drift the way the verification record did', () => {
    // Not printed on a page. Asserted because it is the figure that actually drifted.
    const counted = bundle.quizzes.reduce((sum, quiz) => sum + quiz.questions.length, 0);
    assert.equal(counted, stats.quizQuestions, 'contentStats must agree with the bundle it counted');
    assert.ok(counted > 0, 'a sweep of nothing is not a pass');
  });

  it('matches the content line the verification record quotes from the scenarios test', () => {
    // Nothing else reads that line, so it would drift silently whenever the content changes.
    const record = readFileSync(join(SRC, '..', '..', '..', 'docs', 'VERIFICATION.md'), 'utf8');
    const line =
      /(\d+) lessons · (\d+) quizzes \((\d+) questions\) · (\d+) scenarios · (\d+) glossary terms · (\d+) topics/u.exec(
        record,
      );
    assert.ok(line !== null, 'docs/VERIFICATION.md no longer quotes the content line; this check went blind');
    assert.deepEqual(line.slice(1).map(Number), [
      stats.lessons,
      stats.quizzes,
      stats.quizQuestions,
      stats.scenarios,
      stats.glossaryTerms,
      stats.topicsCovered,
    ]);
  });
});

describe('/record says how many counts and lists it shows', () => {
  const record = read('app', 'record', 'page.tsx');
  const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

  it('matches the figures and the lists the page renders (REGRESSION)', () => {
    // The metric row, plus the topic count in the note under the lists.
    assert.match(record, /pluralise\(record\.progress\.topicsTouched\.length, 'topic'\)/u);
    const counts = RECORD_FIGURES.length + 1;
    const lists = record.match(/<dt className="prl-label">/gu)?.length ?? 0;
    assert.ok(lists > 0, 'no lists found; a sweep of nothing is not a pass');
    const stated = `${WORDS[counts] ?? String(counts)} counts and ${WORDS[lists] ?? String(lists)} lists`;
    assert.match(
      record.replace(/\s+/gu, ' '),
      new RegExp(stated, 'iu'),
      `the standfirst should say "${stated}"`,
    );
  });
});
