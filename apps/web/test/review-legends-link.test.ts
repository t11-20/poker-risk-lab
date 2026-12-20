/**
 * The Legends hand review tells a reader to open a hand from their history and arrive with its id in
 * the address. That holds only if a hand's own page links there with the id, and the hand-review page
 * reads the id back from that same link and asks for that hand's comparison.
 */

import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { API_PATHS } from '@prl/contracts';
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

/**
 * Both pages read the session cookie through `cookies()`, which throws outside a Next request. A
 * `forceStatic` work store makes it answer an empty jar, so each render runs as a reader with no cookie.
 */
// Next builds its stores from this global when its modules load, so it is set before any page is imported.
Object.assign(globalThis, { AsyncLocalStorage });
const { workAsyncStorage } = createRequire(import.meta.url)(
  'next/dist/server/app-render/work-async-storage.external.js',
) as { readonly workAsyncStorage: AsyncLocalStorage<object> };
const inRoute = <T>(route: string, run: () => Promise<T>): Promise<T> =>
  workAsyncStorage.run({ route, forceStatic: true }, () => withRequest(run));

const { REVIEW_HAND_FOLDED, REVIEW_HAND_SHOWDOWN } = await import('../src/fixtures/review.ts');

interface Page<P> {
  default(props: P): Promise<ReactElement>;
}
type ReviewProps = { readonly params: Promise<{ readonly handId: string }> };
type HandReviewProps = { readonly searchParams: Promise<Record<string, string>> };

const reviewPage = await importPage<Page<ReviewProps>>('../src/app/review/[handId]/page.tsx');
const handReviewPage = await importPage<Page<HandReviewProps>>('../src/app/legends/hand-review/page.tsx');

const path = (call: FetchCall): string => new URL(call.url).pathname;

function renderReview(handId: string, answer: (call: FetchCall) => Response | Error): Promise<string> {
  return withStubbedFetch(answer, () =>
    inRoute('/review/[handId]', async () =>
      markup(await reviewPage.default({ params: Promise.resolve({ handId }) })),
    ),
  );
}

/** Every anchor on the page, as `href` and the text a reader sees. */
function anchors(html: string): readonly { href: string; text: string }[] {
  return [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gu)].map((match) => ({
    href: (match[1] ?? '').replaceAll('&amp;', '&'),
    text: (match[2] ?? '').replace(/<[^>]*>/gu, '').trim(),
  }));
}

const toLegends = (html: string) => anchors(html).filter((a) => a.href.startsWith('/legends/hand-review'));

describe('a hand of your own links to its Legends review', () => {
  const hands = [REVIEW_HAND_SHOWDOWN, REVIEW_HAND_FOLDED];
  assert.ok(hands.length >= 2, 'a sweep of nothing is not a pass');

  for (const review of hands) {
    const { id, handNumber } = review.hand;

    it(`hand ${String(handNumber)} links there with its id, and the link names the hand`, async () => {
      const html = await renderReview(id, (call) =>
        path(call) === API_PATHS.hand(id) ? json(200, review) : outage(),
      );
      const links = toLegends(html);
      assert.equal(links.length, 1, `expected one link to the Legends review, found ${links.length}`);
      const [link] = links;
      assert.ok(link !== undefined);
      assert.equal(new URL(link.href, 'http://x').searchParams.get('hand'), id);
      assert.match(link.text, new RegExp(`\\bhand ${String(handNumber)}\\b`, 'iu'));

      // The page at the other end reads the id from this link and asks for that hand.
      const searchParams = Object.fromEntries(new URL(link.href, 'http://x').searchParams);
      const calls = await withStubbedFetch(outage, async (calls) => {
        await inRoute('/legends/hand-review', async () =>
          markup(await handReviewPage.default({ searchParams: Promise.resolve(searchParams) })),
        );
        return calls;
      });
      assert.ok(
        calls.some((call) => path(call) === API_PATHS.legendHandComparison(id)),
        `the hand-review page did not ask for ${id}: ${calls.map(path).join(', ')}`,
      );
    });
  }

  for (const [label, review] of [
    [
      'an interrupted hand',
      { ...REVIEW_HAND_SHOWDOWN, hand: { ...REVIEW_HAND_SHOWDOWN.hand, interrupted: true } },
    ],
    [
      'an unfinished hand',
      { ...REVIEW_HAND_SHOWDOWN, hand: { ...REVIEW_HAND_SHOWDOWN.hand, completedAt: null } },
    ],
    [
      'a hand no bot played',
      {
        ...REVIEW_HAND_SHOWDOWN,
        seats: REVIEW_HAND_SHOWDOWN.seats.map((seat) => ({ ...seat, isBot: false })),
      },
    ],
  ] as const) {
    it(`is not offered for ${label}, which the Legends review always refuses`, async () => {
      const { id } = review.hand;
      const html = await renderReview(id, (call) =>
        path(call) === API_PATHS.hand(id) ? json(200, review) : outage(),
      );
      assert.deepEqual(toLegends(html), []);
    });
  }

  it('is not offered for the bundled sample, which is not the reader’s hand', async () => {
    const html = await renderReview(REVIEW_HAND_SHOWDOWN.hand.id, outage);
    assert.match(html, /prl-label--accent">Sample hand</u, 'the outage did not fall back to the sample');
    assert.deepEqual(toLegends(html), []);
  });
});
