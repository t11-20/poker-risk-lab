/**
 * A refusal answered over the socket is logged like the same refusal over REST. The web client sits
 * only over the socket, so without this the `SeatEntitlementRefused` runbook's grep finds nothing while
 * the alert fires. Frames go through the router `createWsHub` wires, and lines through the shipped
 * logger options, serializers and redaction included.
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { createSecureRandom } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp, registerRoutes } from '../src/app.ts';
import { type AppConfig, type EnvRecord, loadConfig } from '../src/config.ts';
import type { DatabaseHandle } from '../src/db.ts';
import { AppError } from '../src/errors.ts';
import { buildLoggerOptions, CENSOR } from '../src/logging.ts';
import { AppMetrics } from '../src/observability/metrics.ts';
import type { SeatEntitlement } from '../src/rooms/entitlement.ts';
import { RoomRegistry } from '../src/rooms/registry.ts';
import { createManualClock } from '../src/rooms/timers.ts';
import { createWsHub, logRefusal } from '../src/ws/hub.ts';
import type { SocketSink, WsRouter } from '../src/ws/router.ts';
import { fixedSessionStore, seatingOnlyStore } from './helpers/live-room.ts';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const ROOM_ID = 'room_wsrefusal1';
const ADA = 'usr_wsrefusal_ada';
/** The client's own text. It must never reach the log. */
const CLIENT_REQUEST_ID = 'req-client-chosen-7f3a';

function testConfig(overrides: EnvRecord = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:5432/unused',
    PUBLIC_WEB_ORIGIN: ALLOWED_ORIGIN,
    SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
    RATE_LIMIT_MAX: '5000',
    ...overrides,
  });
}

const stubDatabase: DatabaseHandle = {
  ping: () => Promise.resolve({ ok: true }),
  close: () => Promise.resolve(),
};

interface LogRecord {
  readonly level: number;
  readonly msg?: string;
  readonly err?: { readonly type?: string; readonly message?: string };
  readonly [key: string]: unknown;
}

interface Frame {
  readonly type: string;
  readonly requestId?: string | null;
  readonly error?: { readonly code: string; readonly requestId: string };
}

interface Harness {
  readonly router: WsRouter;
  readonly records: () => LogRecord[];
}

const openApps: FastifyInstance[] = [];
after(async () => {
  for (const app of openApps) await app.close();
});

async function harness(entitlement: SeatEntitlement): Promise<Harness> {
  const config = testConfig();
  // `buildLoggerOptions` returns false under NODE_ENV=test, so it is asked as production would be.
  const shipped = buildLoggerOptions({ ...config, isTest: false, logLevel: 'info' });
  assert.ok(typeof shipped === 'object' && shipped !== null, 'the shipped logger options were not an object');
  const captured: LogRecord[] = [];
  const metrics = new AppMetrics();
  const app = await buildApp({
    config,
    database: stubDatabase,
    metrics,
    serverOptions: {
      logger: {
        ...shipped,
        stream: { write: (line: string) => captured.push(JSON.parse(line) as LogRecord) },
      },
    },
  });
  openApps.push(app);
  // A schema-carrying route, so Fastify builds the Ajv instance the frame validator borrows.
  app.get(
    '/api/v1/test-frame-schema-wsrefusal',
    { schema: { querystring: { type: 'object', additionalProperties: false, properties: {} } } },
    async () => ({ ok: true }),
  );

  const registry = new RoomRegistry({
    clock: createManualClock(),
    random: createSecureRandom(),
    store: seatingOnlyStore(),
    metrics,
    entitlement,
  });
  const room = await registry.open({
    record: {
      id: ROOM_ID,
      name: 'Refusal table',
      ownerUserId: ADA,
      config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 2, actionTimeoutSeconds: 30 },
      startingStack: 1_000,
      createdAt: '2026-08-17T12:00:00.000Z',
      closed: false,
    },
  });
  room.addMember({ userId: ADA, displayName: 'Ada', isBot: false, botProfile: null });
  let wired: WsRouter | null = null;
  await registerRoutes(app, [
    createWsHub({
      registry,
      sessionStore: fixedSessionStore(new Map()),
      metrics,
      onRouterReady: (router) => {
        wired = router;
      },
    }),
  ]);
  await app.ready();
  assert.ok(wired !== null, 'the hub never handed over its router');
  // Proves the capture works before any frame, so an empty result below means nothing was logged.
  app.log.info('capture probe');
  assert.equal(captured.at(-1)?.msg, 'capture probe', 'the log capture is not receiving lines');
  return { router: wired, records: () => [...captured] };
}

async function sitOverSocket(test: Harness): Promise<Frame[]> {
  const frames: Frame[] = [];
  const sink: SocketSink = {
    send: (text) => frames.push(JSON.parse(text) as Frame),
    close: () => undefined,
  };
  const connection = test.router.open(sink, { userId: ADA, displayName: 'Ada', sessionId: 'ses_wsrefusal' });
  test.router.handleFrame(
    connection,
    JSON.stringify({ type: 'hello', protocolVersion: 1, roomId: ROOM_ID, clientNonce: 'nonce-wsrefusal' }),
  );
  test.router.handleFrame(connection, JSON.stringify({ type: 'sit', seat: 0, requestId: CLIENT_REQUEST_ID }));
  // The intents are dispatched with `void`, so the answer lands a few microtasks later.
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  return frames;
}

function errorFrame(frames: readonly Frame[]): Frame {
  const errors = frames.filter((frame) => frame.type === 'error');
  assert.equal(errors.length, 1, `expected one error frame, got ${JSON.stringify(frames)}`);
  const [frame] = errors;
  assert.ok(frame?.error !== undefined);
  return frame;
}

const refusalLines = (records: readonly LogRecord[]): LogRecord[] =>
  records.filter((record) => record.wsIntent !== undefined);

describe('a seat refused over the socket', () => {
  it('writes one warn line with the code, the intent, the room and the frame id', async () => {
    const test = await harness({ entitledToSit: () => Promise.resolve(false) });
    const frame = errorFrame(await sitOverSocket(test));
    // Not `invalid_request`, which would mean the frame never reached the seat guard.
    assert.equal(frame.error?.code, 'enrolment_required');

    const records = test.records();
    const lines = records.filter((record) => record.apiErrorCode === 'enrolment_required');
    assert.equal(lines.length, 1, `expected exactly one line, got ${JSON.stringify(lines)}`);
    const [line] = lines;
    assert.ok(line !== undefined);
    assert.equal(line.level, 40, 'REST logs this refusal at warn, so the socket must too');
    assert.equal(line.msg, 'socket intent rejected');
    assert.equal(line.wsIntent, 'sit');
    assert.equal(line.roomId, ROOM_ID);
    assert.equal(line.reqId, frame.error?.requestId, 'the log and the frame must carry the same id');
    assert.equal(line.err?.type, 'AppError');
    // The runbook's grep.
    assert.match(line.err?.message ?? '', /no live enrolment entitles this account/);

    const text = JSON.stringify(line);
    assert.ok(!text.includes(CLIENT_REQUEST_ID), `the client's requestId reached the log: ${text}`);
    assert.ok(
      !text.includes(CENSOR),
      `a field was censored, so the line carries a key it should not: ${text}`,
    );
    assert.ok(!text.includes(ADA), `the learner id reached the log: ${text}`);
  });

  it('still reports an unexpected error through onProblem, not as a refusal', async () => {
    const test = await harness({ entitledToSit: () => Promise.reject(new Error('entitlement read broke')) });
    const frame = errorFrame(await sitOverSocket(test));
    assert.equal(frame.error?.code, 'internal_error');

    const records = test.records();
    assert.deepEqual(refusalLines(records), [], 'a non-AppError is not a refusal');
    const problems = records.filter((record) => record.msg === 'a socket intent failed unexpectedly');
    assert.equal(problems.length, 1, `expected the onProblem line, got ${JSON.stringify(records)}`);
    assert.equal(problems[0]?.level, 40);
    assert.equal(problems[0]?.event, 'socket-intent');
  });
});

describe('a hello refused for a room the caller is not in', () => {
  it('writes one warn line with no room, since the room was never verified', async () => {
    const test = await harness({ entitledToSit: () => Promise.resolve(true) });
    const frames: Frame[] = [];
    const sink: SocketSink = {
      send: (text) => frames.push(JSON.parse(text) as Frame),
      close: () => undefined,
    };
    const connection = test.router.open(sink, {
      userId: 'usr_wsrefusal_stranger',
      displayName: 'Stranger',
      sessionId: 'ses_wsrefusal_stranger',
    });
    test.router.handleFrame(
      connection,
      JSON.stringify({ type: 'hello', protocolVersion: 1, roomId: ROOM_ID, clientNonce: 'nonce-stranger' }),
    );
    for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    const frame = errorFrame(frames);
    assert.equal(frame.error?.code, 'room_not_found_or_not_permitted');

    const lines = refusalLines(test.records());
    assert.equal(lines.length, 1, `expected exactly one line, got ${JSON.stringify(lines)}`);
    const [line] = lines;
    assert.ok(line !== undefined);
    assert.equal(line.level, 40);
    assert.equal(line.wsIntent, 'hello');
    assert.equal(line.roomId, null);
    assert.equal(line.apiErrorCode, 'room_not_found_or_not_permitted');
    assert.equal(line.reqId, frame.error?.requestId);
  });
});

describe('a socket refusal is logged at the level REST gives the same code', () => {
  it('logs a 5xx at error, an expected refusal at warn and a validation failure at info', () => {
    const lines: { level: string; msg: string; code: unknown }[] = [];
    const at =
      (level: string) =>
      (detail: { apiErrorCode: unknown }, msg: string): void => {
        lines.push({ level, msg, code: detail.apiErrorCode });
      };
    const app = {
      log: { error: at('error'), warn: at('warn'), info: at('info') },
    } as unknown as FastifyInstance;
    const refusal = { intent: 'action', roomId: 'room_x', reqId: 'ws-1' } as const;
    for (const code of ['internal_error', 'not_your_turn', 'invalid_request'] as const) {
      logRefusal(app, new AppError(code, { logDetail: 'probe' }), refusal);
    }
    assert.deepEqual(lines, [
      { level: 'error', msg: 'socket intent failed with an unexpected error', code: 'internal_error' },
      { level: 'warn', msg: 'socket intent rejected', code: 'not_your_turn' },
      { level: 'info', msg: 'socket intent failed validation', code: 'invalid_request' },
    ]);
  });
});
