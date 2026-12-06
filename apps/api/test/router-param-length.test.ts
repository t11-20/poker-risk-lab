/**
 * Fastify refuses a path param longer than `maxParamLength` before the schema runs.
 * That cap is a literal on the app built here. `PATTERNS.ID` states the same bound.
 * Raising either one alone fails this test.
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { PATTERNS } from '@prl/contracts';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { type AppConfig, type EnvRecord, loadConfig } from '../src/config.ts';
import type { DatabaseHandle } from '../src/db.ts';

function testConfig(overrides: EnvRecord = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:5432/unused',
    PUBLIC_WEB_ORIGIN: 'http://localhost:3000',
    SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
    ...overrides,
  });
}

/** The stub is never called. Building the app must not open a database. */
function stubDatabase(): DatabaseHandle {
  return {
    ping: async () => ({ ok: true }),
    close: async () => undefined,
  };
}

/** One leading character plus the `{0,N}` tail `PATTERNS.ID` states. */
function lengthBoundStatedBy(pattern: string): number {
  assert.ok(pattern.length > 0, 'PATTERNS.ID is empty');
  const bound = /\{0,(\d+)\}\$$/u.exec(pattern)?.[1];
  assert.ok(bound !== undefined, `${pattern} states no length bound`);
  const tail = Number(bound);
  assert.equal(Number.isInteger(tail), true, bound);
  assert.ok(tail > 0, bound);
  return 1 + tail;
}

describe('the router param cap is the length PATTERNS.ID states', () => {
  let app: FastifyInstance | undefined;

  after(async () => {
    await app?.close();
  });

  it('reads maxParamLength from the built app', async () => {
    const stated = lengthBoundStatedBy(PATTERNS.ID);
    app = await buildApp({ config: testConfig(), database: stubDatabase() });
    const cap = app.initialConfig.routerOptions?.maxParamLength;
    assert.equal(typeof cap, 'number', 'the built app did not set routerOptions.maxParamLength');
    assert.equal(cap, stated);
  });
});
