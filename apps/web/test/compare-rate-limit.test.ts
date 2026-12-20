/**
 * A 429 from the API while `/legends/compare` renders is the service being busy. It must render the
 * bundled sample, not the error boundary, and it must not say the service is unreachable.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { ApiRequestError, isApiUnavailable, isRateLimited } from '../src/lib/api.ts';

// Node's test runner does not read tsconfig paths. `@/` is `src/`, the same mapping next uses.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const url = new URL(`../src/${specifier.slice(2)}`, import.meta.url);
      return nextResolve(url.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { COMPARE_FIXTURE } = await import('../src/fixtures/legends.ts');
const { COMPARE_SITUATION, loadHandComparison, loadProfileComparison } = await import(
  '../src/lib/legends-data.ts'
);

const INPUT = {
  profileIds: ['patient-technician', 'disciplined-specialist'],
  difficulty: 'educational',
  situation: COMPARE_SITUATION,
} as const;

interface Call {
  readonly url: string;
  readonly method: string;
}

type SessionAnswer = 'issued' | 'rate_limited' | 'transport';

function envelope(code: string, message: string): string {
  return JSON.stringify({ error: { code, message, requestId: 'req_test' } });
}

const BUSY_MESSAGE = 'You are doing that too quickly. Give it a moment.';

async function withFetch(
  session: SessionAnswer,
  compare: { readonly status: number; readonly body: string } | null,
  run: (calls: readonly Call[]) => Promise<void>,
): Promise<void> {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  // Not async: nothing here awaits, and biome rejects an async function with no await.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    if (url.endsWith('/auth/session')) {
      if (session === 'transport') return Promise.reject(new TypeError('connect ECONNREFUSED'));
      if (session === 'rate_limited') {
        return Promise.resolve(
          new Response(envelope('rate_limited', BUSY_MESSAGE), {
            status: 429,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      const headers = new Headers({ 'content-type': 'application/json' });
      headers.append('set-cookie', 'prl_csrf=secret-1; Path=/; HttpOnly; SameSite=Lax');
      return Promise.resolve(
        new Response(
          JSON.stringify({ user: null, csrfToken: 'token-abc', protocolVersion: 1, oidcEnabled: false }),
          { status: 200, headers },
        ),
      );
    }
    if (compare === null) return Promise.reject(new TypeError('the comparison must not be requested'));
    return Promise.resolve(
      new Response(compare.body, {
        status: compare.status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof fetch;
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

function withCompare(
  compare: { readonly status: number; readonly body: string },
  run: (calls: readonly Call[]) => Promise<void>,
): Promise<void> {
  return withFetch('issued', compare, run);
}

describe('a rate-limited comparison renders the bundled sample', () => {
  it('maps a 429 rate_limited to the sample and says the service is busy', async () => {
    const limited = new ApiRequestError({
      message: 'too many',
      status: 429,
      code: 'rate_limited',
      requestId: 'req_test',
    });
    // The outage predicate stays false: this answer is not "the service is down".
    assert.equal(isRateLimited(limited), true);
    assert.equal(isApiUnavailable(limited), false);

    await withCompare(
      {
        status: 429,
        body: envelope('rate_limited', BUSY_MESSAGE),
      },
      async (calls) => {
        const loaded = await loadProfileComparison(INPUT);
        const posts = calls.filter((call) => call.method === 'POST');
        assert.equal(posts.length, 1, 'the comparison is requested once');
        assert.equal(loaded.source, 'fixture');
        assert.deepEqual(loaded.data, COMPARE_FIXTURE);
        const text = loaded.fallbackReason?.text ?? '';
        assert.match(text, /comparison service is busy/u);
        assert.match(text, /Reload in about a minute/u);
        assert.doesNotMatch(text, /could not be reached/u);
        assert.equal(loaded.fallbackReason?.cause, BUSY_MESSAGE);
      },
    );
  });

  it('maps a 429 on the CSRF handshake to the same busy sample, and does not POST', async () => {
    await withFetch('rate_limited', null, async (calls) => {
      const loaded = await loadProfileComparison(INPUT);
      const handshakes = calls.filter((call) => call.url.endsWith('/auth/session'));
      assert.equal(handshakes.length, 1, 'the handshake is the request that was limited');
      assert.equal(
        calls.filter((call) => call.method === 'POST').length,
        0,
        'a limited handshake does not ask for the comparison',
      );
      assert.equal(loaded.source, 'fixture');
      assert.deepEqual(loaded.data, COMPARE_FIXTURE);
      const text = loaded.fallbackReason?.text ?? '';
      assert.match(text, /comparison service is busy/u);
      assert.match(text, /Reload in about a minute/u);
      assert.doesNotMatch(text, /could not be reached/u);
      assert.equal(loaded.fallbackReason?.cause, BUSY_MESSAGE);
    });
  });

  it('keeps the unreachable sentence when the handshake never connects', async () => {
    await withFetch('transport', null, async (calls) => {
      const loaded = await loadProfileComparison(INPUT);
      assert.equal(calls.filter((call) => call.url.endsWith('/auth/session')).length, 1);
      assert.equal(calls.filter((call) => call.method === 'POST').length, 0);
      assert.equal(loaded.source, 'fixture');
      const text = loaded.fallbackReason?.text ?? '';
      assert.match(text, /could not be reached/u);
      assert.doesNotMatch(text, /busy/u);
      assert.equal(
        loaded.fallbackReason?.cause,
        'the API did not issue a CSRF token, so the comparison could not be requested',
      );
    });
  });

  // The API caps concurrent comparisons with a 503 so the live Coach keeps a thread; that is busy, not down.
  it('uses the busy sentence for a 503 the API itself answered', async () => {
    await withCompare({ status: 503, body: envelope('service_unavailable', 'capped') }, async () => {
      const loaded = await loadProfileComparison(INPUT);
      assert.equal(loaded.source, 'fixture');
      assert.deepEqual(loaded.data, COMPARE_FIXTURE);
      const text = loaded.fallbackReason?.text ?? '';
      assert.match(text, /busy/u);
      assert.doesNotMatch(text, /could not be reached/u);
      assert.equal(loaded.fallbackReason?.cause, 'capped');
    });
  });

  it('still uses the unreachable sentence for a 503 with no API behind it', async () => {
    await withCompare({ status: 503, body: '<html>Service Unavailable</html>' }, async () => {
      const loaded = await loadProfileComparison(INPUT);
      assert.equal(loaded.source, 'fixture');
      const text = loaded.fallbackReason?.text ?? '';
      assert.match(text, /could not be reached/u);
      assert.doesNotMatch(text, /busy/u);
    });
  });

  it('still throws a 404 and a 429 that is not rate_limited', async () => {
    await withCompare({ status: 404, body: envelope('content_not_found', 'missing') }, async () => {
      await assert.rejects(
        () => loadProfileComparison(INPUT),
        (error: unknown) => {
          assert.ok(error instanceof ApiRequestError);
          assert.equal(error.status, 404);
          assert.equal(isRateLimited(error), false);
          return true;
        },
      );
    });
    await withCompare({ status: 429, body: envelope('internal_error', 'odd') }, async () => {
      await assert.rejects(
        () => loadProfileComparison(INPUT),
        (error: unknown) => {
          assert.ok(error instanceof ApiRequestError);
          assert.equal(isRateLimited(error), false);
          assert.equal(isApiUnavailable(error), false);
          return true;
        },
      );
    });
  });
});

describe('a rate-limited hand comparison says the service is busy', () => {
  it('maps a 429 rate_limited to the busy problem, and a 503 to unavailable', async () => {
    const original = globalThis.fetch;
    try {
      for (const [status, code, kind] of [
        [429, 'rate_limited', 'busy'],
        [503, 'service_unavailable', 'unavailable'],
      ] as const) {
        globalThis.fetch = (() =>
          Promise.resolve(
            new Response(envelope(code, BUSY_MESSAGE), {
              status,
              headers: { 'content-type': 'application/json' },
            }),
          )) as typeof fetch;
        const result = await loadHandComparison('hand-0042', {});
        assert.equal(result.ok, false, code);
        if (result.ok) throw new Error(code);
        assert.equal(result.problem.kind, kind, code);
      }
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('the Legends hand-review screen for a busy analysis', () => {
  it('has its own title and does not reuse the could-not-be-reached one', () => {
    const page = readFileSync(new URL('../src/app/legends/hand-review/page.tsx', import.meta.url), 'utf8');
    const busy = /case 'busy':\s*return \[\s*'([^']+)'/u.exec(page)?.[1];
    assert.equal(busy, 'Too many analyses were asked for in the last minute');
  });
});
