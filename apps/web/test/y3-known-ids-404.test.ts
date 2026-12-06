/**
 * These routes declare `generateStaticParams` and `dynamicParams = false`, and they render
 * `NotFoundBody` instead of calling `notFound()` (Next 16 returns empty HTML). The flags do not
 * refuse an unknown id at the router: each route fetches with `cache: 'no-store'` or sits under a
 * layout that reads request headers, the build marks it dynamic, and the page decides.
 *
 * The scenario decision is `classifyScenarioId` / `scenarioDocumentTitle`, the same functions the
 * Lab page calls. Lessons and profiles already render `NotFoundBody` for an id their own loaders
 * cannot name, and a bundled copy there is titled from that copy.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { scenarios } from '@prl/content';
import { LAB_SCENARIOS } from '../src/fixtures/scenarios.ts';
import { classifyScenarioId, scenarioDocumentTitle } from '../src/lib/lab-scenario-titles.ts';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
const read = (...parts: readonly string[]): string => readFileSync(join(APP, ...parts), 'utf8');

describe('known-id routes render a missing id in the page', () => {
  it('lessons still enumerate ids and declare dynamicParams false', () => {
    const page = read('learn', '[lessonId]', 'page.tsx');
    assert.match(page, /export function generateStaticParams/);
    assert.match(page, /dynamicParams = false/);
  });

  it('scenarios still enumerate ids and declare dynamicParams false', () => {
    const page = read('lab', '[scenarioId]', 'page.tsx');
    assert.match(page, /export function generateStaticParams/);
    assert.match(page, /dynamicParams = false/);
  });

  it('legend profiles still enumerate ids and declare dynamicParams false', () => {
    const page = read('legends', '[profileId]', 'page.tsx');
    assert.match(page, /export function generateStaticParams/);
    assert.match(page, /dynamicParams = false/);
  });

  it('hand review, lessons, scenarios and profiles render NotFoundBody instead of calling notFound()', () => {
    for (const parts of [
      ['review', '[handId]', 'page.tsx'],
      ['learn', '[lessonId]', 'page.tsx'],
      ['lab', '[scenarioId]', 'page.tsx'],
      ['legends', '[profileId]', 'page.tsx'],
    ] as const) {
      const page = read(...parts);
      assert.match(page, /NotFoundBody/, parts.join('/'));
      assert.doesNotMatch(page, /from 'next\/navigation'/, parts.join('/'));
    }
  });

  it('classifies every catalogue id (exhaustive over content and the six fixtures); other ids are examples', () => {
    const content = scenarios();
    const fixtures = LAB_SCENARIOS;
    assert.ok(
      content.length >= 36,
      `only ${content.length} content scenario(s); a sweep of nothing is not a pass`,
    );
    assert.equal(fixtures.length, 6, `expected the six fixture analyses, found ${fixtures.length}`);
    const contentIds = new Set(content.map((scenario) => scenario.id));
    for (const fixture of fixtures) {
      assert.equal(contentIds.has(fixture.id), false, `${fixture.id} is both a content id and a fixture id`);
      assert.equal(classifyScenarioId(fixture.id), 'fixture', fixture.id);
    }
    for (const scenario of content) {
      assert.equal(classifyScenarioId(scenario.id), 'content', scenario.id);
    }
    // Examples, not a proof over every string: empty, a suffix, and the same spellings in another case.
    for (const id of [
      '',
      'not-a-real-scenario',
      'eq-flush-draw-turn-small-bet-x',
      'Eq-flush-draw-turn-small-bet',
      'Flop-flush-draw-price',
    ]) {
      assert.equal(classifyScenarioId(id), 'unknown', JSON.stringify(id));
    }
    const page = read('lab', '[scenarioId]', 'page.tsx');
    assert.match(page, /classifyScenarioId\(scenarioId\) === 'unknown'\) return <NotFoundBody \/>/u);
  });

  it('titles a bundled copy after that copy, and leaves an unshown fixture as not found', () => {
    assert.equal(fixturesTitleCount(), 6);
    const page = read('lab', '[scenarioId]', 'page.tsx');
    assert.match(page, /if \(shown !== null\) return scenarioDocumentTitle\(scenarioId, shown\);/u);
    assert.match(page, /if \(data\.state !== 'sampled' && data\.state !== 'live'\) return null;/u);
    assert.match(page, /title: data\.response\.scenario\.title/u);
  });
});

/** Every fixture, titled from the copy when shown and "not found" when it is not. */
function fixturesTitleCount(): number {
  let shown = 0;
  for (const scenario of LAB_SCENARIOS) {
    const titled = scenarioDocumentTitle(scenario.id, {
      title: scenario.title,
      question: scenario.question,
    });
    assert.equal(titled.title, scenario.title, scenario.id);
    assert.equal(titled.description, scenario.question, scenario.id);
    assert.notEqual(titled.title, 'Scenario not found', scenario.id);
    assert.deepEqual(scenarioDocumentTitle(scenario.id, null), { title: 'Scenario not found' });
    shown += 1;
  }
  return shown;
}
