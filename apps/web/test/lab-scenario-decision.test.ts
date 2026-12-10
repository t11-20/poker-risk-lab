/**
 * The Lab page's choice of body and document title. The expected cell is the rule a learner would
 * state, written as a table: a loaded scenario is the page, under that scenario's own title; with
 * nothing loaded, a catalogue id keeps its name (unavailable when the service could not be asked,
 * not found when the service refused it); any other id is not found, and a fixture title is never
 * used for a copy the page is not showing.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import { LAB_SCENARIOS } from '../src/fixtures/scenarios.ts';
import {
  classifyScenarioId,
  decideScenarioPage,
  type FallbackCause,
  type LoadedScenarioState,
  type ScenarioPageDecision,
  scenarioPageFor,
} from '../src/lib/lab-scenario-titles.ts';

const STATES = ['live', 'sampled', 'missing', 'unavailable'] as const;
const CAUSES: readonly FallbackCause[] = ['busy', 'unreachable'];
type StateName = (typeof STATES)[number];
type IdClass = 'content' | 'fixture' | 'unknown';

/** What the learner is owed in one cell. Resolved below from the scenario's own fields, not from the function. */
type Cell = 'shown' | 'named-unavailable' | 'named-not-found' | 'absent';

const CELL: Record<IdClass, Record<StateName, Cell>> = {
  content: {
    live: 'shown',
    sampled: 'shown',
    missing: 'named-not-found',
    unavailable: 'named-unavailable',
  },
  fixture: {
    live: 'shown',
    sampled: 'shown',
    missing: 'absent',
    unavailable: 'absent',
  },
  // live and sampled here are the pure function when a load is handed in. scenarioPageFor never
  // hands an unknown id a load; that path is tested below, and the loader's answer cannot arrive.
  unknown: {
    live: 'shown',
    sampled: 'shown',
    missing: 'absent',
    unavailable: 'absent',
  },
};

const NOT_FOUND_TITLE = 'Scenario not found';

interface Named {
  readonly id: string;
  readonly title: string;
  readonly question: string;
}

function loadedFor(state: StateName, shown: Named, cause: FallbackCause): LoadedScenarioState {
  if (state === 'live' || state === 'sampled') {
    return { state, title: shown.title, question: shown.question };
  }
  if (state === 'unavailable') return { state, cause };
  return { state };
}

/** Turns a table cell into the title and body. Catalogue names come from the caller, not from the page. */
function learnerDecision(
  cell: Cell,
  shown: Named,
  catalogue: { readonly title: string; readonly question: string } | null,
  cause: FallbackCause = 'unreachable',
): ScenarioPageDecision {
  if (cell === 'shown') {
    return { body: 'scenario', title: shown.title, description: shown.question };
  }
  if (cell === 'absent') return { body: 'not-found', title: NOT_FOUND_TITLE };
  if (catalogue === null) throw new Error(`the learner table asked for a catalogue name on ${shown.id}`);
  if (cell === 'named-unavailable') {
    return { body: 'unavailable', title: catalogue.title, description: catalogue.question, cause };
  }
  return { body: 'not-found', title: catalogue.title, description: catalogue.question };
}

describe('decideScenarioPage', () => {
  it('proved (exhaustive over every content id and every fixture id × the four loads); unknown ids are examples', () => {
    const content = scenarios();
    const fixtures = LAB_SCENARIOS;
    assert.ok(
      content.length >= 36,
      `only ${content.length} content scenario(s); a sweep of nothing is not a pass`,
    );
    assert.equal(fixtures.length, 6, `expected the six fixture analyses, found ${fixtures.length}`);
    const contentById = new Map(content.map((scenario) => [scenario.id, scenario]));
    for (const fixture of fixtures) {
      assert.equal(contentById.has(fixture.id), false, `${fixture.id} is in the catalogue and the fixtures`);
    }

    const firstContent = content[0];
    const firstFixture = fixtures[0];
    if (firstContent === undefined || firstFixture === undefined) {
      throw new Error('the catalogues were empty after the floor check');
    }
    const unknownIds = [
      '',
      'not-a-real-scenario',
      `${firstContent.id}-not-in-the-catalogue`,
      firstContent.id.toUpperCase(),
      `${firstFixture.id}-x`,
    ];
    for (const id of unknownIds) {
      assert.equal(contentById.has(id), false, JSON.stringify(id));
      assert.equal(
        fixtures.some((fixture) => fixture.id === id),
        false,
        JSON.stringify(id),
      );
      assert.equal(classifyScenarioId(id), 'unknown', JSON.stringify(id));
    }

    const classes: Record<IdClass, readonly Named[]> = {
      content: content.map((scenario) => ({
        id: scenario.id,
        title: scenario.title,
        question: scenario.question,
      })),
      fixture: fixtures.map((scenario) => ({
        id: scenario.id,
        title: scenario.title,
        question: scenario.question,
      })),
      unknown: unknownIds.map((id) => ({ id, title: id, question: id })),
    };

    const seen = new Set<string>();
    let cells = 0;
    for (const kind of ['content', 'fixture', 'unknown'] as const) {
      for (const scenario of classes[kind]) {
        const catalogue = contentById.get(scenario.id);
        const named =
          catalogue === undefined ? null : { title: catalogue.title, question: catalogue.question };
        // Distinct from any catalogue title, so a lookup of the bundle cannot satisfy a shown cell.
        const shown: Named = {
          id: scenario.id,
          title: `loaded:${scenario.id}`,
          question: `asked:${scenario.id}`,
        };
        if (named !== null) assert.notEqual(shown.title, named.title, scenario.id);
        for (const state of STATES) {
          const cell = CELL[kind][state];
          seen.add(`${kind}:${state}`);
          for (const cause of CAUSES) {
            assert.deepEqual(
              decideScenarioPage(scenario.id, loadedFor(state, shown, cause)),
              learnerDecision(cell, shown, named, cause),
              `${kind} ${state} ${cause} ${JSON.stringify(scenario.id)}`,
            );
          }
          cells += 1;
        }
      }
    }

    const floor = (36 + fixtures.length + unknownIds.length) * STATES.length;
    assert.ok(cells >= floor, `only ${cells} cells reached the rule; a sweep of nothing is not a pass`);
    assert.equal(seen.size, 12, 'a class × load cell was never visited');
  });

  it('the page and its metadata both delegate, and the dead null-summary screen is gone', () => {
    const page = readFileSync(new URL('../src/app/lab/[scenarioId]/page.tsx', import.meta.url), 'utf8');
    const calls = page.match(/scenarioPageFor\(scenarioId, loadScenario\)/gu) ?? [];
    assert.equal(
      calls.length,
      2,
      'generateMetadata and the page each call scenarioPageFor with the same loader',
    );
    const metadataAt = page.indexOf('export async function generateMetadata');
    const pageAt = page.indexOf('export default async function ScenarioPage');
    assert.ok(metadataAt >= 0 && pageAt > metadataAt, 'the page lost generateMetadata or ScenarioPage');
    const metadataFn = page.slice(metadataAt, pageAt);
    assert.match(
      metadataFn,
      /return \(await scenarioPageFor\(scenarioId, loadScenario\)\)\.metadata;/u,
      'generateMetadata returns the one load; a constant state would title a fixture "Scenario not found"',
    );
    assert.doesNotMatch(page, /summary === null/u);
    assert.doesNotMatch(page, /Nothing here has established whether this scenario exists/u);
  });
});

describe('scenarioPageFor', () => {
  it('wires one content id, one fixture id and one unknown id across every load the loader can return', async () => {
    const content = scenarios();
    const fixtures = LAB_SCENARIOS;
    const firstContent = content[0];
    const firstFixture = fixtures[0];
    assert.ok(firstContent !== undefined, 'the catalogue was empty');
    assert.ok(firstFixture !== undefined, 'the fixtures were empty');
    assert.equal(classifyScenarioId(firstContent.id), 'content');
    assert.equal(classifyScenarioId(firstFixture.id), 'fixture');
    assert.notEqual(
      firstFixture.title,
      NOT_FOUND_TITLE,
      'a fixture title must be distinguishable from not found',
    );
    const unknownId = `${firstContent.id}-not-in-the-catalogue`;
    assert.equal(classifyScenarioId(unknownId), 'unknown');

    const contentById = new Map(content.map((scenario) => [scenario.id, scenario]));
    const classes: Record<'content' | 'fixture', Named> = {
      content: {
        id: firstContent.id,
        title: firstContent.title,
        question: firstContent.question,
      },
      fixture: {
        id: firstFixture.id,
        title: firstFixture.title,
        question: firstFixture.question,
      },
    };

    let cells = 0;
    for (const kind of ['content', 'fixture'] as const) {
      const scenario = classes[kind];
      const catalogue = contentById.get(scenario.id);
      const named = catalogue === undefined ? null : { title: catalogue.title, question: catalogue.question };
      const shown: Named = {
        id: scenario.id,
        title: `loaded:${scenario.id}`,
        question: `asked:${scenario.id}`,
      };
      if (named !== null) assert.notEqual(shown.title, named.title, scenario.id);
      for (const state of STATES) {
        const response = { scenario: { title: shown.title, question: shown.question } };
        const detail = `down:${scenario.id}`;
        let calls = 0;
        const result = await scenarioPageFor(scenario.id, (asked) => {
          calls += 1;
          assert.equal(asked, scenario.id, `${kind} ${state}`);
          if (state === 'live') return { state: 'live' as const, response };
          if (state === 'sampled')
            return { state: 'sampled' as const, response, detail, cause: 'busy' as const };
          if (state === 'missing') return { state: 'missing' as const };
          return { state: 'unavailable' as const, detail, cause: 'busy' as const };
        });
        const expected = learnerDecision(CELL[kind][state], shown, named, 'busy');
        const label = `${kind} ${state} ${JSON.stringify(scenario.id)}`;
        assert.equal(calls, 1, label);
        assertPage(result, expected, label);
        if (expected.body === 'scenario') {
          assert.equal(result.body, 'scenario', label);
          if (result.body !== 'scenario') throw new Error(label);
          assert.equal(result.presentation, state, label);
          assert.equal(result.response, response, label);
          assert.equal(
            result.cause,
            state === 'sampled' ? 'busy' : null,
            `${label}: the cause reaches the note`,
          );
        }
        if (expected.body === 'unavailable') {
          assert.equal(result.body, 'unavailable', label);
          if (result.body !== 'unavailable') throw new Error(label);
          assert.equal(result.detail, detail, label);
          assert.equal(result.cause, 'busy', `${label}: the cause reaches the screen`);
        }
        cells += 1;
      }
    }

    for (const state of STATES) {
      const response = { scenario: { title: 'served-anyway', question: 'should-not-render' } };
      let calls = 0;
      const result = await scenarioPageFor(unknownId, () => {
        calls += 1;
        if (state === 'live') return { state: 'live' as const, response };
        if (state === 'sampled') {
          return { state: 'sampled' as const, response, detail: 'offline', cause: 'unreachable' as const };
        }
        if (state === 'missing') return { state: 'missing' as const };
        return { state: 'unavailable' as const, detail: 'offline', cause: 'unreachable' as const };
      });
      const label = `unknown ${state}`;
      assert.equal(calls, 0, `${label}: an id this build cannot name is not fetched`);
      assertPage(
        result,
        learnerDecision('absent', { id: unknownId, title: unknownId, question: unknownId }, null),
        label,
      );
      cells += 1;
    }

    const floor = 2 * STATES.length + STATES.length;
    assert.equal(cells, floor, 'every class × load cell reached the rule');
  });
});

function assertPage(
  result: {
    readonly body: string;
    readonly metadata: { readonly title: string; readonly description?: string };
  },
  expected: ScenarioPageDecision,
  label: string,
): void {
  assert.equal(result.body, expected.body, label);
  // The document is the only copy. A second title on the result can drift from the one rendered.
  assert.equal(Object.hasOwn(result, 'title'), false, label);
  assert.equal(Object.hasOwn(result, 'description'), false, label);
  if (expected.description === undefined) {
    assert.deepEqual(result.metadata, { title: expected.title }, label);
    assert.equal(Object.hasOwn(result.metadata, 'description'), false, label);
    return;
  }
  assert.deepEqual(result.metadata, { title: expected.title, description: expected.description }, label);
}
