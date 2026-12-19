import assert from 'node:assert/strict';
import { it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { importPage, json, markup, outage, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

const sampleHandId = REVIEW_HAND_SHOWDOWN.hand.id;
const sampleReplayHref = `/review/${sampleHandId}`;
const sampleLinkHref = (html: string): string | undefined =>
  /href="([^"]+)">See a sample replay</u.exec(html)?.[1];

it('renders board ranks and suits as text with the full spoken card names', async () => {
  const { default: HistoryPage } = await importPage<{
    default: (props: { searchParams: Promise<object> }) => Promise<ReactElement>;
  }>('../src/app/review/page.tsx');
  const hand = { ...REVIEW_HAND_SHOWDOWN.hand, board: ['Ac', '7h', '2d', 'unknown'] };
  const html = await withStubbedFetch(
    (call) =>
      new URL(call.url).pathname === API_PATHS.hands()
        ? json(200, { hands: [hand], nextCursor: null })
        : outage(),
    () =>
      withAnonymousRequest('/review', async () =>
        markup(await HistoryPage({ searchParams: Promise.resolve({}) })),
      ),
  );
  const names = ['ace of clubs', 'seven of hearts', 'two of diamonds'];
  assert.deepEqual(
    [...html.matchAll(/class="prl-card-text"><span class="prl-visually-hidden">([^<]+)</gu)].map(
      (match) => match[1],
    ),
    names,
  );
  assert.match(html, /data-suit="club">A♣/u);
  assert.match(html, /data-suit="heart">7♥/u);
  assert.match(html, /data-suit="diamond">2♦/u);
  assert.match(html, /class="prl-chip">unknown</u);
});

it('keeps the sample rows during an outage and says where the sample replay came from, in plain words', async () => {
  const { default: HistoryPage } = await importPage<{
    default: (props: { searchParams: Promise<object> }) => Promise<ReactElement>;
  }>('../src/app/review/page.tsx');
  const { default: ReplayPage } = await importPage<{
    default: (props: { params: Promise<{ handId: string }> }) => Promise<ReactElement>;
  }>('../src/app/review/[handId]/page.tsx');
  const pages = await withStubbedFetch(outage, async () => [
    await withAnonymousRequest('/review', async () =>
      markup(await HistoryPage({ searchParams: Promise.resolve({}) })),
    ),
    await withAnonymousRequest(sampleReplayHref, async () =>
      markup(await ReplayPage({ params: Promise.resolve({ handId: sampleHandId }) })),
    ),
  ]);
  const [historyText, replayText] = pages.map((html) => html.replace(/<[^>]+>/gu, '').replace(/\s+/gu, ' '));
  assert.match(historyText ?? '', /hand history service is unavailable, so these are sample hands/u);
  assert.doesNotMatch(historyText ?? '', /src\/fixtures/u);
  assert.equal(pages[0]?.match(/<tr>/gu)?.length, 7, 'six sample rows and a header');
  const eyebrow = /<p class="prl-eyebrow">([\s\S]*?)<\/p>/u.exec(pages[1] ?? '')?.[1] ?? '';
  assert.match(eyebrow, / · Sample hand$/u);
  assert.match(replayText ?? '', /Sample hand Your hands could not be loaded, so this is a sample, not one/u);
  assert.match(
    replayText ?? '',
    /Its analysis and its deal check were made the same way as for a real hand\./u,
  );
  assert.doesNotMatch(replayText ?? '', /src\/fixtures|buildHandReview|endpoint/u);
});

it('links to the bundled sample replay from the empty history during an outage', async () => {
  const { default: HistoryPage } = await importPage<{
    default: (props: { searchParams: Promise<object> }) => Promise<ReactElement>;
  }>('../src/app/review/page.tsx');
  const html = await withStubbedFetch(outage, () =>
    withAnonymousRequest('/review', async () =>
      markup(await HistoryPage({ searchParams: Promise.resolve({ state: 'empty' }) })),
    ),
  );
  assert.match(html, /<div class="prl-empty"><h2>No finished hands yet<\/h2><p>You have not finished/u);
  assert.doesNotMatch(html, /<table/u);
  assert.equal(sampleLinkHref(html), sampleReplayHref);
});

it('offers playable links and no sample rows when the live history API returns signed out', async () => {
  const { default: HistoryPage } = await importPage<{
    default: (props: { searchParams: Promise<object> }) => Promise<ReactElement>;
  }>('../src/app/review/page.tsx');
  const html = await withStubbedFetch(
    () => json(401, { error: { code: 'not_authenticated', message: 'Sign in first', requestId: 'test' } }),
    () =>
      withAnonymousRequest('/review', async () =>
        markup(await HistoryPage({ searchParams: Promise.resolve({}) })),
      ),
  );
  assert.match(html, /<div class="prl-empty"><h2>This browser has no hand history yet<\/h2><p>/u);
  assert.match(html, /This browser has no guest session yet, so it has no hand history to show/u);
  assert.doesNotMatch(html, /You have not finished a hand yet/u);
  assert.match(html, /href="\/play">Sit at a table</u);
  assert.equal(sampleLinkHref(html), sampleReplayHref);
  assert.doesNotMatch(html, /<table|prl-label--accent">Sample hand</u);
});

it('offers no sample replay to a signed-in reader with no hands, whose session would 404 it', async () => {
  const { default: HistoryPage } = await importPage<{
    default: (props: { searchParams: Promise<object> }) => Promise<ReactElement>;
  }>('../src/app/review/page.tsx');
  const html = await withStubbedFetch(
    () => json(200, { hands: [], nextCursor: null }),
    () =>
      withAnonymousRequest('/review', async () =>
        markup(await HistoryPage({ searchParams: Promise.resolve({}) })),
      ),
  );
  assert.match(html, /You have not finished a hand yet/u);
  assert.match(html, /href="\/play">Sit at a table</u);
  assert.ok(!html.includes(`href="${sampleReplayHref}"`));
  assert.doesNotMatch(html, /See a sample replay/u);
});
