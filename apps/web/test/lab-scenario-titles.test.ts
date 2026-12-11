/**
 * Every scenario page the Lab can render is titled after its scenario, not looked up in the six
 * offline fixtures whose ids the API does not serve. The page imports CSS and cannot load here, so
 * the lookup lives in `src/lib/lab-scenario-titles.ts` and the page is held to `scenarioPageFor`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import { bundledScenarioTitle, scenarioPageFor } from '../src/lib/lab-scenario-titles.ts';

const PAGE = new URL('../src/app/lab/[scenarioId]/page.tsx', import.meta.url);

describe('a scenario page is titled after its scenario', () => {
  it('names every bundled scenario, which is every route the page renders (REGRESSION)', async () => {
    const all = scenarios();
    assert.ok(all.length >= 36, `only ${all.length} scenario(s); a sweep of nothing is not a pass`);
    const untitled: string[] = [];
    let named = 0;
    for (const scenario of all) {
      // The service could not be asked. The page keeps the catalogue's own name and question.
      const page = await scenarioPageFor(scenario.id, () => ({
        state: 'unavailable',
        detail: 'down',
        cause: 'unreachable',
      }));
      named += 1;
      const titled =
        page.body === 'unavailable' &&
        page.metadata.title === scenario.title &&
        page.metadata.description === scenario.question &&
        page.detail === 'down';
      if (!titled) untitled.push(`${scenario.id}: "${page.metadata.title}"`);
    }
    assert.ok(named >= 36, `only ${named} scenario(s) reached the rule; a sweep of nothing is not a pass`);
    assert.deepEqual(untitled, [], `${untitled.length} page(s) not titled after their scenario`);
  });

  it('says "not found" for an id the bundle does not carry, and does not ask the loader (REGRESSION)', async () => {
    let calls = 0;
    const page = await scenarioPageFor('no-such-scenario', () => {
      calls += 1;
      return {
        state: 'live',
        response: { scenario: { title: 'Should not be asked', question: 'nor described' } },
      };
    });
    assert.equal(calls, 0, 'an id this build cannot name is not fetched');
    assert.equal(page.body, 'not-found');
    assert.deepEqual(page.metadata, { title: 'Scenario not found' });
    assert.equal(Object.hasOwn(page.metadata, 'description'), false);
    assert.equal(bundledScenarioTitle('no-such-scenario'), null);
  });

  it('heads a missing scenario as the tab does, not as a missing page', () => {
    const page = readFileSync(PAGE, 'utf8');
    assert.equal(page.match(/<NotFoundBody title="Scenario not found" [^>]*\/>/gu)?.length, 2);
    assert.doesNotMatch(page, /<NotFoundBody \/>/u);
  });

  it('is what the page decides with, not the six-fixture list', () => {
    const page = readFileSync(PAGE, 'utf8');
    assert.doesNotMatch(page, /decideScenarioPage\(/u, 'the page decides only through scenarioPageFor');
    assert.doesNotMatch(page, /scenarioPageMetadata\(/u);
    assert.doesNotMatch(
      page,
      /LAB_SCENARIO_SUMMARIES\.find\(/u,
      'the six-fixture list is being used to name scenarios again',
    );
  });
});
