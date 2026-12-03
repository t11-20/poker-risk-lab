#!/usr/bin/env node
/**
 * Builds the packages, then runs the API and web dev servers side by side with labelled, line-buffered
 * output. `node scripts/dev.mjs api` (or `web`) runs one of them.
 *
 * Each child gets its own process group (`detached: true`) and shutdown signals the group, because
 * killing only the pnpm wrapper leaves `node --watch` holding port 3001. The first non-zero exit,
 * including a failed build, a failed spawn or the API's refusal to start (78), stops the other server
 * and becomes this script's exit code. Any other API crash waits for an edit, as `node --watch` does.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ROOT_ENV_FILE = join(ROOT, '.env');

// Every @prl package but ui resolves to its `dist/`, so without this a pull serves the previous build.
// The build is incremental, so it costs seconds on a warm tree.
export const BUILD = { command: 'pnpm', args: ['run', 'build:packages'] };

const EXIT_CONFIG_INVALID = 78;
const REFUSAL_HOOK = new URL('./dev-refusal-hook.mjs', import.meta.url).href;

/** The API's environment: preloads the hook that prints `token` on exit 78 (see dev-refusal-hook.mjs). */
export function apiEnv(base, token) {
  const options = [base.NODE_OPTIONS, `--import=${REFUSAL_HOOK}`].filter(Boolean).join(' ');
  return { ...base, NODE_OPTIONS: options, PRL_DEV_REFUSAL_TOKEN: token };
}

// NO_COLOR is honoured and colour is dropped when stdout is not a TTY.
const NO_COLOR = process.env.NO_COLOR !== undefined || !process.stdout.isTTY;
const paint = (code, s) => (NO_COLOR ? s : `\u001b[${code}m${s}\u001b[0m`);
const dim = (s) => paint('2', s);

/** The variables in an env file, or none when there is no file. */
export function readEnvFile(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
    throw error;
  }
  return parseEnv(text);
}

/**
 * The two servers. Cyan and magenta stay readable on both light and dark terminals.
 * `next dev` reads `.env` only from apps/web, so the web is handed the root one, the shell winning as
 * with `--env-file`. The API reads the file itself: `--watch` reloads it on edit, which a copy made here
 * would override.
 */
export function devTargets({ base = process.env, envFile = ROOT_ENV_FILE } = {}) {
  const refusalToken = `prl-dev-refusal-${randomUUID()}`;
  return [
    {
      label: 'api',
      colour: '36',
      url: 'http://127.0.0.1:3001',
      command: 'pnpm',
      args: ['--filter', '@prl/api', 'dev'],
      env: apiEnv(base, refusalToken),
      refusalToken,
    },
    {
      label: 'web',
      colour: '35',
      // `localhost` because the session cookie is host-scoped and every doc says localhost (RUNBOOK §2).
      url: 'http://localhost:3000',
      command: 'pnpm',
      args: ['--filter', '@prl/web', 'dev'],
      env: { ...readEnvFile(envFile), ...base },
    },
  ];
}

function label(target, stream) {
  const name = NO_COLOR ? target.label : paint(target.colour, target.label);
  return stream === 'stderr' ? `${name} ${dim('!')}` : `${name} ${dim('|')}`;
}

/** Prefixes each line. A line carrying `marker` calls `onMarker` and is printed without it. */
function pipeLines(readable, prefix, write, marker = undefined, onMarker = undefined) {
  let remainder = '';
  readable.setEncoding('utf8');
  readable.on('data', (chunk) => {
    const text = remainder + chunk;
    const lines = text.split('\n');
    remainder = lines.pop() ?? '';
    for (const line of lines) {
      const at = marker === undefined ? -1 : line.indexOf(marker);
      if (at === -1) {
        write(`${prefix} ${line}\n`);
        continue;
      }
      if (at > 0) write(`${prefix} ${line.slice(0, at)}\n`);
      onMarker?.();
    }
  });
  readable.on('end', () => {
    if (remainder.length > 0) {
      write(`${prefix} ${remainder}\n`);
      remainder = '';
    }
  });
}

/** Resolves with the build's exit code; 1 when it could not be spawned. */
function runBuild(build, out, err) {
  const target = { label: 'build', colour: '33' };
  return new Promise((resolve) => {
    const child = spawn(build.command, build.args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    pipeLines(child.stdout, label(target, 'stdout'), out);
    pipeLines(child.stderr, label(target, 'stderr'), err);
    child.on('error', (error) => {
      err(`${label(target, 'stderr')} failed to start: ${error.message}\n`);
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

function supervise(targets, out, err) {
  return new Promise((resolve) => {
    const children = new Map();
    let firstFailure = null;
    let shuttingDown = false;
    let finished = false;
    let stopRequests = 0;

    function stopAll(signal) {
      shuttingDown = true;
      for (const [name, child] of children) {
        if (child.pid === undefined) continue;
        try {
          // A negative pid signals the whole process group.
          process.kill(-child.pid, signal);
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code !== 'ESRCH') {
            err(dim(`could not signal ${name}: ${error.message}\n`));
          }
        }
      }
    }

    // The detached children are not signalled by the terminal, so without these handlers they survive
    // Ctrl-C holding ports 3000 and 3001. A second Ctrl-C escalates to SIGKILL.
    const onStop = (signal) => {
      stopRequests += 1;
      if (stopRequests === 1) {
        out(dim(`\nstopping (${signal})...\n`));
        stopAll(signal);
        return;
      }
      out(dim('\nsecond signal — killing\n'));
      stopAll('SIGKILL');
    };
    process.on('SIGINT', onStop);
    process.on('SIGTERM', onStop);

    const onRefusal = () => {
      if (shuttingDown) return;
      err(
        `the API refused to start (exit ${EXIT_CONFIG_INVALID}). Fix what it printed, then run dev again\n`,
      );
      firstFailure = EXIT_CONFIG_INVALID;
      stopAll('SIGTERM');
    };

    function finish() {
      if (finished) return;
      finished = true;
      process.off('SIGINT', onStop);
      process.off('SIGTERM', onStop);
      resolve(firstFailure ?? 0);
    }

    for (const target of targets) {
      const child = spawn(target.command, target.args, {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
        env: target.env,
      });
      children.set(target.label, child);

      pipeLines(child.stdout, label(target, 'stdout'), out);
      pipeLines(child.stderr, label(target, 'stderr'), err, target.refusalToken, onRefusal);

      child.on('error', (error) => {
        err(`${label(target, 'stderr')} failed to start: ${error.message}\n`);
        if (firstFailure === null) firstFailure = 1;
        children.delete(target.label);
        stopAll('SIGTERM');
        // Node emits no 'exit' after a spawn 'error', so this is the only path to `finish()` for this child.
        // Without it, a PATH with no pnpm made both spawns fail and the script exit 0.
        if (children.size === 0) finish();
      });

      child.on('exit', (code, signal) => {
        children.delete(target.label);
        const how = signal ? `signal ${signal}` : `code ${code}`;
        if (shuttingDown) {
          out(dim(`${label(target, 'stdout')} stopped (${how})\n`));
        } else {
          err(`${label(target, 'stderr')} exited early with ${how}\n`);
          if (firstFailure === null) firstFailure = typeof code === 'number' && code !== 0 ? code : 1;
          stopAll('SIGTERM');
        }
        if (children.size === 0) finish();
      });
    }
  });
}

/** Builds, then supervises `targets`. Resolves with the exit code; a failed build starts nothing. */
export async function runDev({
  targets,
  build = BUILD,
  out = (s) => process.stdout.write(s),
  err = (s) => process.stderr.write(s),
}) {
  const built = await runBuild(build, out, err);
  if (built !== 0) {
    err(
      `package build failed (code ${built}), so no server was started. ` +
        '`pnpm run build:packages` repeats it\n',
    );
    return built;
  }
  return supervise(targets, out, err);
}

function main() {
  const all = devTargets();
  const names = process.argv.slice(2);
  const unknown = names.filter((name) => !all.some((target) => target.label === name));
  if (unknown.length > 0) {
    process.stderr.write(`unknown server: ${unknown.join(', ')}. Choose from: api, web\n`);
    return Promise.resolve(64);
  }
  const targets = names.length === 0 ? all : all.filter((target) => names.includes(target.label));

  process.stdout.write(dim('Poker Risk Lab dev servers\n'));
  process.stdout.write(dim(`  ${targets.map((target) => `${target.label}  ${target.url}`).join('   ')}\n`));
  process.stdout.write(
    dim('  builds the packages first; needs a database: run `pnpm run db:setup` once\n\n'),
  );
  return runDev({ targets });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main();
}
