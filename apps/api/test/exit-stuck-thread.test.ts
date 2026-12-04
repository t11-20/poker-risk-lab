/**
 * A calculation thread blocked in a native call never stops, and `process.exit()` waits for it, so the
 * API hung at its exits with only an outside SIGKILL to end it. These run the real `src/server.ts` with
 * its threads swapped for ones that block on a FIFO, by a preload rather than a hook in the product.
 * Each measures from the log line that starts the exit, because detecting a blocked warmup takes 5-10 s.
 */

import assert from 'node:assert/strict';
import { type ChildProcessByStdio, execFileSync, spawn } from 'node:child_process';
import { closeSync, constants, mkdtempSync, openSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Readable } from 'node:stream';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(API_DIR, '..', '..');
const ENTRY = join(API_DIR, 'src', 'server.ts');
const STUCK_PRELOAD = join(API_DIR, 'test', 'helpers', 'stuck-thread-preload.mjs');
const CRASH_PRELOAD = join(API_DIR, 'test', 'helpers', 'crash-on-signal-preload.mjs');
const UNSTARTABLE_WATCHDOG_PRELOAD = join(API_DIR, 'test', 'helpers', 'unstartable-watchdog-preload.mjs');
const WEB_ORIGIN = 'http://localhost:3000';

/** The server waits 1 s for its threads; the rest is headroom for a busy machine. */
const EXIT_BOUND_MS = 5_000;

/** A crash watchdog holds the server's stderr, so a lingering one shows as output that stays open. */
const CLOSE_AFTER_EXIT_BOUND_MS = 500;

/** A blocked warmup is caught at its first CPU check (5 s) plus that check's wait (5 s). */
const BOOT_BACKSTOP_MS = 120_000;

const STUCK_LINE = /"level":60,[^\n]*a calculation thread is stuck in a native call and cannot be stopped/;

type PipedChild = ChildProcessByStdio<null, Readable, Readable>;

interface Exit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly afterLineMs: number;
  readonly closeAfterExitMs: number;
}

const cleanups: (() => void)[] = [];

after(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close();
        reject(new Error('could not obtain an ephemeral port'));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

/** The FIFO's write end is opened on cleanup so a thread of a killed child can never stay blocked. */
function stuckFifo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'prl-exit-fifo-'));
  const fifo = join(dir, 'pipe');
  execFileSync('mkfifo', [fifo]);
  cleanups.push(() => {
    try {
      closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch (error) {
      // ENXIO: nothing is reading the FIFO any more, so nothing is blocked on it.
      if ((error as NodeJS.ErrnoException).code !== 'ENXIO') throw error;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return fifo;
}

interface Started {
  readonly child: PipedChild;
  readonly output: () => string;
  /** Resolves when `line` is logged, then with the exit measured from that moment. */
  readonly exitAfter: (line: RegExp) => Promise<Exit>;
}

function start(port: number, env: Readonly<Record<string, string>>, preloads: readonly string[]): Started {
  const child = spawn(
    process.execPath,
    ['--env-file-if-exists=.env', ...preloads.flatMap((preload) => ['--import', preload]), ENTRY],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        LOG_LEVEL: 'info',
        HOST: '127.0.0.1',
        PORT: String(port),
        PUBLIC_WEB_ORIGIN: WEB_ORIGIN,
        MONTE_CARLO_WORKERS: '1',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  cleanups.push(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  let text = '';
  const listeners = new Set<() => void>();
  const collect = (chunk: Buffer): void => {
    text += chunk.toString('utf8');
    for (const listener of listeners) listener();
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; at: number }>(
    (resolve) => {
      child.on('exit', (code, signal) => resolve({ code, signal, at: performance.now() }));
    },
  );
  // `exit` can arrive before the last of the output, which is the line these tests are about.
  const drained = new Promise<number>((resolve) => {
    child.on('close', () => resolve(performance.now()));
  });

  const exitAfter = async (line: RegExp): Promise<Exit> => {
    const lineAt = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`no ${String(line)} within ${BOOT_BACKSTOP_MS / 1_000}s. Output:\n${text}`));
      }, BOOT_BACKSTOP_MS);
      const check = (): void => {
        if (!line.test(text)) return;
        clearTimeout(timer);
        listeners.delete(check);
        resolve(performance.now());
      };
      listeners.add(check);
      check();
      void drained.then(() => {
        check();
        clearTimeout(timer);
        reject(new Error(`the server ended without logging ${String(line)}. Output:\n${text}`));
      });
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<'still running'>((resolve) => {
      timer = setTimeout(() => resolve('still running'), EXIT_BOUND_MS);
    });
    const result = await Promise.race([exited, bound]);
    clearTimeout(timer);
    assert.notEqual(
      result,
      'still running',
      `the process was still running ${EXIT_BOUND_MS} ms after ${String(line)}. Output:\n${text}`,
    );
    const exit = result as Awaited<typeof exited>;
    const closedAt = await Promise.race([
      drained,
      new Promise<'open'>((resolve) => {
        timer = setTimeout(() => resolve('open'), EXIT_BOUND_MS);
      }),
    ]);
    clearTimeout(timer);
    assert.notEqual(
      closedAt,
      'open',
      `output stayed open ${EXIT_BOUND_MS} ms after the exit. Output:\n${text}`,
    );
    return {
      code: exit.code,
      signal: exit.signal,
      afterLineMs: exit.at - lineAt,
      closeAfterExitMs: (closedAt as number) - exit.at,
    };
  };

  return { child, output: () => text, exitAfter };
}

async function waitUntilReady(server: Started, port: number): Promise<void> {
  const deadline = performance.now() + BOOT_BACKSTOP_MS;
  while (performance.now() < deadline) {
    if (server.child.exitCode !== null || server.child.signalCode !== null) {
      throw new Error(`the server ended before it was ready. Output:\n${server.output()}`);
    }
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/ready`).catch(() => null);
    if (response?.status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`the server did not become ready within ${BOOT_BACKSTOP_MS / 1_000}s`);
}

async function csrfCredentials(port: number): Promise<{ readonly cookie: string; readonly token: string }> {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/session`, {
    headers: { origin: WEB_ORIGIN, accept: 'application/json' },
  });
  assert.equal(response.status, 200, 'the session probe must succeed');
  const token = ((await response.json()) as { csrfToken?: unknown }).csrfToken;
  assert.equal(typeof token, 'string', 'GET /auth/session must hand out a CSRF token');
  const cookie = response.headers
    .getSetCookie()
    .map((raw) => raw.split(';', 1)[0] ?? '')
    .filter((pair) => pair.includes('='))
    .join('; ');
  return { cookie, token: String(token) };
}

/**
 * Resolves once a thread holds the request. The status is wrapped, or awaiting this would wait for the
 * response; it is null if the connection was dropped.
 */
async function equityInFlight(
  server: Started,
  port: number,
  body: object,
): Promise<{ readonly status: Promise<number | null> }> {
  const { cookie, token } = await csrfCredentials(port);
  const inFlight = fetch(`http://127.0.0.1:${port}/api/v1/math/equity`, {
    method: 'POST',
    headers: { origin: WEB_ORIGIN, 'content-type': 'application/json', cookie, 'x-csrf-token': token },
    body: JSON.stringify(body),
  }).then(
    (response) => response.status,
    () => null,
  );
  const busyDeadline = performance.now() + 5_000;
  while (performance.now() < busyDeadline) {
    const exposition = await fetch(`http://127.0.0.1:${port}/metrics`).then((response) => response.text());
    if (/prl_worker_pool_busy \d*[1-9]/u.test(exposition)) return { status: inFlight };
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const settled = await Promise.race([inFlight, Promise.resolve('pending')]);
  throw new Error(
    `the request never reached a calculation thread (request: ${String(settled)}). Output:\n${server.output()}`,
  );
}

function assertKilledForStuckThread(exit: Exit, output: string): void {
  assert.match(output, STUCK_LINE, 'the reason must be logged before the process kills itself');
  assert.match(output, /exit code 137/, 'the logged reason must name the exit code a supervisor will see');
  assert.equal(exit.signal, 'SIGKILL', `expected a self-SIGKILL, got code ${String(exit.code)}`);
}

const CRASHES = [
  { kind: 'uncaught', line: 'uncaught exception' },
  { kind: 'rejection', line: 'unhandled rejection' },
] as const;

describe('a calculation thread stuck in a native call', () => {
  it('does not stop a failed boot from ending, so a restart policy can fire', async (t) => {
    const server = start(
      await freePort(),
      { PRL_TEST_STUCK_FIFO: stuckFifo(), PRL_TEST_STUCK_AT: 'warmup' },
      [STUCK_PRELOAD],
    );
    const exit = await server.exitAfter(/failed to start/);
    t.diagnostic(`ended ${Math.round(exit.afterLineMs)} ms after "failed to start"`);
    assertKilledForStuckThread(exit, server.output());
    assert.match(server.output(), /did not report its CPU time/, 'the boot must fail on the blocked warmup');
  });

  it('does not stop the shutdown deadline from ending the process', async (t) => {
    const port = await freePort();
    const server = start(
      port,
      {
        PRL_TEST_STUCK_FIFO: stuckFifo(),
        PRL_TEST_STUCK_AT: 'first-task',
        SHUTDOWN_GRACE_MS: '1500',
        // Far past the grace, so the deadline fires while the thread still holds the request.
        COACH_TIMEOUT_MS: '30000',
      },
      [STUCK_PRELOAD],
    );
    await waitUntilReady(server, port);
    const inFlight = await equityInFlight(server, port, {
      heroCards: 'AhAd',
      board: '2s7dQh',
      opponents: ['QQ+'],
      samples: 1_000,
    });

    server.child.kill('SIGTERM');
    const exit = await server.exitAfter(/shutdown timed out/);
    await inFlight.status;
    t.diagnostic(`ended ${Math.round(exit.afterLineMs)} ms after "shutdown timed out"`);
    assertKilledForStuckThread(exit, server.output());
  });

  for (const crash of CRASHES) {
    it(`does not stop a crash on an ${crash.line} from ending the process`, async (t) => {
      const port = await freePort();
      const server = start(
        port,
        {
          PRL_TEST_STUCK_FIFO: stuckFifo(),
          PRL_TEST_STUCK_AT: 'first-task',
          PRL_TEST_CRASH: crash.kind,
          COACH_TIMEOUT_MS: '30000',
        },
        [STUCK_PRELOAD, CRASH_PRELOAD],
      );
      await waitUntilReady(server, port);
      await equityInFlight(server, port, {
        heroCards: 'AhAd',
        board: '2s7dQh',
        opponents: ['QQ+'],
        samples: 1_000,
      });

      server.child.kill('SIGUSR2');
      const exit = await server.exitAfter(new RegExp(`${crash.line}; exiting`));
      t.diagnostic(`ended ${Math.round(exit.afterLineMs)} ms after "${crash.line}; exiting"`);
      assertKilledForStuckThread(exit, server.output());
      const fatal = JSON.parse(
        server.output().match(/^.*"level":60,.*stuck in a native call.*$/m)?.[0] ?? '{}',
      );
      assert.equal(fatal.pid, server.child.pid, 'the fatal line must carry the API process id');
      assert.equal(typeof fatal.hostname, 'string', "the fatal line must carry pino's hostname");
      assert.equal(fatal.intendedExitCode, 1, 'the fatal line must name the crash exit code it replaced');
    });
  }
});

describe('threads that stop when told to', () => {
  it('leave a failed boot exiting 1, promptly, with no stuck-thread line', async (t) => {
    const port = await freePort();
    const holder: Server = createServer();
    await new Promise<void>((resolve) => holder.listen(port, '127.0.0.1', resolve));
    cleanups.push(() => holder.close());

    const server = start(port, {}, []);
    const exit = await server.exitAfter(/failed to start/);
    t.diagnostic(`exited ${Math.round(exit.afterLineMs)} ms after "failed to start"`);
    assert.match(server.output(), /EADDRINUSE/, 'the boot must fail on the port, after warming its threads');
    assert.doesNotMatch(server.output(), STUCK_LINE);
    assert.equal(exit.signal, null, 'a boot failure with healthy threads must not be killed');
    assert.equal(exit.code, 1, 'a boot failure exits 1, as before');
    assert.ok(exit.afterLineMs < 1_000, `took ${Math.round(exit.afterLineMs)} ms to exit after failing`);
  });

  it('leave a shutdown deadline exiting 1, promptly, with no stuck-thread line', async (t) => {
    const port = await freePort();
    // The 100 ms minimum, against about half a second of sampling, so a busy thread meets the deadline.
    // Four threads, or the request's four shards overflow one thread's three queue slots.
    const server = start(
      port,
      { SHUTDOWN_GRACE_MS: '100', COACH_TIMEOUT_MS: '30000', MONTE_CARLO_WORKERS: '4' },
      [],
    );
    await waitUntilReady(server, port);
    const inFlight = await equityInFlight(server, port, {
      heroCards: 'AhAd',
      board: '2s7dQh',
      opponents: ['top:40', 'top:40', 'top:40', 'top:40'],
      samples: 200_000,
    });

    server.child.kill('SIGTERM');
    const exit = await server.exitAfter(/shutdown timed out/);
    const status = await inFlight.status;
    t.diagnostic(`exited ${Math.round(exit.afterLineMs)} ms after "shutdown timed out"`);
    assert.notEqual(
      status,
      200,
      'the calculation finished inside the grace, so no busy thread met the deadline',
    );
    assert.doesNotMatch(server.output(), STUCK_LINE);
    assert.equal(
      exit.signal,
      null,
      'a busy thread that stops when terminated must not get the process killed',
    );
    assert.equal(exit.code, 1, 'a shutdown that hit its deadline exits 1, as before');
    assert.ok(exit.afterLineMs < 1_000, `took ${Math.round(exit.afterLineMs)} ms to exit after the deadline`);
  });

  for (const crash of CRASHES) {
    it(`leave a crash on an ${crash.line} during a calculation exiting 1, promptly`, async (t) => {
      const port = await freePort();
      // As in the deadline case above: a calculation long enough that a thread is busy at the crash.
      const server = start(
        port,
        { PRL_TEST_CRASH: crash.kind, COACH_TIMEOUT_MS: '30000', MONTE_CARLO_WORKERS: '4' },
        [CRASH_PRELOAD],
      );
      await waitUntilReady(server, port);
      const inFlight = await equityInFlight(server, port, {
        heroCards: 'AhAd',
        board: '2s7dQh',
        opponents: ['top:40', 'top:40', 'top:40', 'top:40'],
        samples: 200_000,
      });

      server.child.kill('SIGUSR2');
      const exit = await server.exitAfter(new RegExp(`${crash.line}; exiting`));
      const status = await inFlight.status;
      t.diagnostic(
        `exited ${Math.round(exit.afterLineMs)} ms after "${crash.line}; exiting", ` +
          `output closed ${Math.round(exit.closeAfterExitMs)} ms later`,
      );
      assert.notEqual(status, 200, 'the calculation finished before the crash, so no thread was busy');
      assert.doesNotMatch(server.output(), STUCK_LINE);
      assert.equal(exit.signal, null, 'a busy thread that stops must not get a crashed process killed');
      assert.equal(exit.code, 1, 'a crash exits 1, as before');
      assert.ok(exit.afterLineMs < 1_000, `took ${Math.round(exit.afterLineMs)} ms to exit after the crash`);
      assert.ok(
        exit.closeAfterExitMs < CLOSE_AFTER_EXIT_BOUND_MS,
        `the crash watchdog outlived the server by ${Math.round(exit.closeAfterExitMs)} ms`,
      );
    });
  }

  it('get a crashed process killed at once when no watchdog can be started', async (t) => {
    const port = await freePort();
    const server = start(
      port,
      { PRL_TEST_CRASH: 'uncaught', COACH_TIMEOUT_MS: '30000', MONTE_CARLO_WORKERS: '4' },
      [CRASH_PRELOAD, UNSTARTABLE_WATCHDOG_PRELOAD],
    );
    await waitUntilReady(server, port);
    await equityInFlight(server, port, {
      heroCards: 'AhAd',
      board: '2s7dQh',
      opponents: ['top:40', 'top:40', 'top:40', 'top:40'],
      samples: 200_000,
    });

    server.child.kill('SIGUSR2');
    // Not pino's crash line: the kill lost it 2 runs in 3 here, which is why this line carries `err`.
    const exit = await server.exitAfter(/no watchdog process could be started/);
    t.diagnostic(`killed ${Math.round(exit.afterLineMs)} ms after its fatal line`);
    assert.equal(exit.signal, 'SIGKILL', `expected a self-SIGKILL, got code ${String(exit.code)}`);
    const fatal = JSON.parse(
      server.output().match(/^.*no watchdog process could be started.*$/m)?.[0] ?? '{}',
    );
    assert.equal(fatal.level, 60, 'the reason for the kill must be logged at fatal');
    assert.match(String(fatal.err?.message), /crash induced by exit-stuck-thread/, 'and carry the crash');
    assert.ok(exit.afterLineMs < 1_000, `took ${Math.round(exit.afterLineMs)} ms to be killed`);
  });
});
