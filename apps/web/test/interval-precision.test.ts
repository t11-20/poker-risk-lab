/**
 * A sampled figure's interval is printed at the Coach's two decimals wherever it appears, in a figure
 * or in prose. Pages printed `± 0.9 points` beside `± 0.90 points`, and `1.0-point interval` beside
 * `± 1.00 point`.
 */

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { API_PATHS, type HandComparison, type HandReviewResponse } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { importPage, json, markup, outage, sessionAnswer, withStubbedFetch } from './page-render.ts';

const { PostHandComparison } = await importPage<{
  PostHandComparison(props: { comparison: HandComparison; bigBlind?: number }): ReactElement;
}>('../src/components/PostHandComparison.tsx');
const { HandReplay } = await importPage<{
  HandReplay(props: { review: HandReviewResponse; replay: unknown }): ReactElement;
}>('../src/components/HandReplay.tsx');
const { demoHandComparison } = await import('../src/lib/legends-data.ts');
const { buildHandReplay } = await import('../src/lib/hand-replay.ts');
const { REVIEW_HAND_SHOWDOWN } = await import('../src/fixtures/review.ts');
const comparePage = await importPage<{
  default(props: { searchParams: Promise<Record<string, string>> }): Promise<ReactElement>;
}>('../src/app/legends/compare/page.tsx');
const { COMPARE_FIXTURE, LEGEND_PROFILES_FIXTURE, learnFromFixture, profileFixtureById } = await import(
  '../src/fixtures/legends.ts'
);
const profilePage = await importPage<{
  default(props: {
    params: Promise<{ profileId: string }>;
    searchParams: Promise<Record<string, string>>;
  }): Promise<ReactElement>;
}>('../src/app/legends/[profileId]/page.tsx');

/** `value` with every half-width replaced by `half`, as an unrounded API answer carries it. */
function withHalfWidth<T>(value: T, half: number): T {
  return JSON.parse(JSON.stringify(value), (key, field) =>
    key === 'confidenceHalfWidthPoints' || key === 'halfWidthPoints' ? half : field,
  ) as T;
}

const textOf = (html: string, className: string): string[] =>
  [...html.matchAll(new RegExp(`class="${className}[^"]*"[^>]*>([\\s\\S]*?)</`, 'gu'))].map((match) =>
    (match[1] ?? '').replace(/<[^>]*>/gu, '').trim(),
  );

const plain = (html: string): string =>
  html
    .replace(/<[^>]*>/gu, ' ')
    .replaceAll('&lt;', '<')
    .replace(/\s+/gu, ' ');

const HALF_WIDTH_BEFORE = /(?:±|<=|≤) ?$|\binterval (?:is|of) ±? ?$/u;
const HALF_WIDTH_AFTER = /^ points? either side/u;
/** A half-width read as a width: "a 1.00-point interval" or "1.10 points wide" is a band of 2.00 or 2.20. */
const WIDTH_AFTER = /^(?:-point interval| points? wide)/u;
const OTHER_BEFORE = /(?:[+−-]|\bby |\bturns on |\bno change, )$/u;
const OTHER_AFTER = /^ points? (?:short|more|under|over|above|below|surplus|deficit)\b/u;

/**
 * Every half-width in `text`, whatever its phrasing. Each "N point(s)" figure must read as a half-width
 * or as a known margin, so a new phrasing fails here instead of slipping past as neither.
 */
function halfWidths(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)(?=(?:-| (?:percentage )?)points?\b)/gu)) {
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    const after = text
      .slice(match.index + match[0].length)
      .replace(/^ percentage/u, '')
      .slice(0, 30);
    if (WIDTH_AFTER.test(after))
      assert.fail(`"${match[0]}${after}" states a half-width as the interval's width`);
    if (HALF_WIDTH_BEFORE.test(before) || HALF_WIDTH_AFTER.test(after)) found.push(match[1] ?? '');
    else if (!(OTHER_BEFORE.test(before) || OTHER_AFTER.test(after)))
      assert.fail(`"${before}${match[0]}${after}" is neither a half-width nor a known margin`);
  }
  return found;
}

function assertTwoDecimals(spreads: readonly string[], where: string): void {
  assert.ok(spreads.length > 0, `read no half-width in ${where}`);
  for (const spread of spreads) assert.match(spread, /^\d+\.\d{2}$/u, `${where} prints ${spread}`);
}

function postHand(comparison: HandComparison): string {
  return markup(createElement(PostHandComparison, { comparison, bigBlind: 2 }));
}

describe('the hand review prints each interval at one precision', () => {
  it('the figure beside the equity and the note under it agree, as the demo hand shows them', () => {
    const html = postHand(demoHandComparison());
    const figures = textOf(html, 'prl-metric__interval');
    const notes = textOf(html, 'prl-uncertainty__interval')
      .filter((sentence) => /^Margin of error: ±/u.test(sentence))
      .map((sentence) => sentence.replace(/^Margin of error: (.*) \(\d+% confidence\)\.$/u, '$1'));
    assert.ok(figures.length > 0, 'no equity figure carried an interval');
    assert.deepEqual(figures, notes);
  });

  it("every half-width on the demo hand's page, prose included, is at two decimals", () => {
    assertTwoDecimals(halfWidths(plain(postHand(demoHandComparison()))), 'the demo hand');
  });

  it('an unrounded half-width reads the same in the figure and the note', () => {
    const html = postHand(withHalfWidth(demoHandComparison(), 0.870472729869626));
    const printed = [
      ...textOf(html, 'prl-metric__interval'),
      ...textOf(html, 'prl-uncertainty__interval').filter((sentence) =>
        /^Margin of error: ±/u.test(sentence),
      ),
    ];
    assert.ok(printed.length > 0, 'nothing printed an interval');
    for (const text of printed) assert.match(text, /± 0\.87 points(?: \(95% confidence\)\.)?$/u);
  });
});

describe('the replay prints its equity interval as the Coach under it does', () => {
  function intervals(half: number): { tile: string[]; coach: string[] } {
    const review = withHalfWidth(REVIEW_HAND_SHOWDOWN, half);
    const html = markup(createElement(HandReplay, { review, replay: buildHandReplay(review) }));
    const tileAt = html.indexOf('class="prl-replay__metrics"');
    const coachAt = html.indexOf('class="prl-coach"', tileAt);
    assert.ok(tileAt >= 0 && coachAt > tileAt, 'the replay opened on a step with no analysis');
    const tile = textOf(html.slice(tileAt, coachAt), 'prl-metric__interval');
    const coach = [
      ...textOf(html.slice(coachAt), 'prl-metric__interval'),
      ...textOf(html.slice(coachAt), 'prl-uncertainty__interval').map((sentence) =>
        sentence.replace(/^Margin of error: (.*) \(\d+% confidence\)\.$/u, '$1'),
      ),
    ];
    assert.ok(tile.length > 0, 'the replay tile printed no interval');
    assert.ok(coach.length > 0, 'the Coach printed no interval');
    return { tile, coach };
  }

  for (const [half, expected] of [
    [1, '± 1.00 point'],
    [0.870472729869626, '± 0.87 points'],
  ] as const) {
    it(`a half-width of ${half} reads ${expected} in the tile and the Coach`, () => {
      const { tile, coach } = intervals(half);
      assert.deepEqual(new Set([...tile, ...coach]), new Set([expected]));
    });
  }
});

describe('the profile comparison prints its intervals at one precision', () => {
  function render(api: 'answers' | 'is down'): Promise<string> {
    return withStubbedFetch(
      (call) => {
        if (call.url.endsWith('/auth/session')) return sessionAnswer();
        if (api === 'answers' && call.url.endsWith('/legends/compare')) return json(200, COMPARE_FIXTURE);
        return outage();
      },
      async () => markup(await comparePage.default({ searchParams: Promise.resolve({}) })),
    );
  }

  it('renders a sampled Coach, which prints an interval', () => {
    assert.equal(
      COMPARE_FIXTURE.analysis.equity.method,
      'monte-carlo',
      'the fixture Coach prints no interval',
    );
  });

  for (const api of ['answers', 'is down'] as const) {
    it(`every half-width on the page is at two decimals when the API ${api}`, async () => {
      assertTwoDecimals(halfWidths(plain(await render(api))), `/legends/compare when the API ${api}`);
    });
  }

  it("reads the weights' sampling error in the formula and in the sentence under it", async () => {
    const formulas = [
      ...(await render('answers')).matchAll(/<figure class="prl-formula[\s\S]*?<\/figure>/gu),
    ];
    const weights = formulas.map(([figure]) => figure).filter((figure) => figure.includes('trials'));
    assert.equal(weights.length, 1, 'found no formula for the weights');
    for (const part of ['pre', 'figcaption']) {
      const text = new RegExp(`<${part}[^>]*>([\\s\\S]*?)</${part}>`, 'u').exec(weights[0] ?? '')?.[1];
      assertTwoDecimals(halfWidths(plain(text ?? '')), `the weights formula's ${part}`);
    }
  });
});

describe('a profile page prints its frequency interval as /legends/compare prints its weights', () => {
  it('states the interval in the note and the table at two decimals', async () => {
    const profile = LEGEND_PROFILES_FIXTURE.profiles[0];
    const card = profile === undefined ? null : profileFixtureById(profile.id);
    const learn = profile === undefined ? null : learnFromFixture(profile.id);
    assert.ok(profile !== undefined && card !== null && learn !== null, 'no bundled profile to render');
    // Every profile the API serves carries this half-width: 1.549 points, which one decimal rounds to 1.5.
    const simulated = {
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
    const stats = {
      profileId: profile.id,
      disclosure: learn.disclosure,
      declaredTraits: card.traits,
      simulated,
      simulationHands: 4_000,
      simulationSeed: 1,
      simulationDifficulty: 'educational',
      referenceProfileId: 'reference',
      referenceName: 'Reference',
      divergences: [],
    };
    const html = await withStubbedFetch(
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
    const spreads = halfWidths(plain(html));
    assertTwoDecimals(spreads, `/legends/${profile.id}`);
    assert.ok(spreads.length >= 2, `read ${spreads.length} interval(s), not the note and the table`);
  });
});

describe('the web fixtures, as the API would print them', () => {
  /** Every string in `value`, prose a page may never render among them. */
  function stringsIn(value: unknown, out: string[] = []): string[] {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) for (const item of value) stringsIn(item, out);
    else if (value !== null && typeof value === 'object')
      for (const item of Object.values(value)) stringsIn(item, out);
    return out;
  }

  it('state every half-width at two decimals', async () => {
    const directory = new URL('../src/fixtures/', import.meta.url);
    const files = readdirSync(directory).filter((name) => name.endsWith('.ts'));
    assert.ok(files.length > 0, 'read no fixture files');
    const spreads: string[] = [];
    for (const file of files) {
      const strings = stringsIn(Object.values(await import(new URL(file, directory).href)));
      for (const text of strings) spreads.push(...halfWidths(text));
    }
    assertTwoDecimals(spreads, 'the web fixtures');
  });
});
