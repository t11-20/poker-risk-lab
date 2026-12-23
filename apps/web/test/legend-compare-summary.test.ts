/**
 * `/legends/compare` stacks its columns whenever they do not fit one row, and the action shares it
 * exists to compare then sat 1,240 to 1,740px apart. A summary above the columns puts one row per
 * style on a single fixed action order, and it is shown exactly when the columns wrap.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { API_PATHS, type CompareProfilesResponse } from '@prl/contracts';
import type { ReactElement } from 'react';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { COMPARE_FIXTURE, LEGEND_PROFILES_FIXTURE, UNIVERSAL_DISCLAIMER } from '../src/fixtures/legends.ts';
import { compareSummaryRows, sampledLead, styleHabit } from '../src/lib/compare-summary.ts';
import { importPage, json, markup, outage, sessionAnswer, withStubbedFetch } from './page-render.ts';

const entry = (
  profileId: string,
  modalAction: string,
  actionDistribution: readonly { action: string; probability: number }[],
) => ({ profileId, modalAction, actionDistribution, disclosure: { archetypeName: `Name of ${profileId}` } });

describe('compareSummaryRows', () => {
  it('gives one row per style, in the order the columns are drawn', () => {
    const rows = compareSummaryRows([
      entry('b', 'call', [{ action: 'call', probability: 1 }]),
      entry('a', 'fold', [{ action: 'fold', probability: 1 }]),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.profileId, row.name]),
      [
        ['b', 'Name of b'],
        ['a', 'Name of a'],
      ],
    );
  });

  it('orders every row fold, check, call, bet, raise, whatever order the style listed them in', () => {
    const rows = compareSummaryRows([
      entry('x', 'raise to 520', [
        { action: 'raise to 520', probability: 0.45 },
        { action: 'call', probability: 0.3 },
        { action: 'fold', probability: 0.25 },
      ]),
      entry('y', 'fold', [
        { action: 'fold', probability: 0.45 },
        { action: 'call', probability: 0.325 },
        { action: 'raise to 600', probability: 0.225 },
      ]),
      entry('z', 'check', [
        { action: 'bet 90', probability: 0.5 },
        { action: 'shove', probability: 0.1 },
        { action: 'check', probability: 0.4 },
      ]),
    ]);
    assert.deepEqual(
      rows.map((row) => row.shares.map((share) => share.action)),
      [
        ['fold', 'call', 'raise to 520'],
        ['fold', 'call', 'raise to 600'],
        ['check', 'bet 90', 'shove'],
      ],
    );
  });

  it('keeps every share as given, never renormalised or dropped', () => {
    const [row] = compareSummaryRows([
      entry('x', 'call', [
        { action: 'call', probability: 0.5 },
        { action: 'fold', probability: 0.2 },
      ]),
    ]);
    assert.deepEqual(row?.shares, [
      { action: 'fold', probability: 0.2 },
      { action: 'call', probability: 0.5 },
    ]);
  });

  it('names the most likely action the columns name, and finds one when that is not in the list', () => {
    const rows = compareSummaryRows([
      entry('x', 'call', [
        { action: 'call', probability: 0.4 },
        { action: 'fold', probability: 0.6 },
      ]),
      entry('y', 'raise to 1200', [
        { action: 'raise to 1,200', probability: 0.7 },
        { action: 'fold', probability: 0.3 },
      ]),
    ]);
    assert.equal(rows[0]?.mostLikely, 'call');
    assert.equal(rows[1]?.mostLikely, 'raise to 1,200');
  });
});

describe('sampledLead', () => {
  const shares = (...pairs: readonly (readonly [string, number])[]) =>
    pairs.map(([action, probability]) => ({ action, probability }));

  it('calls a gap equal to the half-width a clear lead, and qualifies only a strictly closer one', () => {
    const top = shares(['call', 0.5], ['fold', 0.25]);
    assert.equal((0.5 - 0.25) * 100, 25, 'the boundary must be exact in binary or it proves nothing');
    assert.deepEqual(sampledLead(top, 'call', 25), { kind: 'clear' });
    assert.deepEqual(sampledLead(top, 'call', 25.000_001), { kind: 'close' });
    assert.deepEqual(sampledLead(top, 'call', 24.999_999), { kind: 'clear' });
  });

  it('ranks only finite shares', () => {
    const close = shares(['fold', Number.NaN], ['call', 0.4], ['raise', 0.375]);
    assert.deepEqual(sampledLead(close, 'call', 15.5), { kind: 'close' });
    const infinite = shares(['fold', Number.POSITIVE_INFINITY], ['call', 0.4], ['raise', 0.375]);
    assert.deepEqual(sampledLead(infinite, 'call', 15.5), { kind: 'close' });
  });

  it('names every action tied with the lead, and none when one share stands alone', () => {
    const three = shares(['fold', 0.3], ['call', 0.3], ['raise', 0.3], ['check', 0.1]);
    assert.deepEqual(sampledLead(three, 'call', 15.5), { kind: 'tied', others: ['fold', 'raise'] });
    assert.deepEqual(sampledLead(shares(['call', 1]), 'call', 15.5), { kind: 'clear' });
  });
});

describe('styleHabit', () => {
  const profiles = LEGEND_PROFILES_FIXTURE.profiles;
  const settings = {
    'bet and raise': 'aggressionFrequency',
    'fold to a bet': 'foldToPressure',
    'hands than': 'vpip',
    'of the hands it plays': 'pfrShareOfVpip',
  } as const;

  it('says a style is above or below most styles only when it is, for every profile and action', () => {
    const said = { above: 0, below: 0, middle: 0 };
    for (const profile of profiles) {
      const others = profiles.filter((other) => other !== profile).map((other) => other.traits);
      for (const street of ['preflop', 'flop']) {
        for (const action of ['fold', 'check', 'call', 'raise to 520']) {
          const habit = styleHabit(profile.traits, others, action, street);
          if (habit === null) {
            said.middle += 1;
            continue;
          }
          const key = Object.entries(settings).find(([words]) => habit.words.includes(words))?.[1];
          assert.ok(key !== undefined, `no setting behind "${habit.words}"`);
          const own = profile.traits[key];
          const above = /\bmore\b/u.test(habit.words);
          assert.notEqual(above, /\b(?:less|fewer)\b/u.test(habit.words), habit.words);
          const passed = others.filter((other) => (above ? other[key] < own : other[key] > own)).length;
          const label = `${profile.id} ${street} ${action}: ${habit.words}`;
          assert.ok(passed > others.length / 2, label);
          said[above ? 'above' : 'below'] += 1;
        }
      }
    }
    assert.ok(said.above >= 20 && said.below >= 20, JSON.stringify(said));
  });

  it('says nothing for a gap too small to notice', () => {
    const [profile] = profiles;
    assert.ok(profile !== undefined);
    const at = (aggressionFrequency: number) => ({ ...profile.traits, aggressionFrequency });
    const said = (own: number, other: number) => styleHabit(at(own), [at(other)], 'raise', 'flop')?.fits;
    assert.deepEqual([said(0.64, 0.62), said(0.62, 0.64)], [undefined, undefined]);
    assert.deepEqual([said(0.6, 0.55), said(0.55, 0.6)], [true, false]);
  });

  it('says nothing for a style in the middle, or an action it has no setting for', () => {
    const [profile] = profiles;
    assert.ok(profile !== undefined);
    assert.equal(styleHabit(profile.traits, [profile.traits, profile.traits], 'fold', 'flop'), null);
    assert.equal(
      styleHabit(
        profile.traits,
        profiles.map((other) => other.traits),
        'shove',
        'flop',
      ),
      null,
    );
  });
});

const { default: comparePage } = await importPage<{
  default(props: { searchParams: Promise<Record<string, string>> }): Promise<ReactElement>;
}>('../src/app/legends/compare/page.tsx');

const entries = COMPARE_FIXTURE.entries.toReversed().map((entry, index) =>
  index === 0
    ? {
        ...entry,
        disclosure: {
          ...entry.disclosure,
          disclaimers: [...entry.disclosure.disclaimers, 'A disclaimer specific to this style.'],
        },
      }
    : entry,
);
const plainText = (html: string) => html.replace(/<[^>]+>/gu, '').trim();

function renderCompare(
  comparisonEntries: CompareProfilesResponse['entries'] = entries,
  trials = COMPARE_FIXTURE.trials,
) {
  return withStubbedFetch(
    (call) => {
      const path = new URL(call.url).pathname;
      if (path === API_PATHS.legendProfiles()) return json(200, LEGEND_PROFILES_FIXTURE);
      if (path === API_PATHS.session()) return sessionAnswer();
      if (path === API_PATHS.legendCompare()) {
        return json(200, { ...COMPARE_FIXTURE, entries: comparisonEntries, trials });
      }
      return outage();
    },
    async () => markup(await comparePage({ searchParams: Promise.resolve({}) })),
  );
}

function readSummary(html: string) {
  const container = html.indexOf(`class="prl-legend-compare" data-count="${entries.length}"`);
  const start = html.indexOf('class="prl-legend-summary"');
  const end = html.indexOf('class="prl-legend-columns"');
  assert.ok(
    container > 0 && container < start && start < end,
    'compare container, then summary, then columns',
  );
  return html.slice(start, end);
}

describe('the rendered compare summary', () => {
  it('prints every style in column order, with its leading action and ordered shares', async () => {
    const summary = readSummary(await renderCompare());
    const rows = summary.split('<li class="prl-legend-summary__row prl-legend-dist">').slice(1);
    assert.equal(rows.length, entries.length, 'one summary row per style');
    const expected = [
      ['fold 10.0%', 'call 87.5%', 'raise to 520 2.5%'],
      ['fold 70.0%', 'call 22.5%', 'raise to 520 7.5%'],
      ['fold 45.0%', 'call 32.5%', 'raise to 520 22.5%'],
      ['fold 25.0%', 'call 30.0%', 'raise to 520 45.0%'],
    ];
    const leadLabels = [
      'Most likely',
      'Most likely',
      'Most often in these 40 trials',
      'Most often in these 40 trials',
    ];
    for (const [index, { disclosure, modalAction }] of entries.entries()) {
      const row = rows[index] ?? '';
      const name = /class="prl-legend-summary__name">([\s\S]*?)<span class="prl-legend-summary__modal">/u;
      assert.equal(plainText(name.exec(row)?.[1] ?? ''), disclosure.archetypeName, 'style name in row order');
      assert.equal(
        /class="prl-legend-summary__modal">([^<]*)<\/span>/u.exec(row)?.[1],
        `${leadLabels[index]}: ${modalAction}`,
      );
      const shares = [...row.matchAll(/<li class="prl-legend-summary__share">([\s\S]*?)<\/li>/gu)];
      assert.deepEqual(
        shares.map((match) => plainText(match[1] ?? '')),
        expected[index],
      );
    }
  });

  it('qualifies a 40.0% versus 37.5% lead and keeps a clear lead in both views', async () => {
    const comparisonEntries = entries.map((style, index) =>
      index === 1
        ? {
            ...style,
            modalAction: 'call',
            actionDistribution: [
              { action: 'raise to 520', probability: 0.375, medianSizeToPotFraction: 1.33 },
              { action: 'fold', probability: 0.225, medianSizeToPotFraction: null },
              { action: 'call', probability: 0.4, medianSizeToPotFraction: null },
            ],
          }
        : style,
    );
    const html = await renderCompare(comparisonEntries);
    const summary = readSummary(html);
    const rows = summary.split('<li class="prl-legend-summary__row prl-legend-dist">').slice(1);
    const columns = html.split('<article class="prl-legend-column">').slice(1);

    assert.match(rows[1] ?? '', /Most often in these 40 trials: call/u);
    assert.match(
      columns[1] ?? '',
      /call<span class="prl-legend-dist__most-likely"> — most often in these 40 trials<\/span>/u,
    );
    assert.match(rows[0] ?? '', /Most likely: call/u);
    const clearTag = /call<span class="prl-legend-dist__most-likely"> — most likely<\/span>/u;
    assert.match(columns[0] ?? '', clearTag);
  });

  it('uses the displayed interval when a sample has fewer trials', async () => {
    const comparisonEntries = entries.map((style) => ({
      ...style,
      modalAction: 'call',
      actionDistribution: [
        { action: 'call', probability: 0.6, medianSizeToPotFraction: null },
        { action: 'fold', probability: 0.4, medianSizeToPotFraction: null },
      ],
    }));
    const smallSample = await renderCompare(comparisonEntries, 20);
    const fullSample = await renderCompare(comparisonEntries);
    assert.match(readSummary(smallSample), /Most often in these 20 trials: call/u);
    assert.match(smallSample, / — most often in these 20 trials<\/span>/u);
    assert.match(readSummary(fullSample), /Most likely: call/u);
    assert.match(fullSample, / — most likely<\/span>/u);
  });

  it('names both actions of an exact tie the API returned, in the tag and the summary', async () => {
    // compareProfilesOnSpot, mixed-game-generalist: Kh Qh on As 9c 4d, flop, pot 210, to call 84,
    // realistic, 40 trials.
    const comparisonEntries = entries.map((style, index) =>
      index === 1
        ? {
            ...style,
            modalAction: 'fold',
            actionDistribution: [
              { action: 'fold', probability: 0.4, medianSizeToPotFraction: null },
              { action: 'raise', probability: 0.4, medianSizeToPotFraction: 0.8 },
              { action: 'call', probability: 0.2, medianSizeToPotFraction: null },
            ],
          }
        : style,
    );
    const html = await renderCompare(comparisonEntries);
    const rows = readSummary(html).split('<li class="prl-legend-summary__row prl-legend-dist">').slice(1);
    const columns = html.split('<article class="prl-legend-column">').slice(1);
    assert.match(
      rows[1] ?? '',
      /class="prl-legend-summary__modal">Tied in these 40 trials: fold and raise</u,
    );
    assert.match(
      columns[1] ?? '',
      /fold<span class="prl-legend-dist__most-likely"> — tied with raise in these 40 trials<\/span>/u,
    );
    assert.doesNotMatch(columns[1] ?? '', /most often|most likely/u);
  });

  it('names every action of a three-way tie in the tag and the summary', async () => {
    const comparisonEntries = entries.map((style, index) =>
      index === 1
        ? {
            ...style,
            modalAction: 'call',
            actionDistribution: [
              { action: 'call', probability: 0.3, medianSizeToPotFraction: null },
              { action: 'fold', probability: 0.3, medianSizeToPotFraction: null },
              { action: 'raise', probability: 0.3, medianSizeToPotFraction: 0.8 },
              { action: 'check', probability: 0.1, medianSizeToPotFraction: null },
            ],
          }
        : style,
    );
    const html = await renderCompare(comparisonEntries);
    const rows = readSummary(html).split('<li class="prl-legend-summary__row prl-legend-dist">').slice(1);
    const columns = html.split('<article class="prl-legend-column">').slice(1);
    assert.match(
      rows[1] ?? '',
      /class="prl-legend-summary__modal">Tied in these 40 trials: call, fold and raise</u,
    );
    assert.match(
      columns[1] ?? '',
      /call<span class="prl-legend-dist__most-likely"> — tied with fold and raise in these 40 trials<\/span>/u,
    );
  });

  it('says in one open sentence how each style is set, in its row and in its column', async () => {
    const html = await renderCompare();
    const rows = readSummary(html).split('<li class="prl-legend-summary__row prl-legend-dist">').slice(1);
    const columns = html.split('<article class="prl-legend-column">').slice(1);
    const sentence = /class="prl-legend-habit">([^<]*)</u;
    const expected = [
      'It is set to bet and raise less often than most styles.',
      'It is set to fold to a bet more easily than most styles.',
      'It is set to fold to a bet more easily than most styles.',
      'It is set to bet and raise more often than most styles.',
    ];
    assert.deepEqual(
      rows.map((row) => sentence.exec(row)?.[1]),
      expected,
    );
    assert.deepEqual(
      columns.map((column) => sentence.exec(column.replace(/<details[\s\S]*?<\/details>/gu, ''))?.[1]),
      expected,
    );
  });

  it('says "yet" for an action the style is set against, and nothing for a tie', async () => {
    const shares = (fold: number, raise: number) => [
      { action: 'fold', probability: fold, medianSizeToPotFraction: null },
      { action: 'raise to 520', probability: raise, medianSizeToPotFraction: 1.2 },
    ];
    const against = await renderCompare(
      entries.map((style) => ({
        ...style,
        modalAction: 'raise to 520',
        actionDistribution: shares(0.1, 0.9),
      })),
    );
    assert.match(against, /Yet it is set to bet and raise less often than most styles\./u);
    const tied = await renderCompare(
      entries.map((style) => ({ ...style, modalAction: 'fold', actionDistribution: shares(0.5, 0.5) })),
    );
    assert.match(tied, /Tied in these 40 trials/u);
    assert.doesNotMatch(tied, /prl-legend-habit/u);
  });

  it('closes the workings behind a summary that names its style, and keeps every figure in it', async () => {
    const html = await renderCompare();
    const columns = html.split('<article class="prl-legend-column">').slice(1);
    assert.equal(columns.length, entries.length);
    for (const [index, style] of entries.entries()) {
      const details = [...(columns[index] ?? '').matchAll(/<details([^>]*)>([\s\S]*?)<\/details>/gu)];
      const [, attributes = '', body = ''] =
        details.find((match) => match[2]?.includes('Why, and what would change it')) ?? [];
      assert.doesNotMatch(attributes, /\bopen\b/u);
      const summary = plainText(/<summary[^>]*>([\s\S]*?)<\/summary>/u.exec(body)?.[1] ?? '');
      assert.equal(summary, `Why, and what would change it: ${style.disclosure.archetypeName}`);
      const text = plainText(body).replaceAll('&#x27;', "'");
      assert.ok(text.includes(style.reasoning.modelPreference), 'the reasoning is not in the detail');
      assert.ok(style.reasoning.drivingTraits.length > 0 && style.reasoning.whatChangedIt.length > 0);
      for (const trait of style.reasoning.drivingTraits) {
        assert.ok(text.includes(`${trait.label}${trait.value.toFixed(2)} of 1`), trait.label);
      }
      for (const note of style.reasoning.whatChangedIt) assert.ok(text.includes(note), note);
      const sizes = style.actionDistribution.filter((share) => share.medianSizeToPotFraction !== null);
      assert.ok(sizes.length > 0, 'no size to look for');
      assert.match(text, /Raise to 520: median size \d+% of the pot\./u);
    }
  });

  it('puts no disclaimer behind a disclosure, and each column’s framing above its own', async () => {
    const html = await renderCompare();
    const closed = [...html.matchAll(/<details[\s\S]*?<\/details>/gu)].map(([markup]) => markup);
    assert.ok(closed.length > entries.length, 'found no disclosures to look in');
    for (const markup of closed) assert.doesNotMatch(markup, /prl-legend-disclaimers|simulation/u);
    for (const column of html.split('<article class="prl-legend-column">').slice(1)) {
      const framing = column.indexOf('prl-legend-column__framing');
      assert.ok(framing > 0 && framing < column.indexOf('<details'), 'opening the detail moves the framing');
    }
  });

  it('hides a column’s bar exactly while the summary above shows the same shares', () => {
    const css = readFileSync(new URL('../src/styles/legends.css', import.meta.url), 'utf8').replace(
      /\/\*[\s\S]*?\*\//gu,
      '',
    );
    const wrapped = /@container prl-compare \(width < 1em\) \{([\s\S]*?)\n\}/u.exec(css)?.[1] ?? '';
    assert.match(
      wrapped,
      /\.prl-legend-disclaimers--full,\s*\.prl-legend-column__result\s*\) \{\s*display: none;/u,
      'the bar no longer goes with the framing the summary replaces',
    );
    // One row fewer than the children, because the hidden one would leave its gap behind.
    const column = '.prl-legend-compare:not([data-count="1"]) .prl-legend-column';
    assert.equal(declarationsOf(wrapped, column).get('grid-row'), 'span 3');
  });

  it('prints the shared disclaimer and keeps each column’s own framing in both variants', async () => {
    const html = await renderCompare();
    const summary = readSummary(html);
    assert.match(summary, /id="what-these-profiles-are"/u);
    assert.equal(
      summary.split(UNIVERSAL_DISCLAIMER).length - 1,
      1,
      'summary prints the universal disclaimer',
    );
    const columns = [...html.matchAll(/<article class="prl-legend-column">([\s\S]*?)<\/article>/gu)];
    assert.equal(columns.length, entries.length);
    for (const [index, { disclosure }] of entries.entries()) {
      const article = columns[index]?.[1] ?? '';
      const full = /prl-legend-disclaimers--full">([\s\S]*?)<\/div>/u.exec(article)?.[1] ?? '';
      const pointer = /prl-legend-disclaimers--pointer">([\s\S]*?)<\/div>/u.exec(article)?.[1] ?? '';
      assert.match(pointer, /href="#what-these-profiles-are"/u, `pointer for ${disclosure.archetypeName}`);
      assert.ok(!pointer.includes(UNIVERSAL_DISCLAIMER), 'pointer replaces the universal text');
      for (const disclaimer of disclosure.disclaimers) {
        assert.ok(full.includes(disclaimer), `full disclaimer for ${disclosure.archetypeName}`);
        if (disclaimer !== UNIVERSAL_DISCLAIMER) {
          assert.ok(
            pointer.includes(disclaimer),
            `profile-specific disclaimer for ${disclosure.archetypeName}`,
          );
        }
      }
    }
  });
});
