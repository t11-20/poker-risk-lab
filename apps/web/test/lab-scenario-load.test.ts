/**
 * What `loadScenario` does with one fetch. The cell is the rule a learner would state: a successful
 * fetch is that response; a missing id stays missing even when a fixture exists and even when the
 * error would also count as an outage; an outage shows the injected fixture, or says unavailable
 * when there is none, and keeps the error's own message; every other error is that same object.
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
  type SafeResult,
} from '../src/lib/api.ts';
import { decideScenarioLoad, type ScenarioLoad } from '../src/lib/lab-scenario-titles.ts';

interface Carrier {
  readonly scenario: { readonly title: string; readonly question: string };
  readonly token: string;
}

type Column = 'ok' | 'missing' | 'unavailable' | 'rethrow';
type IdKind = 'fixture' | 'no-fixture';
type Cell = 'live' | 'missing' | 'sampled' | 'unavailable' | 'rethrow';
type Outage = 'transport' | 'service_unavailable' | '501' | '>=502';

/** Learner-visible outcome. A fixture is consulted only for an outage that was not a 404. */
const CELL: Record<IdKind, Record<Column, Cell>> = {
  fixture: { ok: 'live', missing: 'missing', unavailable: 'sampled', rethrow: 'rethrow' },
  'no-fixture': { ok: 'live', missing: 'missing', unavailable: 'unavailable', rethrow: 'rethrow' },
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
  {
    name: 'rate_limited',
    plain500: false,
    build: () => fromEnvelope(ERROR_STATUS.rate_limited, 'rate_limited'),
  },
  {
    name: 'illegal_action',
    plain500: false,
    build: () => fromEnvelope(ERROR_STATUS.illegal_action, 'illegal_action'),
  },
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
  it('builds errors the way callWithHeaders does', () => {
    const api = readFileSync(new URL('../src/lib/api.ts', import.meta.url), 'utf8');
    assert.match(api, /could not reach the API at \$\{target\}: \$\{failure\(cause\)\}/u);
    assert.match(api, /the API at \$\{target\} stopped sending its response: \$\{failure\(cause\)\}/u);
    assert.match(api, /\$\{method\} \$\{path\} failed with status \$\{response\.status\}/u);
    assert.match(api, /message: envelope\.message/u);
    assert.equal(ERROR_STATUS.content_not_found, 404);
    assert.equal(ERROR_STATUS.internal_error, 500);
    assert.equal(ERROR_STATUS.service_unavailable, 503);
    assert.equal(ERROR_STATUS.oidc_not_configured, 501);
    assert.equal(ERROR_STATUS.oidc_exchange_failed, 502);
    assert.equal(ERROR_STATUS.room_owned_elsewhere, 503);
    assert.equal(ERROR_STATUS.computation_timeout, 504);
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

  it('proved (exhaustive over content and fixture ids × the load table); unknown ids are examples', () => {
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

    const counts = {
      liveFixture: 0,
      liveContent: 0,
      liveUnknown: 0,
      missingFixture: 0,
      missingContent: 0,
      overlapFixture: 0,
      overlapContent: 0,
      rethrow500Fixture: 0,
      rethrow500Content: 0,
      rethrowOtherFixture: 0,
      rethrowOtherContent: 0,
      sampled: { transport: 0, service_unavailable: 0, '501': 0, '>=502': 0 } as Record<Outage, number>,
      unavailableContent: { transport: 0, service_unavailable: 0, '501': 0, '>=502': 0 } as Record<
        Outage,
        number
      >,
      cells: 0,
    };

    const classes: readonly {
      readonly kind: IdKind;
      readonly ids: readonly string[];
      readonly example: boolean;
    }[] = [
      { kind: 'fixture', ids: fixtureIds, example: false },
      { kind: 'no-fixture', ids: contentIds, example: false },
      { kind: 'no-fixture', ids: unknownIds, example: true },
    ];

    for (const { kind, ids, example } of classes) {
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
          counts.cells += 1;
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
          if (cell === 'sampled') {
            assert.ok(bundled !== null, label);
            assert.deepEqual(returned, { state: 'sampled', response: bundled, detail: error.message }, label);
            if (returned.state === 'sampled') assert.equal(returned.response, bundled, label);
            return;
          }
          assert.equal(bundled, null, label);
          assert.deepEqual(returned, { state: 'unavailable', detail: error.message }, label);
        };

        const liveResult: SafeResult<Carrier> = { ok: true, data };
        check(liveResult, 'ok', `${kind} ok ${JSON.stringify(id)}`, false);
        if (!example && kind === 'fixture') counts.liveFixture += 1;
        if (!example && kind === 'no-fixture') counts.liveContent += 1;
        if (example) counts.liveUnknown += 1;

        for (const row of MISSING) {
          const error = row.build(id);
          assert.equal(isMissingResource(error), true, row.name);
          assert.equal(isApiUnavailable(error), row.overlap, `${row.name} overlap`);
          check({ ok: false, error }, 'missing', `${kind} ${row.name} ${JSON.stringify(id)}`, row.overlap);
          if (example) continue;
          if (kind === 'fixture') {
            counts.missingFixture += 1;
            if (row.overlap) counts.overlapFixture += 1;
          } else {
            counts.missingContent += 1;
            if (row.overlap) counts.overlapContent += 1;
          }
        }

        for (const row of UNAVAILABLE) {
          const error = row.build(id);
          assert.equal(isMissingResource(error), false, row.name);
          assert.equal(isApiUnavailable(error), true, row.name);
          assert.equal(outageClause(error), row.reason, row.name);
          check({ ok: false, error }, 'unavailable', `${kind} ${row.name} ${JSON.stringify(id)}`, false);
          if (example) continue;
          if (kind === 'fixture') counts.sampled[row.reason] += 1;
          else counts.unavailableContent[row.reason] += 1;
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
          if (example) continue;
          if (row.plain500 && kind === 'fixture') counts.rethrow500Fixture += 1;
          if (row.plain500 && kind === 'no-fixture') counts.rethrow500Content += 1;
          if (!row.plain500 && kind === 'fixture') counts.rethrowOtherFixture += 1;
          if (!row.plain500 && kind === 'no-fixture') counts.rethrowOtherContent += 1;
        }
      }
    }

    const missingRows = MISSING.length;
    const outageRows = (reason: Outage): number => UNAVAILABLE.filter((row) => row.reason === reason).length;
    const plain500Rows = RETHROW.filter((row) => row.plain500).length;
    const otherRows = RETHROW.filter((row) => !row.plain500).length;
    assert.ok(missingRows >= 2 && outageRows('transport') >= 1 && plain500Rows >= 1 && otherRows >= 1);

    assert.ok(counts.liveFixture >= 6, `only ${counts.liveFixture} live fixture id(s)`);
    assert.ok(counts.liveContent >= 36, `only ${counts.liveContent} live content id(s)`);
    assert.equal(counts.liveFixture, fixtureIds.length);
    assert.equal(counts.liveContent, contentIds.length);
    assert.ok(
      counts.missingFixture >= 6 * missingRows,
      `only ${counts.missingFixture} missing fixture cells`,
    );
    assert.ok(
      counts.missingContent >= 36 * missingRows,
      `only ${counts.missingContent} missing content cells`,
    );
    assert.ok(
      counts.overlapFixture >= 6,
      `only ${counts.overlapFixture} fixture 404s that were also outages`,
    );
    assert.ok(
      counts.overlapContent >= 36,
      `only ${counts.overlapContent} content 404s that were also outages`,
    );
    for (const reason of OUTAGES) {
      const perReason = outageRows(reason);
      assert.ok(perReason >= 1, reason);
      assert.ok(
        counts.sampled[reason] >= 6 * perReason,
        `only ${counts.sampled[reason]} sampled ${reason} cells; a sweep of nothing is not a pass`,
      );
      assert.ok(
        counts.unavailableContent[reason] >= 36 * perReason,
        `only ${counts.unavailableContent[reason]} unavailable ${reason} cells; ` +
          'a sweep of nothing is not a pass',
      );
    }
    assert.ok(counts.rethrow500Fixture >= 6, `only ${counts.rethrow500Fixture} fixture plain-500 cells`);
    assert.ok(counts.rethrow500Content >= 36, `only ${counts.rethrow500Content} content plain-500 cells`);
    assert.ok(
      counts.rethrowOtherFixture >= 6,
      `only ${counts.rethrowOtherFixture} fixture other-error cells`,
    );
    assert.ok(
      counts.rethrowOtherContent >= 36,
      `only ${counts.rethrowOtherContent} content other-error cells`,
    );
    assert.ok(counts.liveUnknown >= unknownIds.length, 'an unknown id never reached the live rule');
    const proved =
      (fixtureIds.length + contentIds.length) * (1 + MISSING.length + UNAVAILABLE.length + RETHROW.length);
    assert.ok(
      counts.cells >= proved,
      `only ${counts.cells} cells reached the rule; a sweep of nothing is not a pass`,
    );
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
    assert.deepEqual(unavailable, { state: 'unavailable', detail: error.message });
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
    assert.deepEqual(refused, { state: 'unavailable', detail: error.message });
  });

  it('the page loader delegates and does not branch', () => {
    const page = readFileSync(new URL('../src/app/lab/[scenarioId]/page.tsx', import.meta.url), 'utf8');
    assert.match(page, /const loadScenario = cache\(\s*async \(id: string\): Promise<ScenarioState> =>/u);
    assert.match(page, /decideScenarioLoad\(/u);
    assert.match(page, /scenarioFixture,/u);
    assert.doesNotMatch(page, /isMissingResource\(/u);
    assert.doesNotMatch(page, /isApiUnavailable\(/u);
    assert.doesNotMatch(page, /if \(result\.ok\)/u);
    assert.doesNotMatch(page, /scenarioFixture\(id\)/u);
  });
});
