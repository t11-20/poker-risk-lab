/**
 * Shared-pool lifecycle covering close/restart, crash, the warmup's CPU deadline, and `/ready` staying
 * 503 until every thread has built the strength table. `calc.test.ts` covers sharding, the queue
 * bound and the deadline.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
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
  stopCalculationThreads,
  type WarmupProgress,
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

function warmupFixture(mode: 'spin' | 'silent' | 'starved' | 'trickle' | 'unbuilt'): URL {
  return new URL(`./helpers/warmup-${mode}-worker.mjs`, import.meta.url);
}

/**
 * A thread blocked opening a FIFO with no writer. Node answers `cpuUsage()` on the thread itself, so
 * this one never answers, and `terminate()` cannot stop it until `release` opens the other end.
 */
function blockedThreadFixture(): { readonly workerUrl: URL; readonly release: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'prl-warmup-fifo-'));
  const pipe = join(dir, 'pipe');
  execFileSync('mkfifo', [pipe]);
  const entry = join(dir, 'blocked-worker.mjs');
  writeFileSync(
    entry,
    "import { readFileSync } from 'node:fs';\n" +
      "import { parentPort } from 'node:worker_threads';\n" +
      `parentPort.on('message', () => { readFileSync(${JSON.stringify(pipe)}); });\n`,
  );
  const release = (): void => {
    try {
      closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch (error) {
      // ENXIO: no thread is waiting on the pipe, so there is nothing to release.
      if ((error as NodeJS.ErrnoException).code !== 'ENXIO') throw error;
    }
    rmSync(dir, { recursive: true, force: true });
  };
  return { workerUrl: pathToFileURL(entry), release };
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
    const progress: WarmupProgress[] = [];
    try {
      await pool.warm(
        { cpuMs: 1_500, checkIntervalMs: 500, minProgressMs: 5 },
        { onProgress: (report) => progress.push(report) },
      );
      const elapsed = performance.now() - started;
      assert.ok(
        elapsed > 1_500,
        `the fixture must outlast the budget in wall time; took ${Math.round(elapsed)} ms`,
      );
      assert.equal(pool.stats().timedOut, 0);
      assert.equal(pool.stats().workers, 2, 'a slow warmup must keep its threads');
      // A slow boot must be visible in the log while it is slow, not only once it ends.
      assert.ok(progress.length >= 2, `expected progress from each check; got ${progress.length}`);
      for (const report of progress) {
        assert.ok(report.cpuMs > 0 && report.cpuMs <= 1_500, `cpuMs out of range: ${report.cpuMs}`);
        // Timers may fire a few ms early against `performance.now()`.
        assert.ok(report.elapsedMs >= 450, `elapsedMs before the first check: ${report.elapsedMs}`);
      }
    } finally {
      await pool.close();
    }
  });

  it('keeps checking when the progress hook throws', async () => {
    const pool = new WorkerPool({ size: 1, timeoutMs: 1_000, workerUrl: warmupFixture('starved') });
    let calls = 0;
    try {
      await pool.warm(
        { cpuMs: 1_500, checkIntervalMs: 500, minProgressMs: 5, wallMs: 60_000 },
        {
          onProgress: () => {
            calls += 1;
            throw new Error('a logger failed');
          },
        },
      );
      assert.ok(calls >= 2, `a throwing hook must not stop the checks; it was called ${calls} time(s)`);
      assert.equal(pool.stats().timedOut, 0);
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
  it('fails a thread blocked in a native call, which never answers a CPU check', async () => {
    const blocked = blockedThreadFixture();
    const pool = new WorkerPool({ size: 1, timeoutMs: 1_000, workerUrl: blocked.workerUrl });
    const started = performance.now();
    try {
      await assert.rejects(
        () => settlesWithin(pool.warm({ cpuMs: 15_000, checkIntervalMs: 200, minProgressMs: 5 }), 10_000),
        rejectsAsTimeout(/\(warmup\) did not report its CPU time within 200 ms, so it is blocked/),
      );
      const elapsed = performance.now() - started;
      assert.ok(
        elapsed < 2_000,
        `a thread that cannot answer must be caught within a few checks; took ${Math.round(elapsed)} ms`,
      );
    } finally {
      // Before `close`, which waits for a thread that only a writer on the pipe can unblock.
      blocked.release();
      await settlesWithin(pool.close(), 5_000);
    }
  });

  it('counts a terminated thread that cannot stop, so an exit need not wait on it for ever', async () => {
    const blocked = blockedThreadFixture();
    const pool = new WorkerPool({ size: 1, timeoutMs: 1_000, workerUrl: blocked.workerUrl });
    try {
      // The rejection is the proof the thread is blocked, and `discard` has already let go of it.
      await assert.rejects(
        () => settlesWithin(pool.warm({ cpuMs: 15_000, checkIntervalMs: 200, minProgressMs: 5 }), 10_000),
        rejectsAsTimeout(/did not report its CPU time/),
      );
      assert.equal(pool.stats().workers, 0, 'the pool must no longer hold the blocked thread');
      const started = performance.now();
      assert.equal(await stopCalculationThreads(300), 1, 'the blocked thread must still count as running');
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 1_000, `the wait must be bounded; took ${Math.round(elapsed)} ms`);
    } finally {
      blocked.release();
    }
    assert.equal(await stopCalculationThreads(5_000), 0, 'a released thread must stop and be forgotten');
    await settlesWithin(pool.close(), 5_000);
  });

  it('fails a thread that keeps gaining CPU but never finishes, at the wall-clock backstop', async () => {
    const pool = new WorkerPool({ size: 1, timeoutMs: 1_000, workerUrl: warmupFixture('trickle') });
    const started = performance.now();
    try {
      await assert.rejects(
        () =>
          settlesWithin(
            pool.warm({ cpuMs: 60_000, checkIntervalMs: 500, minProgressMs: 5, wallMs: 1_500 }),
            10_000,
          ),
        rejectsAsTimeout(/\(warmup\) was still running after 1500 ms of wall time/),
      );
      const elapsed = performance.now() - started;
      assert.ok(elapsed >= 1_450, `the backstop fired early, after ${Math.round(elapsed)} ms`);
      assert.equal(pool.stats().workers, 0, 'the thread must be terminated');
    } finally {
      await pool.close();
    }
  });
});

describe('warmup gates /ready on every thread having built the strength table', () => {
  // A cold first Coach takes 57-63 ms here against 8 ms warm, too close to assert. What warmup buys is
  // that a thread which cannot start or load the table fails boot, not a learner's first request.
  it('answers 503 with the workers check while the threads are starting', async () => {
    await closeSharedPool();
    const app = await calcApp();
    try {
      assert.deepEqual(sharedPoolReadiness(), { required: false, ok: true });
      const before = await app.inject({ method: 'GET', url: '/api/v1/ready' });
      assert.equal(before.statusCode, 200);
      assert.deepEqual(before.json(), { status: 'ready', checks: { database: { ok: true } } });

      let settled = false;
      const warming = beginSharedPoolWarmup(app.appConfig).finally(() => {
        settled = true;
      });
      assert.deepEqual(sharedPoolReadiness(), {
        required: true,
        ok: false,
        detail: 'calculation workers are still starting',
      });
      // Starting a thread and loading the maths took about 45 ms here; this probe needs none of it.
      const probing = await app.inject({ method: 'GET', url: '/api/v1/ready' });
      assert.equal(
        probing.statusCode,
        503,
        `/ready must refuse while warmup is pending (warmup had ${settled ? '' : 'not '}settled)`,
      );
      assert.deepEqual(probing.json(), {
        status: 'degraded',
        checks: {
          database: { ok: true },
          workers: { ok: false, detail: 'calculation workers are still starting' },
        },
      });

      await warming;
      const ready = await app.inject({ method: 'GET', url: '/api/v1/ready' });
      assert.equal(ready.statusCode, 200);
    } finally {
      await app.close();
      await closeSharedPool();
    }
  });

  it('refuses a warmup reply that does not report building the table', async () => {
    const pool = new WorkerPool({ size: 1, timeoutMs: 1_000, workerUrl: warmupFixture('unbuilt') });
    try {
      await assert.rejects(
        () => settlesWithin(pool.warm(), 10_000),
        (error: unknown) => {
          assert.ok(isAppError(error), `expected an AppError, got ${String(error)}`);
          assert.equal(error.code, 'internal_error');
          return true;
        },
      );
      assert.equal(pool.stats().workers, 1, 'the thread answered, so it is kept');
      assert.equal(pool.stats().warmed, 0, 'a thread that did not build the table is not warmed');
    } finally {
      await pool.close();
    }
  });

  it('turns ready only once every slot has a thread that built the table', async () => {
    await closeSharedPool();
    const app = await calcApp();
    try {
      const size = app.appConfig.monteCarloWorkers;
      assert.equal(size, 2, 'the fixture configures two threads');
      await beginSharedPoolWarmup(app.appConfig);
      assert.deepEqual(sharedPoolReadiness(), { required: true, ok: true });
      const ready = await app.inject({ method: 'GET', url: '/api/v1/ready' });
      assert.deepEqual(ready.json(), {
        status: 'ready',
        checks: { database: { ok: true }, workers: { ok: true } },
      });

      const pool = getSharedPool(app.appConfig);
      const warmed = pool.stats();
      assert.equal(warmed.workers, size, 'warmup must start a thread for every slot');
      assert.equal(warmed.warmed, size, 'every thread must have reported building the table');

      const report = await pool.runCoach(topPercentCoach(), 8_000);
      assert.ok(report.candidates.length > 0, 'the first Coach after ready must actually analyse');
      assert.equal(pool.stats().workers, size, 'the first Coach must run on a warmed thread');
    } finally {
      await app.close();
      await closeSharedPool();
    }
  });
});
