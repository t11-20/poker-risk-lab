/**
 * The profile page's "declares, against what it actually does" table. On a phone its four columns were
 * 416px in a 358px scroller, and it showed no declared figure while the card above printed values on a
 * different scale under the same names.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { OBSERVABLE_AXES } from '../../../packages/poker-ai/src/stats.ts';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { importPage, json, markup, outage, withStubbedFetch } from './page-render.ts';

const { LEGEND_PROFILES_FIXTURE, learnFromFixture, profileFixtureById } = await import(
  '../src/fixtures/legends.ts'
);
const profilePage = await importPage<{
  default(props: {
    params: Promise<{ profileId: string }>;
    searchParams: Promise<Record<string, string>>;
  }): Promise<ReactElement>;
}>('../src/app/legends/[profileId]/page.tsx');

const legends = readFileSync(new URL('../src/styles/legends.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);

const SIMULATED = {
  handsObserved: 4_000,
  vpip: 0.276,
  pfr: 0.25,
  threeBetFrequency: 0.274,
  aggressionFrequency: 0.492,
  bluffFrequency: 0.36,
  wentToShowdown: 0.301,
  foldToBetFrequency: 0.559,
  averageBetSizeAsPotFraction: 0.66,
  confidenceHalfWidth: 0.01549487582010615,
};

function renderProfile(): Promise<string> {
  const profile = LEGEND_PROFILES_FIXTURE.profiles[0];
  const card = profile === undefined ? null : profileFixtureById(profile.id);
  const learn = profile === undefined ? null : learnFromFixture(profile.id);
  assert.ok(profile !== undefined && card !== null && learn !== null, 'no bundled profile to render');
  const stats = {
    profileId: profile.id,
    disclosure: learn.disclosure,
    declaredTraits: card.traits,
    simulated: SIMULATED,
    simulationHands: 4_000,
    simulationSeed: 1,
    simulationDifficulty: 'realistic',
    referenceProfileId: 'reference',
    referenceName: 'Reference',
    divergences: [],
  };
  return withStubbedFetch(
    (call) => {
      const path = new URL(call.url).pathname;
      if (path === API_PATHS.legendProfiles()) return json(200, LEGEND_PROFILES_FIXTURE);
      if (path === API_PATHS.legendProfile(profile.id)) return json(200, learn);
      if (path === API_PATHS.legendProfileStats(profile.id)) return json(200, stats);
      return outage();
    },
    async () =>
      markup(
        await profilePage.default({
          params: Promise.resolve({ profileId: profile.id }),
          searchParams: Promise.resolve({}),
        }),
      ),
  );
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

const plain = (html: string): string =>
  html
    .replace(/<!-- -->/gu, '')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ');

describe('the simulated table on a profile page', () => {
  it('says a row need not match its like-named trait, between the table and the check', async () => {
    const html = await renderProfile();
    const section = /against what it actually does<\/h2>([\s\S]*?)<\/section>\s*<section/u.exec(html)?.[1];
    assert.ok(section !== undefined, 'the simulated section was not found');
    const text = plain(section);
    const table = text.indexOf('What it counts');
    const said = text.indexOf(
      'The card above gives each trait as a setting from 0 to 1, so a row here need not match',
    );
    const check = text.indexOf('The card and the play agree');
    assert.ok(table !== -1 && check !== -1, 'the table or the check is missing');
    assert.ok(table < said && said < check, `the statement is not between table and check: ${said}`);
  });

  it('states the counts the check itself gives', async () => {
    const text = plain(await renderProfile());
    const word = (pattern: RegExp): number => {
      const found = pattern.exec(text)?.[1];
      assert.ok(found !== undefined, `the statement no longer matches ${pattern}`);
      return WORDS.indexOf(found);
    };
    // A stand-in run where every statistic is its own number, so an axis is read off by its source.
    const tableKeys = new Set(Object.keys(SIMULATED));
    tableKeys.delete('handsObserved');
    tableKeys.delete('confidenceHalfWidth');
    const fields = new Map<number, string>();
    const stats = new Proxy({} as Record<string, number>, {
      get: (_, key) => {
        const value = 0.01 * (fields.size + 1);
        fields.set(value, String(key));
        return value;
      },
    });
    const different = OBSERVABLE_AXES.filter((axis) => {
      fields.clear();
      const field = fields.get(axis.observedFrom(stats as never));
      return field === undefined || !tableKeys.has(field);
    });
    assert.equal(word(/compares (\w+) of those settings/u), OBSERVABLE_AXES.length);
    assert.equal(word(/(\w+) of them through a different quantity/u), different.length);

    const profile = LEGEND_PROFILES_FIXTURE.profiles[0];
    const card = profile === undefined ? null : profileFixtureById(profile.id);
    assert.ok(card !== null, 'no bundled card');
    const derived = OBSERVABLE_AXES.flatMap((axis) => {
      const read = new Set<string>();
      const traits = new Proxy({} as Record<string, number>, {
        get: (_, key) => {
          read.add(String(key));
          return 0.5;
        },
      });
      axis.declaredFrom(traits as never);
      return read.size > 1 || !read.has(axis.key) ? [{ axis, read: read.size }] : [];
    });
    assert.equal(
      derived.length,
      1,
      `declared from more than its own setting: ${derived.map((d) => d.axis.key)}`,
    );
    const [only] = derived;
    const label = card.axes.find((trait) => trait.key === only?.axis.key)?.label;
    assert.ok(label !== undefined, 'the derived axis has no card label');
    const said = new RegExp(`${label} is compared as [^.]*, worked out from (\\w+) settings`, 'u');
    assert.equal(word(said), only?.read);
  });

  it('writes "frequency" in normal case mid-sentence', async () => {
    const text = plain(await renderProfile());
    assert.match(text, /Every frequency below carries the same sampling interval/u);
    assert.doesNotMatch(text, /\bFREQUENCY\b/u);
  });

  it('stacks the table on a phone, keeping its head for assistive technology', async () => {
    assert.match(await renderProfile(), /<table class="prl-legend-table prl-legend-table--stack">/u);
    const phone = withMedia(legends, '(width < 37.5em)');
    const head = declarationsOf(phone, '.prl-legend-table--stack thead');
    assert.equal(head.get('clip-path'), 'inset(50%)');
    assert.equal(head.get('display'), undefined, 'a hidden head must stay in the accessibility tree');
    const row = declarationsOf(phone, '.prl-legend-table--stack tbody tr');
    assert.equal(row.get('display'), 'flex');
    assert.equal(row.get('flex-wrap'), 'wrap');
    assert.equal(
      declarationsOf(phone, '.prl-legend-table--stack tbody td:last-child').get('flex-basis'),
      '100%',
    );
    assert.equal(
      declarationsOf(withMedia(legends), '.prl-legend-table--stack tbody tr').size,
      0,
      'wide screens keep the table',
    );
  });
});

it('keeps a short disclaimer under its radar when a longer one sizes the row', () => {
  const rule = declarationsOf(legends, '.prl-legend-grid > .prl-legend-card > .prl-legend-disclaimers');
  assert.equal(rule.get('align-self'), 'start');
});
