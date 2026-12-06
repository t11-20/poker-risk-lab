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
  type LoadedScenarioState,
  type ScenarioPageDecision,
} from '../src/lib/lab-scenario-titles.ts';

const STATES = ['live', 'sampled', 'missing', 'unavailable'] as const;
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

function loadedFor(state: StateName, shown: Named): LoadedScenarioState {
  if (state === 'live' || state === 'sampled') {
    return { state, title: shown.title, question: shown.question };
  }
  return { state };
}

/** Turns a table cell into the title and body. Catalogue names come from the caller, not from the page. */
function learnerDecision(
  cell: Cell,
  shown: Named,
  catalogue: { readonly title: string; readonly question: string } | null,
): ScenarioPageDecision {
  if (cell === 'shown') {
    return { body: 'scenario', title: shown.title, description: shown.question };
  }
  if (cell === 'absent') return { body: 'not-found', title: NOT_FOUND_TITLE };
  if (catalogue === null) throw new Error(`the learner table asked for a catalogue name on ${shown.id}`);
  if (cell === 'named-unavailable') {
    return { body: 'unavailable', title: catalogue.title, description: catalogue.question };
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
          assert.deepEqual(
            decideScenarioPage(scenario.id, loadedFor(state, shown)),
            learnerDecision(cell, shown, named),
            `${kind} ${state} ${JSON.stringify(scenario.id)}`,
          );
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
    const calls = page.match(/decideScenarioPage\(/gu) ?? [];
    assert.equal(
      calls.length,
      2,
      'generateMetadata and the page each call decideScenarioPage, and nothing else decides',
    );
    assert.match(page, /title: state\.response\.scenario\.title/u);
    assert.match(page, /question: state\.response\.scenario\.question/u);
    assert.doesNotMatch(page, /scenarioDocumentTitle/u);
    assert.doesNotMatch(page, /shownFixtureCopy/u);
    assert.doesNotMatch(page, /summary === null/u);
    assert.doesNotMatch(page, /Nothing here has established whether this scenario exists/u);
  });
});
