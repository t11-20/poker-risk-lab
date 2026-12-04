/**
 * The real `src/server.ts` finishes warming its calculation threads before it listens, so the first
 * request it accepts is answered by a warm pool rather than queued behind the table build. `/ready`
 * reports the workers not ok while a warmup is pending, so the first request the process answers at all
 * must find them warm.
 */

import assert from 'node:assert/strict';
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Readable } from 'node:stream';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { databaseSkip } from './helpers/database.ts';

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(API_DIR, 'src', 'server.ts');
/** A backstop for a boot that hangs; the server bounds its own warmup by CPU spent. */
const LISTEN_BACKSTOP_MS = 120_000;

const skip = databaseSkip('booting the real server');
if (skip !== false) console.info(`[startup-order] skipping: ${skip}`);

let child: ChildProcessByStdio<null, Readable, Readable> | null = null;
after(() => {
  if (child !== null && child.exitCode === null) child.kill('SIGKILL');
});

/** `config.ts` refuses `PORT=0`, so the port is chosen here. */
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
      probe.close(() => resolve(address.port));
    });
  });
}

describe('startup', { skip }, () => {
  it('warms every calculation thread before it listens, so the first request it answers finds it ready (example, one boot)', async () => {
    const port = await freePort();
    const booted = spawn(process.execPath, ['--env-file-if-exists=.env', ENTRY], {
      cwd: join(API_DIR, '..', '..'),
      // `development` because the logger is off under `test`, and the log is the evidence.
      env: {
        ...process.env,
        NODE_ENV: 'development',
        LOG_LEVEL: 'info',
        HOST: '127.0.0.1',
        PORT: String(port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child = booted;
    let text = '';
    booted.stdout.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
    });
    booted.stderr.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
    });
    // Polled from the spawn, not from the listening log line: the socket accepts before that line is
    // written, and a request in between is exactly the one the race would answer cold.
    const deadline = performance.now() + LISTEN_BACKSTOP_MS;
    let first: Response | null = null;
    let polls = 0;
    while (first === null) {
      assert.ok(booted.exitCode === null, `exited before answering:\n${text}`);
      assert.ok(performance.now() < deadline, `never answered. Output:\n${text}`);
      first = await fetch(`http://127.0.0.1:${port}/api/v1/ready`).catch(() => null);
      if (first === null) await new Promise((resolve) => setTimeout(resolve, 20));
      polls += 1;
    }
    const body = await first.text();
    assert.ok(polls > 1, 'the first poll was answered, so nothing showed the server was not yet listening');
    const workers = (JSON.parse(body) as { checks?: { workers?: { ok?: boolean } } }).checks?.workers;
    assert.equal(workers?.ok, true, `the first request it answered found the workers not warm: ${body}`);

    const exited = new Promise<number | null>((resolve) => booted.on('exit', (code) => resolve(code)));
    booted.kill('SIGTERM');
    assert.equal(await exited, 0, `the server did not shut down cleanly:\n${text.slice(-2000)}`);
  });
});
