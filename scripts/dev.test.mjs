#!/usr/bin/env node
/**
 * Tests `pnpm run dev` (scripts/dev.mjs) with stub servers, so no port is bound.
 *
 * Run with:  node --test scripts/dev.test.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BUILD, devTargets, runDev } from './dev.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'prl-dev-'));
after(() => rmSync(work, { recursive: true, force: true }));

let counter = 0;
function scratch(name) {
  counter += 1;
  return join(work, `${counter}-${name}`);
}

/** A stub server: writes `marker` if given, then stays up until its process group is signalled. */
function stubServer(marker) {
  const write =
    marker === undefined ? '' : `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'up');`;
  return { command: process.execPath, args: ['-e', `${write} setInterval(() => {}, 1000);`] };
}

const quiet = () => undefined;

function nodeBuild(source) {
  return { command: process.execPath, args: ['-e', source] };
}

function collector() {
  const lines = [];
  return { lines, write: (s) => lines.push(s), text: () => lines.join('') };
}

function waitFor(predicate, what, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolvePromise, reject) => {
    const tick = () => {
      if (predicate()) return resolvePromise();
      if (Date.now() > deadline) return reject(new Error(`timed out waiting for ${what}`));
      setTimeout(tick, 50);
    };
    tick();
  });
}

/** `run`'s exit code, or 'still running' after `ms`, when its servers are stopped the way Ctrl-C would. */
async function settle(run, ms) {
  let timer;
  const late = new Promise((resolvePromise) => {
    timer = setTimeout(() => resolvePromise('still running'), ms);
  });
  const first = await Promise.race([run, late]);
  clearTimeout(timer);
  if (first !== 'still running') return first;
  process.kill(process.pid, 'SIGTERM');
  await run;
  return first;
}

function stubTargets(overrides) {
  return devTargets().map((target) => ({ ...target, ...stubServer(), ...overrides[target.label] }));
}

describe('dev builds the packages before it starts a server', () => {
  it('runs `pnpm run build:packages` by default', () => {
    assert.deepEqual(BUILD, { command: 'pnpm', args: ['run', 'build:packages'] });
  });

  it('starts nothing and exits with the build code when the build fails (REGRESSION)', async () => {
    const api = scratch('api-up');
    const web = scratch('web-up');
    const err = collector();
    const run = runDev({
      build: nodeBuild('console.error("TS2322 in packages/poker-engine"); process.exit(3);'),
      targets: stubTargets({ api: stubServer(api), web: stubServer(web) }),
      out: quiet,
      err: err.write,
    });
    const code = await settle(run, 3_000);
    assert.equal(code, 3);
    assert.equal(existsSync(api) || existsSync(web), false, 'a server started after a failed build');
    assert.match(err.text(), /build \S* TS2322 in packages\/poker-engine/);
    assert.match(err.text(), /pnpm run build:packages/);
  });

  it('starts the servers only after the build has finished (REGRESSION)', async () => {
    const built = scratch('built');
    const seen = scratch('seen');
    // The server records whether the build's output existed when it came up.
    const server = {
      command: process.execPath,
      args: [
        '-e',
        `const fs = require('node:fs');
         fs.writeFileSync(${JSON.stringify(seen)}, String(fs.existsSync(${JSON.stringify(built)})));
         setInterval(() => {}, 1000);`,
      ],
    };
    const run = runDev({
      build: nodeBuild(
        `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(built)}, ''), 300);`,
      ),
      targets: stubTargets({ api: server }).filter((target) => target.label === 'api'),
      out: quiet,
      err: quiet,
    });
    await waitFor(() => existsSync(seen), 'the stub server');
    process.kill(process.pid, 'SIGTERM');
    assert.equal(await run, 0);
    assert.equal(readFileSync(seen, 'utf8'), 'true', 'the server started before the build finished');
  });

  it('refuses an unknown server name before building anything', () => {
    const result = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/dev.mjs'), 'nope'], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });
    assert.equal(result.status, 64);
    assert.match(result.stderr, /unknown server: nope/);
    assert.doesNotMatch(result.stdout, /build/);
  });
});
