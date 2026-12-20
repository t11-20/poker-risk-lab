#!/usr/bin/env node
/**
 * Tests `pnpm run dev` (scripts/dev.mjs) with stub servers, so no port is bound.
 *
 * Run with:  node --test scripts/dev.test.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { apiEnv, BUILD, devTargets, readEnvFile, runDev } from './dev.mjs';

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

// Stub source that writes `valueSource` to `path` by a rename, so a reader never sees the empty file a
// SIGTERM can leave between creating and writing it.
function publish(path, valueSource) {
  const tmp = JSON.stringify(`${path}.tmp`);
  return `require('node:fs').writeFileSync(${tmp}, ${valueSource});
         require('node:fs').renameSync(${tmp}, ${JSON.stringify(path)});`;
}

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

// The runner's own environment and a checkout's real .env stay out, so every case sees only what it sets.
function cleanEnv() {
  return { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NO_COLOR: '1' };
}

function stubTargets(overrides) {
  return devTargets({ base: cleanEnv(), envFile: join(work, 'absent.env') }).map((target) => ({
    ...target,
    ...stubServer(),
    ...overrides[target.label],
  }));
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
        `${publish(seen, `String(require('node:fs').existsSync(${JSON.stringify(built)}))`)}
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

/**
 * An API stub run the way the real one is, under `node --watch`, that exits with `code` once it is up,
 * and once `after` exists when that is given.
 */
function watchedApi(code, marker, after = undefined) {
  const script = scratch(`api-${code}.mjs`);
  const ready = after === undefined ? 'true' : `existsSync(${JSON.stringify(after)})`;
  writeFileSync(
    script,
    `import { existsSync, writeFileSync } from 'node:fs';
     writeFileSync(${JSON.stringify(marker)}, String(process.pid));
     setInterval(() => ${ready} && process.exit(${code}), 100);`,
  );
  return { command: process.execPath, args: ['--watch', script] };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('an API that refuses to start stops dev', () => {
  it('stops the web and exits 78 when the API exits 78 under node --watch (REGRESSION)', async () => {
    const apiUp = scratch('api-up');
    const webPid = scratch('web-pid');
    const err = collector();
    const run = runDev({
      build: nodeBuild(''),
      targets: stubTargets({
        // The web's pid is read after the refusal stops it, so the API refuses only once it is written.
        api: watchedApi(78, apiUp, webPid),
        web: {
          command: process.execPath,
          args: [
            '-e',
            `${publish(webPid, 'String(process.pid)')}
             setInterval(() => {}, 1000);`,
          ],
        },
      }),
      out: quiet,
      err: err.write,
    });
    assert.equal(await settle(run, 8_000), 78, `dev did not stop on the refusal:\n${err.text()}`);
    assert.match(err.text(), /the API refused to start \(exit 78\)/);
    assert.doesNotMatch(err.text(), /prl-dev-refusal-/, 'the token was printed');
    const pid = Number(readFileSync(webPid, 'utf8'));
    await waitFor(() => !alive(pid), 'the web stub to exit', 3_000);
  });

  it('leaves any other API crash waiting for an edit, as node --watch does', async () => {
    const apiUp = scratch('api-up');
    const run = runDev({
      build: nodeBuild(''),
      targets: stubTargets({ api: watchedApi(1, apiUp) }),
      out: quiet,
      err: quiet,
    });
    await waitFor(() => existsSync(apiUp), 'the API stub');
    assert.equal(await settle(run, 1_500), 'still running');
  });

  it('keeps an existing NODE_OPTIONS when it adds the hook', () => {
    const env = apiEnv({ NODE_OPTIONS: '--max-old-space-size=512' }, 'token');
    assert.match(env.NODE_OPTIONS, /^--max-old-space-size=512 --import=file:\S+\/dev-refusal-hook\.mjs$/);
    assert.equal(env.PRL_DEV_REFUSAL_TOKEN, 'token');
  });
});

describe('the root .env reaches next dev', () => {
  const envFile = scratch('.env');
  writeFileSync(
    envFile,
    'PRL_LEGEND_NAMING=archetype\nPRL_API_ORIGIN=http://from-file:3001\nPRL_LEGAL_OPERATOR="A Lab"\n',
  );

  it('gives the web every variable in the file, the shell winning (REGRESSION)', async () => {
    const seen = scratch('web-env');
    const [web] = devTargets({ base: { ...cleanEnv(), PRL_API_ORIGIN: 'http://from-shell:3001' }, envFile })
      .filter((target) => target.label === 'web')
      .map((target) => ({
        ...target,
        command: process.execPath,
        args: [
          '-e',
          `const { PRL_LEGEND_NAMING, PRL_API_ORIGIN, PRL_LEGAL_OPERATOR } = process.env;
           ${publish(seen, 'JSON.stringify({ PRL_LEGEND_NAMING, PRL_API_ORIGIN, PRL_LEGAL_OPERATOR })')}
           setInterval(() => {}, 1000);`,
        ],
      }));
    const run = runDev({ build: nodeBuild(''), targets: [web], out: quiet, err: quiet });
    await waitFor(() => existsSync(seen), 'the web stub');
    assert.equal(await settle(run, 0), 'still running');
    assert.deepEqual(JSON.parse(readFileSync(seen, 'utf8')), {
      PRL_LEGEND_NAMING: 'archetype',
      PRL_API_ORIGIN: 'http://from-shell:3001',
      PRL_LEGAL_OPERATOR: 'A Lab',
    });
  });

  it('leaves the API to read the file itself, so --watch picks up an edit', () => {
    const [api] = devTargets({ base: {}, envFile }).filter((target) => target.label === 'api');
    assert.equal(api.env.PRL_LEGEND_NAMING, undefined);
  });

  it('reads no variables when there is no file', () => {
    assert.deepEqual(readEnvFile(join(work, 'absent.env')), {});
  });
});
