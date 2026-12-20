/**
 * The page server's own reads share one rate-limit allowance, so a 429 reaches every visitor at once.
 * Where a page has a bundled copy for an unreachable API, a 429 must serve it too, saying the service
 * is busy rather than unreachable, and never become the error page or a not-found.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import type { ErrorCode } from '@prl/contracts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    // Node cannot resolve Next's export map for `next/headers`. No cookie, as for a first visit.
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

const { loadGlossary, loadLesson, loadLessonList, READABLE_LESSON_IDS } = await import(
  '../src/lib/learn-data.ts'
);
const { loadLearnFromProfile, loadLegendProfiles, loadProfileStats } = await import(
  '../src/lib/legends-data.ts'
);
const { LEGEND_PROFILES_FIXTURE } = await import('../src/fixtures/legends.ts');
const { ApiRequestError } = await import('../src/lib/api.ts');
const { historyFallbackOf, historySampleNote } = await import('../src/lib/review-fetch.ts');

const BUSY = 'Too many requests. Try again in 60 seconds.';

/** Every fetch answers with `status` and the API's own envelope for `code`. */
async function answering<T>(status: number, code: string, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    const body = JSON.stringify({ error: { code, message: BUSY, requestId: 'req_test' } });
    return Promise.resolve(new Response(body, { status, headers: { 'content-type': 'application/json' } }));
  }) as typeof fetch;
  try {
    const result = await run();
    assert.ok(calls > 0, 'the loader never asked the API, so this proves nothing about a 429');
    return result;
  } finally {
    globalThis.fetch = original;
  }
}

const rateLimited = <T>(run: () => Promise<T>): Promise<T> => answering(429, 'rate_limited', run);

function assertBusySample(
  loaded: { readonly source: string; readonly fallbackReason: { text: string; cause: string } | null } | null,
  what: string,
): void {
  assert.ok(loaded !== null, `${what}: a 429 became a not-found`);
  assert.equal(loaded.source, 'fixture', `${what}: a 429 did not serve the bundled copy`);
  const text = loaded.fallbackReason?.text ?? '';
  assert.match(text, /busy/u, `${what}: the notice does not say the service is busy`);
  assert.doesNotMatch(text, /not reachable|could not be reached/u, `${what}: a 429 is not an outage`);
  assert.equal(loaded.fallbackReason?.cause, BUSY, `${what}: the API's own words are dropped`);
}

const LESSON = READABLE_LESSON_IDS[0];
const PROFILE = LEGEND_PROFILES_FIXTURE.profiles[0]?.id;

describe('a 429 serves the bundled copy, and says the service is busy', () => {
  it('on the lesson index, a lesson and the glossary', async () => {
    assert.ok(LESSON !== undefined, 'no lesson is bundled');
    assertBusySample(await rateLimited(loadLessonList), 'lesson index');
    assertBusySample(await rateLimited(() => loadLesson(LESSON)), 'lesson');
    assertBusySample(await rateLimited(loadGlossary), 'glossary');
  });

  it('on the Legends profiles and a profile’s lessons', async () => {
    assert.ok(PROFILE !== undefined, 'no profile is bundled');
    assertBusySample(await rateLimited(loadLegendProfiles), 'profiles');
    assertBusySample(await rateLimited(() => loadLearnFromProfile(PROFILE)), 'learn from profile');
  });

  it('leaves a profile’s measured stats absent, as when the service is down', async () => {
    assert.ok(PROFILE !== undefined);
    const stats = await rateLimited(() => loadProfileStats(PROFILE));
    assert.equal(stats.stats, null);
    assert.match(stats.unavailableReason?.text ?? '', /busy/u);
    assert.equal(stats.unavailableReason?.cause, BUSY);
  });

  it('is an error, not a not-found, for a lesson the bundle does not carry', async () => {
    await assert.rejects(
      rateLimited(() => loadLesson('lesson-not-bundled')),
      { status: 429 },
    );
  });

  it('still sends any other refusal to the error boundary', async () => {
    await assert.rejects(answering(400, 'invalid_request', loadGlossary), { status: 400 });
  });
});

describe('the hand history list serves its sample hands on a 429, and says the service is busy', () => {
  const failure = (status: number, code: ErrorCode | 'transport') =>
    new ApiRequestError({ message: BUSY, status, code, requestId: 'req_test' });

  it('reads a 429 as busy and an outage as unavailable', () => {
    const busy = historyFallbackOf(failure(429, 'rate_limited'));
    assert.equal(busy, 'busy');
    assert.match(historySampleNote(busy), /busy.*Reload in about a minute/u);
    assert.doesNotMatch(historySampleNote(busy), /unavailable/u);
    assert.equal(historyFallbackOf(failure(503, 'service_unavailable')), 'unavailable');
    assert.equal(historyFallbackOf(failure(0, 'transport')), 'unavailable');
  });

  it('still sends any other refusal to the error boundary', () => {
    assert.equal(historyFallbackOf(failure(400, 'invalid_request')), null);
    assert.equal(historyFallbackOf(new Error('a defect')), null);
  });

  it('is the decision the page makes', () => {
    const page = readFileSync(new URL('../src/app/review/page.tsx', import.meta.url), 'utf8');
    assert.match(page, /const source = historyFallbackOf\(error\);\s*if \(source === null\) throw error;/u);
    assert.match(page, /\{historySampleNote\(source\)\}/u);
  });
});

describe('the lesson index blames neither cause for a lesson the bundle lacks', () => {
  it('says the text opens once the service answers, true for an outage and a 429 alike', () => {
    const page = readFileSync(new URL('../src/app/learn/page.tsx', import.meta.url), 'utf8');
    assert.match(
      page,
      /This lesson's text is not in the bundled copy, so it opens only once the content service\s+answers\./u,
    );
    assert.doesNotMatch(page, /not reachable/u);
  });
});
