/**
 * Shared-pool lifecycle covering close/restart, crash, the warmup's CPU deadline, and `/ready` staying
 * 503 until the threads have built their strength table. `calc.test.ts` covers sharding, the queue
 * bound and the deadline.
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { parseCards } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp, registerRoutes } from '../src/app.ts';
import { type AppConfig, type EnvRecord, loadConfig } from '../src/config.ts';
import type { DatabaseHandle } from '../src/db.ts';
import { isAppError } from '../src/errors.ts';
import calcRoutes from '../src/routes/calc.ts';
import type { CoachTask, WireSpec } from '../src/workers/equity-worker.ts';
import {
  beginSharedPoolWarmup,
  closeSharedPool,
  getSharedPool,
  peekSharedPool,
  sharedPoolReadiness,
  WorkerPool,
} from '../src/workers/pool.ts';

const ALLOWED_ORIGIN = 'http://localhost:3000';

function testConfig(overrides: EnvRecord = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://poker:poker@127.0.0.1:5432/poker_risk_lab',
    PUBLIC_WEB_ORIGIN: ALLOWED_ORIGIN,
    SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
    RATE_LIMIT_MAX: '5000',
    RATE_LIMIT_EXPENSIVE_MAX: '5000',
    MONTE_CARLO_WORKERS: '2',
    ...overrides,
  });
}

function stubDatabase(): DatabaseHandle {
  return { ping: async () => ({ ok: true }), close: async () => undefined };
}

function flopSpec(): WireSpec {
  return {
    heroLabel: 'you',
    heroCards: parseCards('AhKh'),
    board: parseCards('Qh7h2c'),
    opponents: [{ kind: 'notation', label: 'them', notation: 'QQ+' }],
  };
}

function topPercentCoach(): CoachTask {
  return {
    kind: 'coach',
    spec: {
      heroLabel: 'you',
      heroCards: parseCards('AhKh'),
      board: [],
      opponents: [{ kind: 'topPercent', label: 'the field', percent: 40 }],
    },
    street: 'preflop',
    pot: 30,
    contestablePot: 30,
    toCall: 20,
    heroCommittedThisStreet: 10,
    heroStack: 1_000,
    opponentStacks: [{ behind: 1_000, committedThisStreet: 30 }],
    bigBlind: 10,
    legalActions: ['fold', 'call', 'raise'],
    samples: 2_000,
    seed: 7,
  };
}

async function calcApp(): Promise<FastifyInstance> {
  const app = await buildApp({ config: testConfig(), database: stubDatabase() });
  app.get('/api/v1/test-csrf', async (_request, reply) => ({ token: reply.generateCsrf() }));
  await registerRoutes(app, [calcRoutes]);
  return app;
}

after(async () => {
  await closeSharedPool();
});

describe('the shared pool is replaced after close, never reused closed', () => {
  it('getSharedPool after closeSharedPool is a new, usable pool', async () => {
    const config = testConfig();
    const first = getSharedPool(config);
    const before = await first.runEquity({
      spec: flopSpec(),
      method: 'exact',
      samples: 0,
      shards: 1,
      seed: 1,
    });
    assert.equal(before.method, 'exact-enumeration');

    await closeSharedPool();
    assert.equal(first.stats().closed, true);
    assert.equal(first.stats().workers, 0);
    assert.equal(peekSharedPool(), null);

    const second = getSharedPool(config);
    assert.notEqual(second, first, 'the memo must not return the closed leftover');
    assert.equal(second.stats().closed, false);
    const afterClose = await second.runEquity({
      spec: flopSpec(),
      method: 'exact',
      samples: 0,
      shards: 1,
      seed: 1,
    });
    assert.equal(afterClose.method, 'exact-enumeration');
    await closeSharedPool();
  });

  it('getSharedPool drops a leftover that was closed without closeSharedPool', async () => {
    const config = testConfig();
    const leaked = getSharedPool(config);
    await leaked.close();
    assert.equal(leaked.stats().closed, true);

    const replacement = getSharedPool(config);
    assert.notEqual(replacement, leaked);
    assert.equal(replacement.stats().closed, false);
    const result = await replacement.runEquity({
      spec: flopSpec(),
      method: 'exact',
      samples: 0,
      shards: 1,
      seed: 1,
    });
    assert.equal(result.method, 'exact-enumeration');
    await closeSharedPool();
  });
});

describe('a worker that dies mid-task', () => {
  it('surfaces a typed error and does not hang', async () => {
    const pool = new WorkerPool({
      size: 1,
      timeoutMs: 5_000,
      workerUrl: new URL('./helpers/crashing-worker.mjs', import.meta.url),
    });
    const started = performance.now();
    try {
      await assert.rejects(
        () =>
          pool.runEquity({
            spec: flopSpec(),
            method: 'monte-carlo',
            samples: 1_000,
            shards: 1,
            seed: 1,
          }),
        (error: unknown) => {
          assert.ok(isAppError(error), `expected an AppError, got ${String(error)}`);
          assert.equal(error.code, 'internal_error');
          return true;
        },
      );
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 4_000, `a crash must not sit on the deadline; took ${Math.round(elapsed)} ms`);
      assert.equal(pool.stats().workers, 0, 'the dead thread must be dropped');
      assert.ok(pool.stats().failed >= 1);
    } finally {
      await pool.close();
      assert.equal(pool.stats().workers, 0);
    }
  });
});

function warmupFixture(mode: 'spin' | 'silent' | 'starved'): URL {
  return new URL(`./helpers/warmup-${mode}-worker.mjs`, import.meta.url);
}

/** A guard that stopped working would leave the warmup pending for ever, so it must fail, not hang. */
function settlesWithin<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`warmup still pending after ${ms} ms`)), ms);
  });
  return Promise.race([promise, pending]).finally(() => clearTimeout(timer));
}

function rejectsAsTimeout(pattern: RegExp): (error: unknown) => true {
  return (error) => {
    assert.ok(isAppError(error), `expected an AppError, got ${String(error)}`);
    assert.equal(error.code, 'computation_timeout');
    assert.match(error.message, pattern);
    return true;
  };
}

describe('warmup is bounded by CPU spent, not by wall time', () => {
  it('waits out a thread that is slow only because the machine is busy', async () => {
    const pool = new WorkerPool({ size: 2, timeoutMs: 1_000, workerUrl: warmupFixture('starved') });
    const started = performance.now();
    try {
      await pool.warm({ cpuMs: 1_500, checkIntervalMs: 500, minProgressMs: 5 });
      const elapsed = performance.now() - started;
      assert.ok(
        elapsed > 1_500,
        `the fixture must outlast the budget in wall time; took ${Math.round(elapsed)} ms`,
      );
      assert.equal(pool.stats().timedOut, 0);
      assert.equal(pool.stats().workers, 2, 'a slow warmup must keep its threads');
    } finally {
      await pool.close();
    }
  });

  it('charges a reused thread only for the CPU of this warmup', async () => {
    const pool = new WorkerPool({ size: 1, timeoutMs: 1_000, workerUrl: warmupFixture('starved') });
    try {
      // Each warmup uses at most 0.5 s of CPU, so two on one thread exceed 0.8 s together.
      await pool.warm({ cpuMs: 800, checkIntervalMs: 500, minProgressMs: 5 });
      await pool.warm({ cpuMs: 800, checkIntervalMs: 500, minProgressMs: 5 });
      assert.equal(pool.stats().timedOut, 0);
    } finally {
      await pool.close();
    }
  });

  it('fails a thread that spins past its CPU budget', async () => {
    const pool = new WorkerPool({ size: 1, timeoutMs: 1_000, workerUrl: warmupFixture('spin') });
    try {
      await assert.rejects(
        () => settlesWithin(pool.warm({ cpuMs: 300, checkIntervalMs: 200, minProgressMs: 2 }), 20_000),
        rejectsAsTimeout(/\(warmup\) used \d+ ms of CPU, over its 300 ms budget/),
      );
      assert.equal(pool.stats().workers, 0, 'the spinning thread must be terminated');
    } finally {
      await pool.close();
    }
  });

  it('fails a thread that never answers and uses no CPU', async () => {
    const pool = new WorkerPool({ size: 1, timeoutMs: 1_000, workerUrl: warmupFixture('silent') });
    const started = performance.now();
    try {
      await assert.rejects(
        () => settlesWithin(pool.warm({ cpuMs: 15_000, checkIntervalMs: 200, minProgressMs: 5 }), 20_000),
        rejectsAsTimeout(/\(warmup\) gained \d+ ms of CPU in 200 ms, so it is blocked/),
      );
      const elapsed = performance.now() - started;
      assert.ok(
        elapsed < 5_000,
        `a blocked thread must be caught within a few checks; took ${Math.round(elapsed)} ms`,
      );
      assert.equal(pool.stats().workers, 0, 'the blocked thread must be terminated');
    } finally {
      await pool.close();
    }
  });
});

describe('pre-warm gates /ready and makes the first Coach warm', () => {
  it('keeps /ready 503 until workers are usable, then a top:40 Coach is not the cold path', async () => {
    await closeSharedPool();
    const app = await calcApp();
    try {
      assert.deepEqual(sharedPoolReadiness(), { required: false, ok: true });
      const before = await app.inject({ method: 'GET', url: '/api/v1/ready' });
      assert.equal(before.statusCode, 200);
      assert.deepEqual(before.json(), { status: 'ready', checks: { database: { ok: true } } });

      const warming = beginSharedPoolWarmup(app.appConfig);
      const during = sharedPoolReadiness();
      assert.equal(during.required, true);
      assert.equal(during.ok, false);

      const probing = await app.inject({ method: 'GET', url: '/api/v1/ready' });
      // Warmup is ~3s. A machine that finishes first still gets the body shape asserted.
      if (probing.statusCode === 503) {
        const body = probing.json() as {
          status: string;
          checks: { workers?: { ok: boolean; detail?: string } };
        };
        assert.equal(body.status, 'degraded');
        assert.equal(body.checks.workers?.ok, false);
        assert.match(body.checks.workers?.detail ?? '', /still starting/);
      }

      await warming;
      assert.deepEqual(sharedPoolReadiness(), { required: true, ok: true });
      const ready = await app.inject({ method: 'GET', url: '/api/v1/ready' });
      assert.equal(ready.statusCode, 200);
      assert.deepEqual(ready.json(), {
        status: 'ready',
        checks: { database: { ok: true }, workers: { ok: true } },
      });

      const pool = getSharedPool(app.appConfig);
      assert.ok(pool.stats().workers >= 1, 'warmup must have spawned threads');

      const started = performance.now();
      const report = await pool.runCoach(topPercentCoach(), 8_000);
      const elapsed = performance.now() - started;
      assert.ok(report.candidates.length > 0, 'the first Coach after ready must actually analyse');
      // A cold first request took ~3.0-3.4s here. 2.5s is under cold and leaves room for loaded CI.
      assert.ok(
        elapsed < 2_500,
        `first Coach after /ready took ${elapsed.toFixed(0)}ms; warmup did not keep the cold ~3s path off the first request`,
      );
    } finally {
      await app.close();
      await closeSharedPool();
    }
  });
});
