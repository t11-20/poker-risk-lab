/**
 * The Lab index's facet counts and option order. Every option is counted against the other two
 * filters, so the "any" option must be too (it once read 36 with 6 shown). Difficulty and street run
 * in learning and dealing order, not `localeCompare` on the label.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { content } from '@prl/content';
import type { ScenarioSummary } from '@prl/contracts';
import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { anyCountFor, FILTER_ANY, type LabSelection, optionsFor } from '../src/lib/lab-filters.ts';
import { difficultyLabel, streetLabel, topicLabel } from '../src/lib/lab-labels.ts';
import { importPage, json, markup, outage, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

/** The live list's shape, built from the same bundle the API serves. */
const SUMMARIES: readonly ScenarioSummary[] = content().scenarios.map((scenario) => ({
  id: scenario.id,
  title: scenario.title,
  topic: scenario.topic,
  difficulty: scenario.difficulty,
  question: scenario.question,
  street: scenario.street,
  attempted: false,
}));

const UNFILTERED: LabSelection = { topic: FILTER_ANY, difficulty: FILTER_ANY, street: FILTER_ANY };
const INTRO: LabSelection = { ...UNFILTERED, difficulty: 'intro' };

type Query = Record<string, string | string[]>;
type PageProps = { searchParams: Promise<Query> };
const lab = await importPage<{
  default(props: PageProps): Promise<ReactElement>;
  generateMetadata(props: PageProps): Promise<Metadata>;
}>('../src/app/lab/page.tsx');

function renderIndex(query: Query, summaries: readonly ScenarioSummary[] | null = SUMMARIES) {
  return withStubbedFetch(
    () => (summaries === null ? outage() : json(200, { scenarios: summaries })),
    () =>
      withAnonymousRequest('/lab', async () => {
        const props = { searchParams: Promise.resolve(query) };
        const metadata = await lab.generateMetadata(props);
        return { html: markup(await lab.default(props)), metadata };
      }),
  );
}

describe('the Lab results rendered from the URL', () => {
  it('treats unknown values as All in the results, controls and title', async () => {
    for (const query of [{ topic: 'zzz' }, { topic: 'zzz', difficulty: 'zzz', street: ['zzz', 'turn'] }]) {
      const { html, metadata } = await renderIndex(query as Query);
      assert.equal(metadata.title, 'Scenario Lab');
      assert.match(html, new RegExp(`Showing <[^>]+>all ${SUMMARIES.length}</span>`, 'u'));
      assert.equal(html.match(/class="prl-lab-card"/gu)?.length, SUMMARIES.length);
      assert.equal(
        html.match(new RegExp(`value="any" selected="">All \\(${SUMMARIES.length}\\)`, 'gu'))?.length,
        3,
      );
    }
  });

  it('keeps a valid first value when another facet is unknown', async () => {
    const introCount = SUMMARIES.filter((scenario) => scenario.difficulty === 'intro').length;
    const { html, metadata } = await renderIndex({ topic: 'zzz', difficulty: ['intro', 'core'] });
    assert.equal(metadata.title, `Scenario Lab — ${introCount} of ${SUMMARIES.length} scenarios`);
    assert.equal(html.match(/class="prl-lab-card"/gu)?.length, introCount);
    assert.match(html, /value="intro" selected="">Intro/u);
  });

  it('renders an attempt strip only for the reader’s attempted scenario', async () => {
    const { html } = await renderIndex(
      {},
      SUMMARIES.map((scenario, index) => ({
        ...scenario,
        attempted: index === 0,
      })),
    );
    assert.equal(html.match(/class="prl-lab-card__state"/gu)?.length, 1);
    assert.match(html, /class="prl-lab-card__state"[^>]*><span[^>]*>◍ <\/span>Attempted<\/p>/u);
    assert.doesNotMatch(html, /Not attempted/u);
    assert.match(html, /scenarios · 1 attempted\./u);
  });

  it('omits the attempted count when the bundled copy is shown', async () => {
    const { html } = await renderIndex({}, null);
    assert.match(html, /it does not know which of them you have attempted\./u);
    const summary = /class="prl-lab-filters__summary"[^>]*>(.*?)<\/p>/u.exec(html)?.[1];
    assert.ok(summary, 'the bundled copy must show a results summary');
    assert.match(summary, /scenarios/u);
    assert.doesNotMatch(summary, /· \d+ attempted/u);
  });

  it('counts attempted scenarios in the filtered results', async () => {
    const included = SUMMARIES.find((scenario) => scenario.difficulty === 'intro');
    const excluded = SUMMARIES.find((scenario) => scenario.difficulty === 'core');
    assert.ok(included && excluded, 'the filter needs an attempted scenario on each side');
    const { html } = await renderIndex(
      { difficulty: 'intro' },
      SUMMARIES.map((scenario) => ({
        ...scenario,
        attempted: scenario === included || scenario === excluded,
      })),
    );
    assert.equal(/scenarios · (\d+) attempted\./u.exec(html)?.[1], '1');
  });

  it('shows one clear action in the empty state and keeps the filter-bar action for non-empty results', async () => {
    const { html: empty } = await renderIndex({ topic: 'tournaments', difficulty: 'intro' });
    assert.match(empty, /Showing <[^>]+>0 of /u);
    assert.deepEqual(empty.match(/<a[^>]*>Clear filters<\/a>/gu), [
      '<a class="prl-btn prl-btn--secondary" href="/lab">Clear filters</a>',
    ]);

    const { html: populated } = await renderIndex({ difficulty: 'intro' });
    assert.deepEqual(populated.match(/<a[^>]*>Clear filters<\/a>/gu), [
      '<a class="prl-btn prl-btn--ghost" href="/lab">Clear filters</a>',
    ]);
  });
});

/** Each level's heading with the scenario ids listed under it, in page order. */
function levelGroups(html: string): (readonly [string, readonly string[]])[] {
  return [...html.matchAll(/<section class="prl-lab-group">([\s\S]*?)<\/section>/gu)].map(([, body = '']) => [
    /<h2[^>]*>([^<]*)<\/h2>/u.exec(body)?.[1] ?? '',
    [...body.matchAll(/href="\/lab\/([^"]+)"/gu)].map((match) => match[1] ?? ''),
  ]);
}

/** Whether the filters' own disclosure is open, or null when the selects are not inside one. */
function filtersOpen(html: string): boolean | null {
  const found = /<details([^>]*)>\s*<summary[^>]*>Filter scenarios<\/summary>([\s\S]*?)<\/details>/u.exec(
    html,
  );
  if (found === null || found[2]?.match(/<select/gu)?.length !== 3) return null;
  return /\bopen\b/u.test(found[1] ?? '');
}

describe('the Lab list starts with hands, not filters', () => {
  it('lists every scenario under its own level, in level order', async () => {
    const { html } = await renderIndex({});
    const ids = (level: string) =>
      SUMMARIES.filter((scenario) => scenario.difficulty === level).map((scenario) => scenario.id);
    assert.deepEqual(levelGroups(html), [
      ['Intro', ids('intro')],
      ['Core', ids('core')],
      ['Advanced', ids('advanced')],
    ]);
  });

  it('heads only the levels a filter leaves, and none when nothing matches', async () => {
    const { html: core } = await renderIndex({ difficulty: 'core' });
    assert.deepEqual(
      levelGroups(core).map(([label]) => label),
      ['Core'],
    );
    const { html: empty } = await renderIndex({ topic: 'tournaments', difficulty: 'intro' });
    assert.deepEqual(levelGroups(empty), []);
    assert.match(empty, /No scenarios match those filters\./u);
  });

  it('keeps a level it has no name for, last, rather than dropping its scenarios', async () => {
    const stray = { ...SUMMARIES[0], id: 'stray', difficulty: 'expert' } as ScenarioSummary;
    const { html } = await renderIndex({}, [stray, ...SUMMARIES]);
    assert.deepEqual(levelGroups(html).at(-1), ['Expert', ['stray']]);
  });

  it('marks one list for the guided tour, which outlines the first row of it', async () => {
    const { html } = await renderIndex({});
    assert.equal(html.match(/data-tour="pick-scenario"/gu)?.length, 1);
    assert.ok(
      html.indexOf('data-tour="pick-scenario"') < html.indexOf('>Core</h2>'),
      'it is not the first list',
    );
  });

  it('keeps the filters closed until one is on, and open when the result is empty', async () => {
    assert.equal(filtersOpen((await renderIndex({})).html), false);
    assert.equal(
      filtersOpen((await renderIndex({ topic: 'zzz' })).html),
      false,
      'an unknown value is no filter',
    );
    for (const query of [{ street: 'turn' }, { topic: 'tournaments', difficulty: 'intro' }]) {
      assert.equal(filtersOpen((await renderIndex(query)).html), true, JSON.stringify(query));
    }
  });

  it('shows the count outside the disclosure, inside the form, before the first card', async () => {
    const { html } = await renderIndex({});
    const count = html.indexOf('id="lab-results"');
    const disclosureEnd = html.indexOf('</details>');
    assert.ok(disclosureEnd > 0 && count > disclosureEnd, 'the count is not after the disclosure');
    assert.ok(count < html.indexOf('</form>') && count < html.indexOf('class="prl-lab-card"'));
  });

  it('gives each card one quiet line, its topic and its street', async () => {
    const { html } = await renderIndex({});
    const lines = [...html.matchAll(/<p class="prl-lab-card__chips">([^<]*)<\/p>/gu)].map(
      (match) => match[1],
    );
    const expected = levelGroups(html)
      .flatMap(([, ids]) => ids)
      .map((id) => SUMMARIES.find((scenario) => scenario.id === id))
      .map((scenario) => `${topicLabel(scenario?.topic ?? '')} · ${streetLabel(scenario?.street ?? '')}`);
    assert.deepEqual(lines, expected);
    assert.doesNotMatch(html, /class="prl-chip/u);
  });

  it('puts no tip on a filter', async () => {
    assert.doesNotMatch((await renderIndex({ street: 'turn' })).html, /class="prl-tip"/u);
  });
});

describe('the Lab facet options', () => {
  it('reads a non-empty bundle', () => {
    assert.ok(
      SUMMARIES.length >= 30,
      `only ${SUMMARIES.length} scenario(s); a sweep of nothing is not a pass`,
    );
  });

  it('counts the "any" option against the other filters, not the whole list (REGRESSION)', () => {
    const intro = SUMMARIES.filter((scenario) => scenario.difficulty === 'intro').length;
    assert.ok(intro > 0 && intro < SUMMARIES.length, 'the bundle needs some Intro scenarios and some not');
    assert.equal(anyCountFor(SUMMARIES, INTRO, 'topic'), intro);
    assert.equal(anyCountFor(SUMMARIES, INTRO, 'street'), intro);
    // Relaxing the facet's own filter makes it a prediction, so "Every level" with Intro counts everything.
    assert.equal(anyCountFor(SUMMARIES, INTRO, 'difficulty'), SUMMARIES.length);
    for (const facet of ['topic', 'difficulty', 'street'] as const) {
      const options = optionsFor(SUMMARIES, INTRO, facet, (id) => id);
      const sum = options.reduce((total, option) => total + option.count, 0);
      assert.equal(anyCountFor(SUMMARIES, INTRO, facet), sum, `${facet}: "any" disagrees with its options`);
    }
  });

  it('orders difficulty by progression and streets by the order they are dealt (REGRESSION)', () => {
    assert.deepEqual(
      optionsFor(SUMMARIES, UNFILTERED, 'difficulty', difficultyLabel).map((option) => option.label),
      ['Intro', 'Core', 'Advanced'],
    );
    assert.deepEqual(
      optionsFor(SUMMARIES, UNFILTERED, 'street', streetLabel).map((option) => option.label),
      ['Preflop', 'Flop', 'Turn', 'River'],
    );
  });

  it('keeps topics alphabetical and puts a value with no rank last rather than dropping it', () => {
    const topics = optionsFor(SUMMARIES, UNFILTERED, 'topic', topicLabel).map((option) => option.label);
    assert.deepEqual(
      topics,
      [...topics].sort((a, b) => a.localeCompare(b, 'en')),
    );
    const withStray = [
      ...SUMMARIES,
      { ...SUMMARIES[0], id: 'stray', difficulty: 'expert' } as ScenarioSummary,
    ];
    const labels = optionsFor(withStray, UNFILTERED, 'difficulty', difficultyLabel).map(
      (option) => option.value,
    );
    assert.deepEqual(labels, ['intro', 'core', 'advanced', 'expert']);
  });
});
