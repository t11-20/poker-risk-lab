/**
 * `apps/web`'s `isRejectedCursor` turns a refused hand-list cursor into page one by matching the 400's
 * field key, `query.cursor` (the route) or `querystring.cursor` (the schema). Those keys are written
 * here as the web spells them, so renaming either on this side fails here and not in a learner's browser.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { closeDatabase, configureDatabase } from '../src/db.ts';
import { accountFor, buildHandsApp, type HandsAppHarness, testConfig } from './helpers/hands-app.ts';

const TOKEN = 'z7-token-for-the-cursor-field-test';
const ROUTE_KEY = 'query.cursor';
const SCHEMA_KEY = 'querystring.cursor';

let harness: HandsAppHarness;

before(async () => {
  // `getSql()` is evaluated before the cursor is decoded. Postgres.js connects on first query and none runs.
  configureDatabase(testConfig());
  harness = await buildHandsApp({
    config: testConfig(),
    accounts: new Map([[TOKEN, accountFor('usr_z7cursoraaaaaaaaaaaaaa', 'Zed')]]),
  });
});

after(async () => {
  await harness.app.close();
  await closeDatabase(1_000);
});

async function refusalFields(query: string, signedIn: boolean): Promise<readonly string[]> {
  const response = await harness.app.inject({
    method: 'GET',
    url: `/api/v1/hands?${query}`,
    headers: signedIn ? { cookie: harness.cookieFor(TOKEN) } : {},
  });
  assert.equal(response.statusCode, 400, `${query}: ${response.payload}`);
  const body = response.json<{ error: { code: string; fields?: Record<string, string> } }>();
  assert.equal(body.error.code, 'invalid_request', query);
  return Object.keys(body.error.fields ?? {});
}

describe('a refused hand-list cursor is named the way apps/web recognises it', () => {
  it(`names ${SCHEMA_KEY} when the schema refuses it, before any session is asked for`, async () => {
    for (const cursor of ['has%20space', 'a'.repeat(161), 'semi%3Bcolon']) {
      assert.deepEqual(await refusalFields(`cursor=${cursor}`, false), [SCHEMA_KEY], cursor);
    }
  });

  it(`names ${ROUTE_KEY} when the route refuses a cursor it did not mint`, async () => {
    const minted = 'hand_cursoraaaaaaaaaaaaaaa:2026-08-17T14:26:23.974456Z';
    for (const query of [
      'cursor=not-a-cursor',
      `cursor=${encodeURIComponent(`${minted}:no-such-sort:1`)}`,
      // Minted for `recent`, replayed into a keyed ordering.
      `sort=net-high&cursor=${encodeURIComponent(minted)}`,
    ]) {
      assert.deepEqual(await refusalFields(query, true), [ROUTE_KEY], query);
    }
  });
});
