/**
 * A novice meets Intro spots first. The index lists Intro, then Core, then Advanced, each level in
 * authored order, and "Next scenario" walks the same list, so it stays in a level until it runs out.
 * The end of a scenario links the first lesson, in reading order, that shares its topic.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { content, lessonsInReadingOrder } from '@prl/content';
import type { ScenarioSummary } from '@prl/contracts';
import type { ReactElement } from 'react';
import { DIFFICULTY_ORDER, inLevelOrder } from '../src/lib/lab-labels.ts';
import { lessonForTopic, nextScenarioHref } from '../src/lib/lab-next.ts';
import { importPage, json, markup, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

const SUMMARIES: readonly ScenarioSummary[] = content().scenarios.map((scenario) => ({
  id: scenario.id,
  title: scenario.title,
  topic: scenario.topic,
  difficulty: scenario.difficulty,
  question: scenario.question,
  street: scenario.street,
  attempted: false,
}));

const rank = (difficulty: string): number => DIFFICULTY_ORDER.indexOf(difficulty);

/** The authored list sorted by level, stable, written out here rather than by the code under test. */
const EXPECTED = DIFFICULTY_ORDER.flatMap((level) => SUMMARIES.filter((one) => one.difficulty === level));

type LabIndex = { default(props: { searchParams: Promise<Record<string, string>> }): Promise<ReactElement> };
const labIndex = await importPage<LabIndex>('../src/app/lab/page.tsx');

describe('the Lab in level order', () => {
  it('reads a bundle with every level in it, not in level order as authored', () => {
    assert.ok(SUMMARIES.length >= 30, `only ${SUMMARIES.length}; a sweep of nothing is not a pass`);
    for (const level of DIFFICULTY_ORDER) {
      assert.ok(
        SUMMARIES.some((one) => one.difficulty === level),
        `no ${level} scenario`,
      );
    }
    assert.notDeepEqual(
      SUMMARIES.map((one) => one.id),
      EXPECTED.map((one) => one.id),
      'premise: the authored order is not already level order, so this test can fail',
    );
    assert.equal(EXPECTED.length, SUMMARIES.length, 'a scenario has a level outside DIFFICULTY_ORDER');
  });

  it('sorts by level and keeps the authored order inside each level', () => {
    assert.deepEqual(
      inLevelOrder(SUMMARIES).map((one) => one.id),
      EXPECTED.map((one) => one.id),
    );
    const odd = [{ difficulty: 'expert' }, { difficulty: 'core' }, { difficulty: 'intro' }];
    assert.deepEqual(
      inLevelOrder(odd).map((one) => one.difficulty),
      ['intro', 'core', 'expert'],
      'an unknown level goes last rather than first',
    );
  });

  it('lists Intro cards first on the index, numbered in the order shown, with their URLs unchanged', async () => {
    const html = await withStubbedFetch(
      () => json(200, { scenarios: SUMMARIES }),
      () =>
        withAnonymousRequest('/lab', async () =>
          markup(await labIndex.default({ searchParams: Promise.resolve({}) })),
        ),
    );
    const cards = [
      ...html.matchAll(/href="\/lab\/([^"]+)"><span class="prl-visually-hidden">Scenario (\d+): <\/span>/gu),
    ];
    assert.deepEqual(
      cards.map(([, id]) => id),
      EXPECTED.map((one) => one.id),
    );
    assert.deepEqual(
      cards.map(([, , position]) => Number(position)),
      EXPECTED.map((_, at) => at + 1),
    );
    assert.doesNotMatch(html, /Intro scenarios/u, 'the Intro shortcut is redundant once Intro comes first');
  });

  it('sends "Next scenario" through a level before the next one, and stops after the last', () => {
    const walked: string[] = [];
    let at: string | null = `/lab/${EXPECTED[0]?.id}`;
    while (at !== null && walked.length <= SUMMARIES.length) {
      const id = decodeURIComponent(at.slice('/lab/'.length));
      walked.push(id);
      at = nextScenarioHref(id, SUMMARIES);
    }
    assert.deepEqual(
      walked,
      EXPECTED.map((one) => one.id),
    );
    assert.deepEqual(
      SUMMARIES.map((one) => nextScenarioHref(one.id, null)),
      SUMMARIES.map((one) => nextScenarioHref(one.id, SUMMARIES)),
      'the bundled fallback walks the same order as the live list',
    );
    const live = [
      { id: 'c', difficulty: 'core' },
      { id: 'a', difficulty: 'intro' },
      { id: 'b', difficulty: 'advanced' },
      { id: 'd', difficulty: 'intro' },
    ];
    assert.equal(nextScenarioHref('a', live), '/lab/d');
    assert.equal(nextScenarioHref('d', live), '/lab/c', 'after the last Intro, the first Core');
    assert.equal(nextScenarioHref('c', live), '/lab/b');
    assert.equal(nextScenarioHref('b', live), null);
    for (const one of SUMMARIES) {
      const next = nextScenarioHref(one.id, SUMMARIES);
      if (next === null) continue;
      const after = SUMMARIES.find((candidate) => `/lab/${candidate.id}` === next);
      assert.ok(after !== undefined, next);
      assert.ok(rank(after.difficulty) >= rank(one.difficulty), `${one.id} steps down to ${after.id}`);
    }
  });
});

describe('the lesson behind a scenario', () => {
  it('is the first lesson in reading order with the same topic, or none', () => {
    const lessons = lessonsInReadingOrder();
    let linked = 0;
    let unlinked = 0;
    for (const scenario of content().scenarios) {
      const found = lessonForTopic(scenario.topic);
      const expected = lessons.find((lesson) => lesson.topic === scenario.topic);
      if (expected === undefined) {
        assert.equal(found, null, scenario.id);
        unlinked += 1;
        continue;
      }
      assert.deepEqual(found, { href: `/learn/${expected.id}`, title: expected.title }, scenario.id);
      linked += 1;
    }
    assert.ok(linked >= 30, `only ${linked} scenario(s) linked a lesson`);
    assert.ok(unlinked >= 1, 'premise: one shipped topic has no lesson, so the null path runs');
  });
});
