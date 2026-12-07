/**
 * Fastify refuses a path param longer than `maxParamLength` before the schema runs.
 * That cap is a literal on the app built here. `PATTERNS.ID` states the same bound.
 * Raising either one alone fails this test.
 *
 * The same router refuses a malformed URL and an overlong param before any `onRequest`
 * hook runs — too early for the request-id echo, the security headers or the error
 * handler. `frameworkErrors` routes both through `errors.ts`; this file pins the
 * envelope, the headers and the log line that result.
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { ERROR_MESSAGES, PATTERNS } from '@prl/contracts';
import type { FastifyInstance } from 'fastify';
import { buildApp, registerRoutes } from '../src/app.ts';
import { type AppConfig, type EnvRecord, loadConfig } from '../src/config.ts';
import type { DatabaseHandle } from '../src/db.ts';
import { buildLoggerOptions } from '../src/logging.ts';
import contentRoutes from '../src/routes/content.ts';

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

describe('router-level refusals', () => {
  it('answers a malformed URL with the API error envelope and security headers', async (t) => {
    const app = await buildApp({ config: testConfig(), database: stubDatabase() });
    t.after(() => app.close());
    const forged = 'request-id-the-caller-chose';
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/%',
      headers: { 'request-id': forged, 'x-request-id': forged },
    });

    assert.equal(response.statusCode, 400);
    const requestId = response.headers['x-request-id'];
    assert.ok(typeof requestId === 'string');
    assert.match(requestId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);
    assert.deepEqual(response.json(), {
      error: { code: 'invalid_request', message: ERROR_MESSAGES.invalid_request, requestId },
    });

    assert.match(String(response.headers['content-type']), /application\/json/u);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');

    const hooked = await app.inject({ method: 'GET', url: '/api/v1/health' });
    assert.ok(hooked.headers['content-security-policy']);
    assert.equal(
      response.headers['content-security-policy'],
      hooked.headers['content-security-policy'],
      'the pre-hook refusal carries a different CSP than a hooked response',
    );
  });

  it('answers with content_not_found for overlong and unknown ids', async (t) => {
    const app = await buildApp({ config: testConfig(), database: stubDatabase() });
    t.after(() => app.close());
    await registerRoutes(app, [contentRoutes]);

    const overlong = 'a'.repeat(lengthBoundStatedBy(PATTERNS.ID) + 1);
    for (const url of [
      `/api/v1/content/lessons/${overlong}`,
      '/api/v1/content/lessons/no-such-lesson',
      `/api/v1/${overlong}`,
    ]) {
      const response = await app.inject({ method: 'GET', url });
      assert.equal(response.statusCode, 404, url);
      const requestId = response.headers['x-request-id'];
      assert.ok(typeof requestId === 'string', url);
      assert.deepEqual(response.json(), {
        error: { code: 'content_not_found', message: ERROR_MESSAGES.content_not_found, requestId },
      });
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(response.headers['x-content-type-options'], 'nosniff');
    }
  });

  it('logs the router refusal without the raw error', async (t) => {
    const config = testConfig({ NODE_ENV: 'development', LOG_LEVEL: 'info' });
    const options = buildLoggerOptions(config);
    assert.ok(typeof options === 'object', 'the development logger is off, so there is nothing to test');
    const raw: string[] = [];
    const app = await buildApp({
      config,
      database: stubDatabase(),
      serverOptions: {
        logger: {
          ...options,
          stream: { write: (line: string) => raw.push(line) },
        },
      },
    });
    t.after(() => app.close());

    const response = await app.inject({ method: 'GET', url: '/api/v1/%' });
    assert.equal(response.statusCode, 400);

    const lines = raw.map((line) => JSON.parse(line) as Record<string, unknown>);
    const refusal = lines.find((line) => line['apiErrorCode'] === 'invalid_request');
    assert.ok(refusal !== undefined, `no refusal line was written:\n${raw.join('')}`);
    assert.equal(refusal['frameworkCode'], 'FST_ERR_BAD_URL');
    assert.equal(Object.hasOwn(refusal, 'err'), false, 'the raw error reached the log');
    assert.equal(
      raw.join('').includes('is not a valid url component'),
      false,
      'the framework message reached the log',
    );
  });
});
