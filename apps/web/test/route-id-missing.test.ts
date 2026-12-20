/**
 * A lesson, profile, or hand id the API would refuse (400, or 414 past the router's param cap) is
 * the not-found screen. The loaders return that state without fetching. The patterns are the
 * contract's, and the length cap is the bound inside PATTERNS.ID, which is what the router enforces.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { PATTERNS } from '@prl/contracts';
import { isContentRouteId, isResourceRouteId } from '../src/lib/api.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    // Node cannot resolve Next's export map for `next/headers`. These loaders never call `cookies()`.
    if (specifier === 'next/headers') {
      const body = 'export async function cookies(){return{get(){return undefined}}}';
      return { url: `data:text/javascript,${encodeURIComponent(body)}`, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const url = new URL(`../src/${specifier.slice(2)}`, import.meta.url);
      return nextResolve(url.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { loadLesson } = await import('../src/lib/learn-data.ts');
const { loadLearnFromProfile } = await import('../src/lib/legends-data.ts');
const { decideReview } = await import('../src/lib/review-fetch.ts');
const { ApiRequestError } = await import('../src/lib/api.ts');

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

function statedMax(pattern: string): number {
  const bound = /\{0,(\d+)\}\$$/u.exec(pattern)?.[1];
  assert.ok(bound !== undefined, `${pattern} states no length bound`);
  return 1 + Number(bound);
}

const CONTENT = new RegExp(PATTERNS.CONTENT_ID);
const RESOURCE = new RegExp(PATTERNS.ID);
const CONTENT_MAX = statedMax(PATTERNS.CONTENT_ID);
const RESOURCE_MAX = statedMax(PATTERNS.ID);
const AT_RESOURCE_MAX = 'a'.repeat(RESOURCE_MAX);
const OVER_RESOURCE_MAX = 'a'.repeat(RESOURCE_MAX + 1);
const AT_CONTENT_MAX = 'a'.repeat(CONTENT_MAX);
const OVER_CONTENT_MAX = 'a'.repeat(CONTENT_MAX + 1);
const SIXTY_FIVE = 'a'.repeat(65);

function envelope(code: string): string {
  return JSON.stringify({ error: { code, message: 'refused', requestId: 'req_test' } });
}

/** How many fetches `run` made. A 400 body, so a loader that still asks throws instead of sampling. */
async function fetches(status: number, code: string, run: () => Promise<void>): Promise<number> {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve(
      new Response(envelope(code), { status, headers: { 'content-type': 'application/json' } }),
    );
  }) as typeof fetch;
  try {
    await run();
    return calls;
  } finally {
    globalThis.fetch = original;
  }
}

describe('the id predicates are the contract patterns, including the router cap', () => {
  it('rejects a 65-character id, which the content pattern still allows', () => {
    assert.equal(SIXTY_FIVE.length, 65);
    assert.equal(CONTENT.test(SIXTY_FIVE), true, 'the content pattern allows 65; the router does not');
    assert.equal(RESOURCE.test(SIXTY_FIVE), false);
    assert.equal(isContentRouteId(SIXTY_FIVE), false);
    assert.equal(isResourceRouteId(SIXTY_FIVE), false);
  });

  it('accepts the longest routed id and refuses one past each pattern', () => {
    assert.equal(CONTENT.test(AT_CONTENT_MAX), true);
    assert.equal(CONTENT.test(OVER_CONTENT_MAX), false);
    assert.equal(RESOURCE.test(AT_RESOURCE_MAX), true);
    assert.equal(RESOURCE.test(OVER_RESOURCE_MAX), false);
    assert.ok(AT_CONTENT_MAX.length > RESOURCE_MAX, 'the content pattern is wider than the router cap');
    assert.equal(isContentRouteId(AT_RESOURCE_MAX), true);
    assert.equal(isContentRouteId(AT_CONTENT_MAX), false);
    assert.equal(isContentRouteId(OVER_CONTENT_MAX), false);
    assert.equal(isResourceRouteId(AT_RESOURCE_MAX), true);
    assert.equal(isResourceRouteId(OVER_RESOURCE_MAX), false);
    // An underscore is a hand or profile id, and not a lesson id.
    assert.equal(isContentRouteId('pot_odds'), false);
    assert.equal(isResourceRouteId('pot_odds'), true);
  });
});

describe('a lesson id the content route would refuse is missing, with no fetch', () => {
  const refused = ['Pot-Odds', 'pot_odds', 'ABC', 'hand.1', SIXTY_FIVE, AT_CONTENT_MAX, OVER_CONTENT_MAX];

  it('returns null for each refused id and does not call fetch', async () => {
    assert.ok(refused.length >= 7, 'a sweep of nothing is not a pass');
    for (const id of refused) {
      const calls = await fetches(400, 'invalid_request', async () => {
        assert.equal(await loadLesson(id), null, id);
      });
      assert.equal(calls, 0, id);
    }
  });

  it('fetches a valid unknown id, including one at the router cap, and maps 404 to null', async () => {
    for (const id of ['no-such-lesson', AT_RESOURCE_MAX]) {
      assert.equal(CONTENT.test(id), true, id);
      const calls = await fetches(404, 'content_not_found', async () => {
        assert.equal(await loadLesson(id), null, id);
      });
      assert.equal(calls, 1, id);
    }
  });

  it('keeps a 404 on a real lesson as missing, and a 503 as the bundled copy', async () => {
    const missing = await fetches(404, 'content_not_found', async () => {
      assert.equal(await loadLesson('pot-odds'), null);
    });
    assert.equal(missing, 1);
    const unavailable = await fetches(503, 'service_unavailable', async () => {
      const loaded = await loadLesson('pot-odds');
      assert.ok(loaded !== null);
      assert.equal(loaded.source, 'fixture');
      assert.equal(loaded.data.lesson.id, 'pot-odds');
      assert.match(loaded.fallbackReason?.text ?? '', /not reachable/u);
    });
    assert.equal(unavailable, 1);
  });
});

describe('a profile id the profile route would refuse is missing, with no fetch', () => {
  const refused = ['Pot-Odds', 'Calling-Station', 'ABC', 'hand.1', SIXTY_FIVE, OVER_RESOURCE_MAX];

  it('returns null for each refused id and does not call fetch', async () => {
    assert.ok(refused.length >= 6, 'a sweep of nothing is not a pass');
    for (const id of refused) {
      const calls = await fetches(400, 'invalid_request', async () => {
        assert.equal(await loadLearnFromProfile(id), null, id);
      });
      assert.equal(calls, 0, id);
    }
  });

  it('fetches a valid unknown id and maps 404 to null', async () => {
    for (const id of ['pot_odds', 'no-such-profile', AT_RESOURCE_MAX]) {
      assert.equal(RESOURCE.test(id), true, id);
      const calls = await fetches(404, 'content_not_found', async () => {
        assert.equal(await loadLearnFromProfile(id), null, id);
      });
      assert.equal(calls, 1, id);
    }
  });

  it('keeps a 404 on a real profile as missing, and a 503 as the bundled copy', async () => {
    const missing = await fetches(404, 'content_not_found', async () => {
      assert.equal(await loadLearnFromProfile('calling-station'), null);
    });
    assert.equal(missing, 1);
    const unavailable = await fetches(503, 'service_unavailable', async () => {
      const loaded = await loadLearnFromProfile('calling-station');
      assert.ok(loaded !== null);
      assert.equal(loaded.source, 'fixture');
      assert.equal(loaded.data.profileId, 'calling-station');
      assert.match(loaded.fallbackReason?.text ?? '', /could not be reached/u);
    });
    assert.equal(unavailable, 1);
  });
});

describe('which screen a hand id gets', () => {
  const FIXTURE = { hand: 'bundled' };
  const fixtureFor = (id: string) => (id === 'hand-0042' ? FIXTURE : null);
  const failure = (status: number, code: ConstructorParameters<typeof ApiRequestError>[0]['code']) =>
    new ApiRequestError({ message: `${status} ${code}`, status, code });

  it('does not fetch an id the hand route would refuse', async () => {
    const refused = ['ABC', 'hand.1', 'Pot-Odds', SIXTY_FIVE, OVER_RESOURCE_MAX];
    assert.ok(refused.length >= 5, 'a sweep of nothing is not a pass');
    for (const id of refused) {
      let calls = 0;
      const state = await decideReview(
        id,
        () => {
          calls += 1;
          return Promise.resolve({ ok: true as const, data: { hand: id } });
        },
        fixtureFor,
      );
      assert.deepEqual(state, { state: 'missing' }, id);
      assert.equal(calls, 0, id);
    }
  });

  it('fetches a routable id once and maps each answer to its screen', async () => {
    const live = { hand: 'served' };
    const rows = [
      {
        id: AT_RESOURCE_MAX,
        result: { ok: true as const, data: live },
        want: { state: 'live', review: live },
      },
      {
        id: 'hand-0042',
        result: { ok: false as const, error: failure(404, 'hand_not_found') },
        want: { state: 'missing' },
      },
      {
        id: 'hand-0042',
        result: { ok: false as const, error: failure(401, 'session_expired') },
        want: { state: 'sampled', review: FIXTURE, cause: 'signedOut', detail: '401 session_expired' },
      },
      {
        id: 'hand-0043',
        result: { ok: false as const, error: failure(503, 'service_unavailable') },
        want: { state: 'unavailable', cause: 'unreachable', detail: '503 service_unavailable' },
      },
    ];
    for (const row of rows) {
      const asked: string[] = [];
      const state = await decideReview(
        row.id,
        (id) => {
          asked.push(id);
          return Promise.resolve(row.result);
        },
        fixtureFor,
      );
      assert.deepEqual(asked, [row.id], row.id);
      assert.deepEqual(state, row.want, `${row.id} ${JSON.stringify(row.result)}`);
    }
  });

  it('maps a 429 to the busy cause, sampled when bundled and unavailable when not, and never throws', async () => {
    const busy = failure(429, 'rate_limited');
    const rows = [
      {
        id: 'hand-0042',
        want: { state: 'sampled', review: FIXTURE, cause: 'busy', detail: '429 rate_limited' },
      },
      { id: 'hand-0043', want: { state: 'unavailable', cause: 'busy', detail: '429 rate_limited' } },
    ];
    for (const row of rows) {
      const state = await decideReview(
        row.id,
        () => Promise.resolve({ ok: false as const, error: busy }),
        fixtureFor,
      );
      assert.deepEqual(state, row.want, row.id);
    }
  });

  it('throws a defect unchanged, for the error boundary', async () => {
    const defect = failure(500, 'internal_error');
    await assert.rejects(
      decideReview('hand-0042', () => Promise.resolve({ ok: false as const, error: defect }), fixtureFor),
      (error) => error === defect,
    );
  });

  it('is what the review page loads through', () => {
    // The page imports CSS, so it cannot be loaded here; this pins the one call it makes.
    const page = read('../src/app/review/[handId]/page.tsx');
    assert.match(page, /return decideReview\(\s*handId,/u);
    assert.doesNotMatch(page, /isMissingResource|isSignedOut|isApiUnavailable/u);
    // The busy cause has its own sentence on both fallback screens, not the "did not answer" one.
    assert.equal(page.match(/cause === 'busy'/gu)?.length, 3);
    assert.match(page, /cause === 'busy'\s*\?\s*'Too many hand replays were opened[^']*so this one was/u);
    const copy = page.replace(/'\s*\+\s*'/gu, '');
    assert.match(copy, /cause === 'busy'\s*\?\s*'Too many hand replays[^']*bundled sample/u);
    assert.doesNotMatch(page, /cause === 'busy'\s*\?\s*'The hands service did not answer/u);
  });
});

describe('every error boundary re-fetches on Try again', () => {
  // `reset()` only clears the boundary, so a server-render failure comes straight back.
  it('calls retry() and never reset()', () => {
    const appDir = new URL('../src/app/', import.meta.url);
    const boundaries = readdirSync(appDir, { recursive: true, encoding: 'utf8' }).filter((path) =>
      /(^|\/)(global-)?error\.tsx$/u.test(path),
    );
    assert.ok(boundaries.length >= 3, `a sweep of nothing is not a pass: ${boundaries.join(', ')}`);
    for (const path of boundaries) {
      const code = readFileSync(new URL(path, appDir), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//gu, '')
        .replace(/^\s*\/\/.*$/gmu, '');
      assert.match(code, /\bretry\(\)|\{retry\}/u, path);
      assert.doesNotMatch(code, /\breset\s*\(|\{reset\}|\breset\s*[,}]/u, path);
    }
  });
});

describe('the hand error boundary does not name causes that never reach it', () => {
  it('no longer says an expired session or another account is the usual cause', () => {
    const page = read('../src/app/review/[handId]/error.tsx');
    assert.doesNotMatch(page, /most common causes/u);
    assert.doesNotMatch(page, /session that has expired/u);
    assert.doesNotMatch(page, /different account/u);
    assert.match(page, /The request reached the server and the server refused it/u);
    assert.match(page, /Try again/u);
  });
});
