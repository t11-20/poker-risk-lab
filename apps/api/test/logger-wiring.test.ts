/**
 * The shipped logger options, wired into a real app. `buildLoggerOptions` returns false under
 * NODE_ENV=test, so every other app test runs without the serializers, formatter and redact paths
 * that keep the OIDC code, cookies and names out of the log; this one builds them for development.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { buildApp } from '../src/app.ts';
import { type AppConfig, loadConfig } from '../src/config.ts';
import { AppError } from '../src/errors.ts';
import { buildLoggerOptions } from '../src/logging.ts';
import { sessionCookieName } from '../src/plugins/security.ts';
import { stubDatabase } from './helpers/hands-app.ts';

const MARKERS = {
  code: 'MARKERoidcCODE',
  state: 'MARKERoidcSTATE',
  cookie: 'MARKERsessionCOOKIE',
  csrf: 'MARKERcsrfTOKEN',
  displayName: 'MARKERdisplayNAME',
} as const;

const CALLBACK = '/api/v1/auth/oidc/callback';
const NAMES_ROUTE = '/api/v1/logger-wiring/names';
const FAILING_ROUTE = '/api/v1/logger-wiring/fails';
// observability.md documents the request line as exactly these keys.
const REQUEST_KEYS = ['clientKey', 'method', 'path', 'queryKeys', 'routePattern'];

function developmentConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: 'development',
    DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:5432/unused',
    PUBLIC_WEB_ORIGIN: 'http://localhost:3000',
    SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
    LOG_LEVEL: 'info',
  });
}

type LoggerOptions = Exclude<NonNullable<FastifyServerOptions['logger']>, boolean>;
type Line = Record<string, unknown> & { msg?: string; req?: Record<string, unknown> };

function shippedOptions(config: AppConfig): LoggerOptions {
  const options = buildLoggerOptions(config);
  assert.equal(typeof options, 'object', 'the development logger is off, so there is nothing to test');
  return options as LoggerOptions;
}

/** Builds the app as `buildApp` would, but with a stream that keeps every line it is given. */
async function runRequests(options: LoggerOptions): Promise<{ raw: string[]; lines: Line[] }> {
  const config = developmentConfig();
  const raw: string[] = [];
  const app: FastifyInstance = await buildApp({
    config,
    database: stubDatabase,
    serverOptions: { logger: { ...options, stream: { write: (line: string) => raw.push(line) } } },
  });
  try {
    app.get(NAMES_ROUTE, (request, reply) => {
      // Two levels deep, below pino's one-level `*.displayName` path, so only the scrub can catch it.
      request.log.info({ learner: { profile: { displayName: MARKERS.displayName } } }, 'named a learner');
      // A handler that logs its headers, so the cookie and CSRF markers have a way into the log.
      request.log.info({ headers: request.headers }, 'saw headers');
      void reply.send({ ok: true });
    });
    // A GET, so the CSRF check passes and the route's own error is the one logged.
    app.get(FAILING_ROUTE, () => {
      throw new AppError('not_authenticated');
    });
    await app.ready();
    await app.inject({
      method: 'GET',
      url: `${CALLBACK}?code=${MARKERS.code}&state=${MARKERS.state}`,
      headers: {
        cookie: `${sessionCookieName(config)}=${MARKERS.cookie}`,
        'x-csrf-token': MARKERS.csrf,
      },
    });
    await app.inject({
      method: 'GET',
      url: NAMES_ROUTE,
      headers: {
        cookie: `${sessionCookieName(config)}=${MARKERS.cookie}`,
        'x-csrf-token': MARKERS.csrf,
      },
    });
    await app.inject({ method: 'GET', url: FAILING_ROUTE });
  } finally {
    await app.close();
  }
  return { raw, lines: raw.map((line) => JSON.parse(line) as Line) };
}

/** Matches Fastify's default `url` too, so a dropped serializer fails on the keys, not on the lookup. */
function incomingRequestFor(lines: Line[], path: string): Line | undefined {
  return lines.find(
    (line) =>
      line.msg === 'incoming request' &&
      String(line.req?.['path'] ?? line.req?.['url'] ?? '').split('?')[0] === path,
  );
}

describe('the shipped logger options, wired into a real app', () => {
  it('writes no marker into any line, and the request line has exactly the documented keys', async () => {
    const { raw, lines } = await runRequests(shippedOptions(developmentConfig()));

    const callback = incomingRequestFor(lines, CALLBACK);
    assert.ok(callback !== undefined, `no incoming-request line for the callback:\n${raw.join('')}`);
    const req = callback.req ?? {};
    assert.deepEqual(Object.keys(req).sort(), REQUEST_KEYS);
    assert.equal(req['method'], 'GET');
    assert.deepEqual(req['queryKeys'], ['code', 'state']);
    assert.ok(req['routePattern'] === null || typeof req['routePattern'] === 'string');
    assert.match(String(req['clientKey']), /^[0-9a-f]+$/);
    for (const msg of ['named a learner', 'saw headers']) {
      assert.ok(
        lines.some((line) => line.msg === msg),
        `the "${msg}" line never arrived`,
      );
    }

    for (const line of raw) {
      for (const [name, marker] of Object.entries(MARKERS)) {
        assert.equal(line.includes(marker), false, `the ${name} marker reached the log: ${line}`);
      }
      assert.equal(line.includes('127.0.0.1'), false, `the raw address reached the log: ${line}`);
    }
  });

  it('a failure line carries the route and its error code, and the status is only on the completion line', async () => {
    // docs/production/runbooks/account-deletion-failure.md greps on exactly this shape.
    const { lines } = await runRequests(shippedOptions(developmentConfig()));
    const failure = lines.find((line) => line['routePattern'] === FAILING_ROUTE);
    assert.ok(failure !== undefined, 'the failure line was not found');
    assert.equal(failure['apiErrorCode'], 'not_authenticated');
    assert.equal(Object.hasOwn(failure, 'statusCode'), false);
    const incoming = incomingRequestFor(lines, FAILING_ROUTE);
    assert.ok(incoming !== undefined, 'the incoming-request line was not found');
    const completed = lines.find(
      (line) => line.msg === 'request completed' && line['reqId'] === incoming['reqId'],
    );
    assert.ok(completed !== undefined, 'the request-completed line was not found');
    assert.deepEqual(completed['res'], { statusCode: 401 });
    assert.equal(JSON.stringify(completed).includes('routePattern'), false);
  });

  it('the markers are live: without the req serializer, the scrub and the redact paths, they reach the log', async () => {
    // A probe that could never leak proves nothing about the options that stop it.
    const shipped = shippedOptions(developmentConfig());
    const {
      serializers,
      formatters: _formatters,
      redact: _redact,
      ...rest
    } = shipped as LoggerOptions & {
      serializers: Record<string, unknown>;
      formatters: unknown;
      redact: unknown;
    };
    const { req: _req, ...otherSerializers } = serializers;
    const { raw } = await runRequests({ ...rest, serializers: otherSerializers } as LoggerOptions);
    const text = raw.join('');
    for (const [name, marker] of Object.entries(MARKERS)) {
      assert.ok(text.includes(marker), `with the defences removed the ${name} marker still did not appear`);
    }
  });
});
