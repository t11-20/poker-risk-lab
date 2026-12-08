/**
 * A sampled figure's interval is printed at the Coach's two decimals wherever it appears, in a figure
 * or in prose. Pages printed `± 0.9 points` beside `± 0.90 points`, and `1.0-point interval` beside
 * `± 1.00 point`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HandComparison, HandReviewResponse } from '@prl/contracts';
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
const { COMPARE_FIXTURE } = await import('../src/fixtures/legends.ts');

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
const HALF_WIDTH_AFTER = /^(?:-point interval| points? (?:wide|either side))/u;
const OTHER_BEFORE = /(?:[+−-]|\bby |\bturns on |\bno change, )$/u;
const OTHER_AFTER = /^ points? (?:short|under|over|above|below|surplus|deficit)\b/u;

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
    const notes = textOf(html, 'prl-uncertainty__interval').map((sentence) =>
      sentence.replace(/^\d+% confidence interval: (.*)\.$/u, '$1'),
    );
    assert.ok(figures.length > 0, 'no equity figure carried an interval');
    assert.deepEqual(figures, notes);
  });

  it("every half-width on the demo hand's page, prose included, is at two decimals", () => {
    assertTwoDecimals(halfWidths(plain(postHand(demoHandComparison()))), 'the demo hand');
  });

  it('an unrounded half-width reads the same in the figure and the note', () => {
    const html = postHand(withHalfWidth(demoHandComparison(), 0.870472729869626));
    const printed = [...textOf(html, 'prl-metric__interval'), ...textOf(html, 'prl-uncertainty__interval')];
    assert.ok(printed.length > 0, 'nothing printed an interval');
    for (const text of printed) assert.match(text, /± 0\.87 points\.?$/u);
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
        sentence.replace(/^\d+% confidence interval: (.*)\.$/u, '$1'),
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
