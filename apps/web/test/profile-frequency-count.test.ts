/**
 * A profile page explains why "your play" is empty by naming one of the frequencies its simulated table
 * shows. The number it says is held to the table as a reader sees it: the rows that carry a sampling
 * interval, counted in the rendered page.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { API_PATHS, type ProfileObservedStats, type ProfileStatsResponse } from '@prl/contracts';
import type { ReactElement } from 'react';
import {
  type FetchCall,
  importPage,
  json,
  markup,
  outage,
  withRequest,
  withStubbedFetch,
} from './page-render.ts';

const { LEGEND_PROFILES_FIXTURE, learnFromFixture, profileFixtureById } = await import(
  '../src/fixtures/legends.ts'
);

type ProfileProps = {
  readonly params: Promise<{ readonly profileId: string }>;
  readonly searchParams: Promise<Record<string, string>>;
};
const profilePage = await importPage<{ default(props: ProfileProps): Promise<ReactElement> }>(
  '../src/app/legends/[profileId]/page.tsx',
);

const FIRST = LEGEND_PROFILES_FIXTURE.profiles[0];
assert.ok(FIRST !== undefined, 'no bundled profile to render');
const PROFILE = FIRST;
const CARD = profileFixtureById(PROFILE.id);
const LEARN = learnFromFixture(PROFILE.id);
assert.ok(CARD !== null && LEARN !== null, `${PROFILE.id} has no bundled card or learn copy`);
assert.equal(
  LEARN.observed,
  null,
  'the bundled learn copy now has observed play; this sentence is not shown',
);

const SIMULATED: ProfileObservedStats = {
  handsObserved: 20_000,
  vpip: 0.25,
  pfr: 0.18,
  threeBetFrequency: 0.07,
  aggressionFrequency: 0.4,
  bluffFrequency: 0.1,
  wentToShowdown: 0.27,
  foldToBetFrequency: 0.45,
  averageBetSizeAsPotFraction: 0.66,
  confidenceHalfWidth: 0.006,
};
const STATS: ProfileStatsResponse = {
  profileId: PROFILE.id,
  disclosure: LEARN.disclosure,
  declaredTraits: CARD.traits,
  simulated: SIMULATED,
  simulationHands: 20_000,
  simulationSeed: 1,
  simulationDifficulty: 'educational',
  referenceProfileId: 'reference',
  referenceName: 'Reference',
  divergences: [],
};

const path = (call: FetchCall): string => new URL(call.url).pathname;

function answer(call: FetchCall, stats: Response | Error): Response | Error {
  const p = path(call);
  if (p === API_PATHS.legendProfiles()) return json(200, LEGEND_PROFILES_FIXTURE);
  if (p === API_PATHS.legendProfile(PROFILE.id)) return json(200, LEARN);
  if (p === API_PATHS.legendProfileStats(PROFILE.id)) return stats;
  return outage();
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

function renderProfile(stats: Response | Error) {
  return withStubbedFetch(
    (call) => answer(call, stats),
    () =>
      withRequest(async () =>
        markup(
          await profilePage.default({
            params: Promise.resolve({ profileId: PROFILE.id }),
            searchParams: Promise.resolve({}),
          }),
        ),
      ),
  );
}

const readSeenCopy = (html: string) => {
  const empty = /<div class="prl-empty prl-legend-seen"><p>([^<]+)<\/p>(<details[\s\S]*?<\/details>)/u.exec(
    html,
  );
  assert.ok(empty, 'the empty-state copy and its disclosure must render');
  const [box, visible = ''] = empty;
  assert.match(visible, /Nothing to compare yet\..*hands are not recorded per style/u);
  assert.ok(visible.length <= 200, `visible text is ${visible.length} characters`);
  return box;
};

describe('the profile page counts the frequencies its own table shows', () => {
  it('says as many as the table has rows with an interval', async () => {
    const html = await renderProfile(json(200, STATS));
    assert.equal(readSeenCopy(html).split('the table above').length - 1, 2);
    const tables = [...html.matchAll(/<table class="prl-legend-table[^"]*">([\s\S]*?)<\/table>/gu)].map(
      (match) => match[1] ?? '',
    );
    const simulated = tables.find((table) => table.includes('Hands entered voluntarily'));
    assert.ok(simulated !== undefined, 'the simulated table did not render');
    const body = simulated.slice(simulated.indexOf('<tbody>'));
    const rows = [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/gu)].map((match) => match[1] ?? '');
    assert.ok(rows.length >= 2, `only ${rows.length} row(s) read; a sweep of nothing is not a pass`);
    const frequencies = rows.filter((row) => row.includes('± ')).length;
    assert.ok(frequencies > 0 && frequencies < rows.length, `${frequencies} of ${rows.length} rows`);

    const stated = /\b[Oo]ne of the (\w+) frequencies/u.exec(html);
    assert.ok(stated !== null, 'the page no longer names how many frequencies there are');
    assert.equal(stated[1], WORDS[frequencies], `the table has ${frequencies} frequencies`);
  });

  it('does not refer to a measurements table in either empty-state paragraph during a stats outage', async () => {
    const html = await renderProfile(outage());
    assert.match(html, /The measurement service could not be reached/u);
    assert.doesNotMatch(html, /<table class="prl-legend-table[ "]/u);
    const box = readSeenCopy(html);
    assert.ok(!box.includes('the table above'), 'empty-state copy refers to the missing measurements table');
    assert.match(box, /measurement against a fixed reference opponent/u);
  });
});
