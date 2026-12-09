import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { importPage, json, markup, outage, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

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

it('gates sample source path breaks on layout in both the history and replay', async () => {
  const { default: HistoryPage } = await importPage<{
    default: (props: { searchParams: Promise<object> }) => Promise<ReactElement>;
  }>('../src/app/review/page.tsx');
  const { default: ReplayPage } = await importPage<{
    default: (props: { params: Promise<{ handId: string }> }) => Promise<ReactElement>;
  }>('../src/app/review/[handId]/page.tsx');
  const route = '/review/hand-0042';
  const pages = await withStubbedFetch(outage, async () => [
    await withAnonymousRequest('/review', async () =>
      markup(await HistoryPage({ searchParams: Promise.resolve({}) })),
    ),
    await withAnonymousRequest(route, async () =>
      markup(await ReplayPage({ params: Promise.resolve({ handId: 'hand-0042' }) })),
    ),
  ]);
  for (const html of pages) {
    assert.ok(html.includes('<code class="prl-mono">src/fixtures/review.ts</code>'));
  }
  const [historyText, replayText] = pages.map((html) => html.replace(/<[^>]+>/gu, '').replace(/\s+/gu, ' '));
  assert.match(historyText ?? '', /this list comes from src\/fixtures\/review\.ts\. Two of these hands/u);
  assert.match(replayText ?? '', /It comes from src\/fixtures\/review\.ts, which was generated/u);
  for (const path of ['../src/app/review/page.tsx', '../src/app/review/[handId]/page.tsx']) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.match(source, /<BreakableText>src\/fixtures\/review\.ts<\/BreakableText>/u, path);
  }
});
