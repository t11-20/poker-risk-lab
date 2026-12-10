/**
 * What `loadScenario` does with one fetch. The cell is the rule a learner would state: a successful
 * fetch is that response; a missing id stays missing even when a fixture exists and even when the
 * error would also count as an outage; an outage shows the injected fixture, or says unavailable
 * when there is none, and keeps the error's own message; a 429 does the same and says it was one;
 * every other error is that same object.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import { API_PATHS, ERROR_MESSAGES, ERROR_STATUS, type ErrorCode } from '@prl/contracts';
import { LAB_SCENARIOS, scenarioFixture } from '../src/fixtures/scenarios.ts';
import {
  API_ORIGIN,
  ApiRequestError,
  isApiUnavailable,
  isMissingResource,
  isRateLimited,
  type SafeResult,
} from '../src/lib/api.ts';
import { decideScenarioLoad, loadLabScenario, type ScenarioLoad } from '../src/lib/lab-scenario-titles.ts';

interface Carrier {
  readonly scenario: { readonly title: string; readonly question: string };
  readonly token: string;
}

type Column = 'ok' | 'missing' | 'unavailable' | 'busy' | 'rethrow';
type IdKind = 'fixture' | 'no-fixture';
type Cell = 'live' | 'missing' | 'sampled' | 'unavailable' | 'rethrow';
type Outage = 'transport' | 'service_unavailable' | '501' | '>=502';

/** Learner-visible outcome. A fixture is consulted only for an outage that was not a 404. */
const CELL: Record<IdKind, Record<Column, Cell>> = {
  fixture: { ok: 'live', missing: 'missing', unavailable: 'sampled', busy: 'sampled', rethrow: 'rethrow' },
  'no-fixture': {
    ok: 'live',
    missing: 'missing',
    unavailable: 'unavailable',
    busy: 'unavailable',
    rethrow: 'rethrow',
  },
};

const OUTAGES: readonly Outage[] = ['transport', 'service_unavailable', '501', '>=502'];

/**
 * The three `ApiRequestError` shapes `callWithHeaders` throws. Status and code are the contract's,
 * not a second table of numbers.
 */
function fromEnvelope(status: number, code: ErrorCode): ApiRequestError {
  return new ApiRequestError({
    message: ERROR_MESSAGES[code],
    status,
    code,
    requestId: 'req-lab-load',
    fields: null,
  });
}

function bareStatus(id: string, status: number): ApiRequestError {
  return new ApiRequestError({
    message: `GET ${API_PATHS.scenario(id)} failed with status ${status}`,
    status,
    code: 'internal_error',
  });
}

function transport(kind: 'reach' | 'body', cause: string): ApiRequestError {
  const target = API_ORIGIN === '' ? 'this origin' : API_ORIGIN;
  const message =
    kind === 'reach'
      ? `could not reach the API at ${target}: ${cause}`
      : `the API at ${target} stopped sending its response: ${cause}`;
  return new ApiRequestError({ message, status: 0, code: 'transport' });
}

/** Which outage clause the production predicate accepted. Null when it did not. */
function outageClause(error: ApiRequestError): Outage | null {
  if (!isApiUnavailable(error)) return null;
  if (error.code === 'transport') return 'transport';
  if (error.code === 'service_unavailable') return 'service_unavailable';
  if (error.status === 501) return '501';
  if (error.status >= 502) return '>=502';
  return null;
}

/**
 * A 404 is missing even when `isApiUnavailable` is also true. Checked below on a row where both
 * predicates hold, so this order cannot be swapped without that row failing.
 */
function columnOf(result: SafeResult<Carrier>): Column {
  if (result.ok) return 'ok';
  if (isMissingResource(result.error)) return 'missing';
  if (isApiUnavailable(result.error)) return 'unavailable';
  if (isRateLimited(result.error)) return 'busy';
  return 'rethrow';
}

interface MissingRow {
  readonly name: string;
  readonly overlap: boolean;
  readonly build: (id: string) => ApiRequestError;
}

interface OutageRow {
  readonly name: string;
  readonly reason: Outage;
  readonly build: (id: string) => ApiRequestError;
}

interface RethrowRow {
  readonly name: string;
  readonly plain500: boolean;
  readonly build: (id: string) => ApiRequestError;
}

const MISSING: readonly MissingRow[] = [
  {
    name: 'content_not_found',
    overlap: false,
    build: () => fromEnvelope(ERROR_STATUS.content_not_found, 'content_not_found'),
  },
  {
    name: 'hand_not_found',
    overlap: false,
    build: () => fromEnvelope(ERROR_STATUS.hand_not_found, 'hand_not_found'),
  },
  { name: 'bare 404', overlap: false, build: (id) => bareStatus(id, 404) },
  {
    // The response status is 404, not the code's usual 503, so both predicates are true.
    name: '404 service_unavailable',
    overlap: true,
    build: () => fromEnvelope(404, 'service_unavailable'),
  },
];

const UNAVAILABLE: readonly OutageRow[] = [
  {
    name: 'transport reach',
    reason: 'transport',
    build: () => transport('reach', 'connect ECONNREFUSED'),
  },
  {
    name: 'transport body',
    reason: 'transport',
    build: () => transport('body', 'The operation was aborted'),
  },
  {
    // Status 500 isolates the code clause. 503 would also be an outage because it is >= 502.
    name: 'service_unavailable at 500',
    reason: 'service_unavailable',
    build: () => fromEnvelope(500, 'service_unavailable'),
  },
  {
    name: 'oidc_not_configured',
    reason: '501',
    build: () => fromEnvelope(ERROR_STATUS.oidc_not_configured, 'oidc_not_configured'),
  },
  { name: 'bare 501', reason: '501', build: (id) => bareStatus(id, 501) },
  {
    name: 'oidc_exchange_failed',
    reason: '>=502',
    build: () => fromEnvelope(ERROR_STATUS.oidc_exchange_failed, 'oidc_exchange_failed'),
  },
  {
    name: 'room_owned_elsewhere',
    reason: '>=502',
    build: () => fromEnvelope(ERROR_STATUS.room_owned_elsewhere, 'room_owned_elsewhere'),
  },
  {
    name: 'computation_timeout',
    reason: '>=502',
    build: () => fromEnvelope(ERROR_STATUS.computation_timeout, 'computation_timeout'),
  },
  { name: 'bare 502', reason: '>=502', build: (id) => bareStatus(id, 502) },
];

const RETHROW: readonly RethrowRow[] = [
  {
    name: 'plain 500',
    plain500: true,
    build: () => fromEnvelope(ERROR_STATUS.internal_error, 'internal_error'),
  },
  { name: 'bare 500', plain500: true, build: (id) => bareStatus(id, 500) },
  {
    name: 'invalid_request',
    plain500: false,
    build: () => fromEnvelope(ERROR_STATUS.invalid_request, 'invalid_request'),
  },
  {
    name: 'not_authenticated',
    plain500: false,
    build: () => fromEnvelope(ERROR_STATUS.not_authenticated, 'not_authenticated'),
  },
  {
    name: 'session_expired',
    plain500: false,
    build: () => fromEnvelope(ERROR_STATUS.session_expired, 'session_expired'),
  },
  {
    name: 'forbidden',
    plain500: false,
    build: () => fromEnvelope(ERROR_STATUS.forbidden, 'forbidden'),
  },
  // A 429 without the contract's code is not a rate limit this client can vouch for.
  { name: 'bare 429', plain500: false, build: (id) => bareStatus(id, 429) },
  {
    name: 'illegal_action',
    plain500: false,
    build: () => fromEnvelope(ERROR_STATUS.illegal_action, 'illegal_action'),
  },
];

/** The one rate limit the contract defines, which serves the bundle and says to wait. */
const BUSY: readonly ((id: string) => ApiRequestError)[] = [
  () => fromEnvelope(ERROR_STATUS.rate_limited, 'rate_limited'),
];

function settle(
  id: string,
  result: SafeResult<Carrier>,
  fixtureFor: (id: string) => Carrier | null,
): { readonly returned: ScenarioLoad<Carrier> } | { readonly thrown: unknown } {
  try {
    return { returned: decideScenarioLoad(id, result, fixtureFor) };
  } catch (error) {
    return { thrown: error };
  }
}

describe('decideScenarioLoad', () => {
  it('has a row for every outage clause and both sides of each split', () => {
    for (const reason of OUTAGES) {
      assert.ok(
        UNAVAILABLE.some((row) => row.reason === reason),
        `${reason} has no row; a sweep of nothing is not a pass`,
      );
    }
    assert.ok(MISSING.some((row) => row.overlap));
    assert.ok(MISSING.some((row) => !row.overlap));
    assert.ok(RETHROW.some((row) => row.plain500));
    assert.ok(RETHROW.some((row) => !row.plain500));
  });

  it('proved (exhaustive over the error-row table); one fixture id, one content id and the unknown ids are examples', () => {
    const content = scenarios();
    const fixtures = LAB_SCENARIOS;
    assert.ok(
      content.length >= 36,
      `only ${content.length} content scenario(s); a sweep of nothing is not a pass`,
    );
    assert.equal(fixtures.length, 6, `expected the six fixture analyses, found ${fixtures.length}`);
    const contentIds = content.map((scenario) => scenario.id);
    const fixtureIds = fixtures.map((scenario) => scenario.id);
    for (const id of fixtureIds) {
      assert.equal(contentIds.includes(id), false, `${id} is in the catalogue and the fixtures`);
      assert.notEqual(scenarioFixture(id), null, id);
    }
    for (const id of contentIds) assert.equal(scenarioFixture(id), null, id);

    const firstContent = contentIds[0];
    const firstFixture = fixtureIds[0];
    if (firstContent === undefined || firstFixture === undefined) {
      throw new Error('the catalogues were empty after the floor check');
    }
    const unknownIds = [
      '',
      'not-a-real-scenario',
      `${firstContent}-not-in-the-catalogue`,
      // A changed case and a surrounding space must be asked as given. Trimming or lowercasing
      // would still match every catalogue id, and these two would not.
      'NOT-A-REAL-SCENARIO',
      ` ${firstFixture} `,
    ];
    for (const id of unknownIds) {
      assert.equal(contentIds.includes(id), false, JSON.stringify(id));
      assert.equal(fixtureIds.includes(id), false, JSON.stringify(id));
      assert.equal(scenarioFixture(id), null, JSON.stringify(id));
    }
    assert.ok(unknownIds.includes(''), 'the empty id is not among the examples');
    assert.ok(
      unknownIds.some((id) => id !== id.trim()),
      'no example id has surrounding space; a trim of the lookup would not be reached',
    );
    assert.ok(
      unknownIds.some((id) => id !== id.toLowerCase()),
      'no example id has a capital; a lowercased lookup would not be reached',
    );
    assert.ok(
      unknownIds.some((id) => id.length > 30),
      'no example id is longer than 30; a length gate on the lookup would not be reached',
    );
    assert.ok(MISSING.length >= 1, 'the missing-row table is empty; a sweep of nothing is not a pass');
    assert.ok(UNAVAILABLE.length >= 1, 'the outage-row table is empty; a sweep of nothing is not a pass');
    assert.ok(RETHROW.length >= 1, 'the rethrow-row table is empty; a sweep of nothing is not a pass');

    const overlap = fromEnvelope(404, 'service_unavailable');
    assert.equal(isMissingResource(overlap), true, 'the overlap row is not a 404');
    assert.equal(isApiUnavailable(overlap), true, 'the overlap row is not also an outage');
    assert.equal(columnOf({ ok: false, error: overlap }), 'missing');

    const fixtureBody = new Map<string, Carrier>();
    for (const id of fixtureIds) {
      const found = scenarioFixture(id);
      if (found === null) throw new Error(`${id} lost its fixture`);
      fixtureBody.set(id, {
        scenario: { title: found.scenario.title, question: found.scenario.question },
        token: `fixture:${id}`,
      });
    }

    const classes: readonly { readonly kind: IdKind; readonly ids: readonly string[] }[] = [
      { kind: 'fixture', ids: [firstFixture] },
      { kind: 'no-fixture', ids: [firstContent] },
      { kind: 'no-fixture', ids: unknownIds },
    ];

    for (const { kind, ids } of classes) {
      for (const id of ids) {
        const bundled = fixtureBody.get(id) ?? null;
        if (kind === 'fixture') assert.ok(bundled !== null, id);
        const data: Carrier = {
          scenario: { title: `live-title:${id}`, question: `live-question:${id}` },
          token: `live:${id}`,
        };
        if (bundled !== null) {
          assert.notEqual(data.scenario.title, bundled.scenario.title, id);
          assert.notEqual(data.token, bundled.token, id);
        }

        const check = (
          result: SafeResult<Carrier>,
          column: Column,
          label: string,
          overlapRow: boolean,
        ): void => {
          assert.equal(columnOf(result), column, `${label} was filed in the wrong column`);
          let calls = 0;
          const settled = settle(id, result, (asked) => {
            calls += 1;
            assert.equal(asked, id, label);
            return bundled;
          });
          const cell = CELL[kind][column];
          if (cell === 'rethrow') {
            assert.ok(!('returned' in settled), `${label} returned ${JSON.stringify(settled)}`);
            if ('returned' in settled) throw new Error(label);
            assert.equal(
              settled.thrown,
              result.ok ? null : result.error,
              `${label} threw a different object`,
            );
            assert.equal(calls, 0, `${label} consulted a fixture for an error it must rethrow`);
            return;
          }
          assert.ok(!('thrown' in settled), `${label} threw`);
          if (!('returned' in settled)) throw new Error(label);
          const returned = settled.returned;
          if (cell === 'live') {
            assert.deepEqual(returned, { state: 'live', response: data }, label);
            if (returned.state === 'live') assert.equal(returned.response, data, label);
            assert.equal(calls, 0, `${label} consulted a fixture for a live response`);
            return;
          }
          if (cell === 'missing') {
            assert.deepEqual(returned, { state: 'missing' }, label);
            assert.equal(calls, 0, `${label} consulted a fixture for a 404`);
            if (overlapRow) assert.equal(isApiUnavailable(result.ok ? null : result.error), true, label);
            return;
          }
          const error = result.ok ? null : result.error;
          assert.ok(error !== null, label);
          if (error === null) throw new Error(label);
          assert.equal(calls, 1, label);
          const cause = column === 'busy' ? 'busy' : 'unreachable';
          if (cell === 'sampled') {
            assert.ok(bundled !== null, label);
            assert.deepEqual(
              returned,
              { state: 'sampled', response: bundled, detail: error.message, cause },
              label,
            );
            if (returned.state === 'sampled') assert.equal(returned.response, bundled, label);
            return;
          }
          assert.equal(bundled, null, label);
          assert.deepEqual(returned, { state: 'unavailable', detail: error.message, cause }, label);
        };

        const liveResult: SafeResult<Carrier> = { ok: true, data };
        check(liveResult, 'ok', `${kind} ok ${JSON.stringify(id)}`, false);

        for (const row of MISSING) {
          const error = row.build(id);
          assert.equal(isMissingResource(error), true, row.name);
          assert.equal(isApiUnavailable(error), row.overlap, `${row.name} overlap`);
          check({ ok: false, error }, 'missing', `${kind} ${row.name} ${JSON.stringify(id)}`, row.overlap);
        }

        for (const row of UNAVAILABLE) {
          const error = row.build(id);
          assert.equal(isMissingResource(error), false, row.name);
          assert.equal(isApiUnavailable(error), true, row.name);
          assert.equal(outageClause(error), row.reason, row.name);
          check({ ok: false, error }, 'unavailable', `${kind} ${row.name} ${JSON.stringify(id)}`, false);
        }

        for (const build of BUSY) {
          const error = build(id);
          assert.equal(isMissingResource(error), false, error.code);
          assert.equal(isApiUnavailable(error), false, error.code);
          check({ ok: false, error }, 'busy', `${kind} ${error.code} ${JSON.stringify(id)}`, false);
        }

        for (const row of RETHROW) {
          const error = row.build(id);
          assert.equal(isMissingResource(error), false, row.name);
          assert.equal(isApiUnavailable(error), false, row.name);
          assert.equal(outageClause(error), null, row.name);
          if (row.plain500) {
            assert.equal(error.status, 500, row.name);
            assert.equal(error.code, 'internal_error', row.name);
          }
          check({ ok: false, error }, 'rethrow', `${kind} ${row.name} ${JSON.stringify(id)}`, false);
        }
      }
    }
  });

  it('returns the object the production scenarioFixture lookup produced', () => {
    const fixtures = LAB_SCENARIOS;
    const content = scenarios();
    const fixtureId = fixtures[0]?.id;
    const contentId = content[0]?.id;
    assert.ok(fixtureId !== undefined && contentId !== undefined, 'the catalogues were empty');
    const error = transport('body', 'The operation was aborted');
    assert.equal(isApiUnavailable(error), true);
    assert.equal(isMissingResource(error), false);
    const produced = scenarioFixture(fixtureId);
    assert.ok(produced !== null, 'scenarioFixture produced nothing for a fixture id');
    const sampled = decideScenarioLoad(fixtureId, { ok: false, error }, (asked) => {
      assert.equal(asked, fixtureId);
      return produced;
    });
    assert.equal(sampled.state, 'sampled');
    if (sampled.state !== 'sampled') throw new Error(fixtureId);
    assert.equal(sampled.response, produced);
    assert.equal(sampled.detail, error.message);
    assert.equal(produced.scenario.id, fixtureId);

    const unavailable = decideScenarioLoad(contentId, { ok: false, error }, scenarioFixture);
    assert.deepEqual(unavailable, { state: 'unavailable', detail: error.message, cause: 'unreachable' });
  });

  it('uses the lookup it was given, not the id’s place in the catalogue', () => {
    const contentId = scenarios()[0]?.id;
    const fixtureId = LAB_SCENARIOS[0]?.id;
    assert.ok(contentId !== undefined && fixtureId !== undefined, 'the catalogues were empty');
    const error = transport('reach', 'connect ECONNREFUSED');
    assert.equal(outageClause(error), 'transport');
    const injected: Carrier = {
      scenario: { title: 'injected title', question: 'injected question' },
      token: 'injected',
    };
    let calls = 0;
    const sampled = decideScenarioLoad(contentId, { ok: false, error }, (asked) => {
      calls += 1;
      assert.equal(asked, contentId);
      return injected;
    });
    assert.equal(calls, 1);
    assert.equal(sampled.state, 'sampled');
    if (sampled.state !== 'sampled') throw new Error(contentId);
    assert.equal(sampled.response, injected);
    assert.equal(sampled.detail, error.message);

    calls = 0;
    const refused = decideScenarioLoad(fixtureId, { ok: false, error }, (asked) => {
      calls += 1;
      assert.equal(asked, fixtureId);
      return null;
    });
    assert.equal(calls, 1);
    assert.deepEqual(refused, { state: 'unavailable', detail: error.message, cause: 'unreachable' });
  });

  it('asks for the id it was given and shows the shipped fixture only on an outage', async () => {
    const fixtureId = LAB_SCENARIOS[0]?.id;
    const contentId = scenarios()[0]?.id;
    assert.ok(fixtureId !== undefined && contentId !== undefined, 'the catalogues were empty');
    const error = transport('reach', 'connect ECONNREFUSED');
    const produced = scenarioFixture(fixtureId);
    assert.ok(produced !== null, 'scenarioFixture produced nothing for a fixture id');
    const paths: string[] = [];
    const sampled = await loadLabScenario(fixtureId, (path) => {
      paths.push(path);
      return { ok: false, error };
    });
    assert.deepEqual(paths, [API_PATHS.scenario(fixtureId)]);
    assert.equal(sampled.state, 'sampled');
    if (sampled.state !== 'sampled') throw new Error(fixtureId);
    // scenarioFixture builds a new object on every call, so the shipped copy matches by value.
    assert.deepEqual(sampled.response, produced);
    assert.equal(sampled.response.scenario.id, fixtureId);
    assert.equal(sampled.detail, error.message);

    paths.length = 0;
    const unavailable = await loadLabScenario(contentId, (path) => {
      paths.push(path);
      return { ok: false, error };
    });
    assert.deepEqual(paths, [API_PATHS.scenario(contentId)]);
    assert.deepEqual(unavailable, { state: 'unavailable', detail: error.message, cause: 'unreachable' });

    paths.length = 0;
    const live = await loadLabScenario(contentId, (path) => {
      paths.push(path);
      return { ok: true, data: produced };
    });
    assert.deepEqual(paths, [API_PATHS.scenario(contentId)]);
    assert.equal(live.state, 'live');
    if (live.state !== 'live') throw new Error(contentId);
    assert.equal(live.response, produced);

    // A fixture id the API answers is the API's copy, not the bundled one.
    const served = structuredClone(produced);
    const liveFixture = await loadLabScenario(fixtureId, () => ({ ok: true, data: served }));
    assert.equal(liveFixture.state, 'live');
    if (liveFixture.state !== 'live') throw new Error(fixtureId);
    assert.equal(liveFixture.response, served);

    const padded = ` ${fixtureId} `;
    paths.length = 0;
    const paddedLoad = await loadLabScenario(padded, (path) => {
      paths.push(path);
      return { ok: false, error };
    });
    assert.deepEqual(paths, [API_PATHS.scenario(padded)]);
    assert.deepEqual(paddedLoad, { state: 'unavailable', detail: error.message, cause: 'unreachable' });

    const upper = fixtureId.toUpperCase();
    assert.notEqual(upper, fixtureId);
    paths.length = 0;
    const upperLoad = await loadLabScenario(upper, (path) => {
      paths.push(path);
      return { ok: false, error };
    });
    assert.deepEqual(paths, [API_PATHS.scenario(upper)]);
    assert.deepEqual(upperLoad, { state: 'unavailable', detail: error.message, cause: 'unreachable' });

    const missing = await loadLabScenario(fixtureId, (path) => {
      paths.push(path);
      return {
        ok: false,
        error: fromEnvelope(ERROR_STATUS.content_not_found, 'content_not_found'),
      };
    });
    assert.equal(paths.at(-1), API_PATHS.scenario(fixtureId));
    assert.deepEqual(missing, { state: 'missing' });
  });

  it('the page loader delegates and does not branch', () => {
    const page = readFileSync(new URL('../src/app/lab/[scenarioId]/page.tsx', import.meta.url), 'utf8');
    assert.match(page, /loadLabScenario\(\s*id\s*,\s*\(\s*path\s*\)\s*=>/u);
    assert.match(page, /safeFetch<ScenarioResponse>\(\s*\(\)\s*=>\s*apiGet<ScenarioResponse>\(\s*path\s*\)/u);
    assert.doesNotMatch(page, /decideScenarioLoad\(/u);
    assert.doesNotMatch(page, /isMissingResource\(/u);
    assert.doesNotMatch(page, /isApiUnavailable\(/u);
    assert.doesNotMatch(page, /if \(result\.ok\)/u);
    assert.doesNotMatch(page, /scenarioFixture\(/u);
  });
});
