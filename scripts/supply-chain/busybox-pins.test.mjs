#!/usr/bin/env node
/**
 * The `base` stage's package pins, per architecture. Runs each Dockerfile's real `RUN` under `sh` with
 * `apk` stubbed to echo its arguments, because a regex over the text cannot tell a `case` branch that
 * fails from one that falls through.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { REPO_ROOT } from './lib.mjs';

const DOCKERFILES = ['Dockerfile.api', 'Dockerfile.web'];
const BUSYBOX_PACKAGES = ['busybox', 'busybox-binsh', 'ssl_client'];
const EXPECTED = { amd64: '1.37.0-r35', arm64: '1.37.0-r32' };
// The HIGH findings r35 fixes and r32 does not, from a trivy 0.72.0 scan of the arm64 images on 2026-12-20.
const FALLBACK_IDS = ['CVE-2026-124747', 'CVE-2026-38754'];

/** The `RUN` after `ARG TARGETARCH` in the `base` stage, joined the way Docker joins continuations. */
function pinRun(text) {
  const base = text.split(/^FROM /m).find((stage) => /^\S+ AS base\s*$/m.test(stage));
  if (base === undefined) return null;
  const lines = base.split('\n');
  const arg = lines.findIndex((line) => line.trim() === 'ARG TARGETARCH');
  if (arg === -1 || !lines[arg + 1]?.startsWith('RUN ')) return null;
  const run = [];
  for (const line of lines.slice(arg + 1)) {
    run.push(line.replace(/\\$/, ''));
    if (!line.endsWith('\\')) break;
  }
  return run.join('').replace(/^RUN /, '');
}

/** What `apk` would be asked to install for one TARGETARCH, or how the shell refused. */
function resolvePins(command, targetArch) {
  const result = spawnSync('sh', ['-c', `apk() { printf '%s\\n' "$@"; }\n${command}`], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, TARGETARCH: targetArch },
  });
  const pins = new Map();
  for (const word of result.stdout.split('\n')) {
    const match = /^([a-z0-9_.+-]+)=(\S+)$/.exec(word);
    if (match !== null) pins.set(match[1], match[2]);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, pins };
}

/** Every way the pin command departs from the decided fallback; empty means it holds. */
function pinProblems(command) {
  const problems = [];
  const resolved = {};
  for (const [arch, version] of Object.entries(EXPECTED)) {
    const run = resolvePins(command, arch);
    resolved[arch] = run;
    if (run.status !== 0) {
      problems.push(`${arch}: the command exited ${run.status}: ${run.stderr.trim()}`);
      continue;
    }
    for (const name of BUSYBOX_PACKAGES) {
      if (run.pins.get(name) !== version) {
        problems.push(`${arch}: ${name} is pinned to ${run.pins.get(name) ?? 'nothing'}, not ${version}`);
      }
    }
  }
  const others = (arch) =>
    [...(resolved[arch]?.pins ?? new Map())]
      .filter(([name]) => !BUSYBOX_PACKAGES.includes(name))
      .map(([name, version]) => `${name}=${version}`)
      .sort();
  if (others('amd64').length === 0) problems.push('amd64: no pin besides busybox was read');
  if (others('amd64').join(' ') !== others('arm64').join(' ')) {
    problems.push(`the other pins differ by arch: ${others('amd64')} against ${others('arm64')}`);
  }
  for (const arch of ['s390x', 'riscv64', 'arm', 'AMD64', '']) {
    const run = resolvePins(command, arch);
    if (run.status === 0) problems.push(`TARGETARCH '${arch}' did not fail the build`);
    if (run.stdout !== '') problems.push(`TARGETARCH '${arch}' reached apk`);
    if (!run.stderr.includes(`TARGETARCH '${arch}'`)) {
      problems.push(`TARGETARCH '${arch}' failed without naming itself: ${run.stderr.trim()}`);
    }
  }
  return problems;
}

const commands = DOCKERFILES.map((name) => ({
  name,
  command: pinRun(readFileSync(join(REPO_ROOT, name), 'utf8')),
}));

describe('the base stage pins busybox by architecture', () => {
  it('finds the pin command in both Dockerfiles, and it is the same command', () => {
    for (const { name, command } of commands) {
      assert.ok(command !== null && command.length > 100, `${name} has no RUN after ARG TARGETARCH in base`);
    }
    assert.equal(commands[0].command, commands[1].command, 'the two images are pinned on different terms');
  });

  for (const { name, command } of commands) {
    it(`${name}: amd64 gets r35, arm64 gets r32, anything else fails by name`, () => {
      assert.deepEqual(pinProblems(command), []);
    });
  }

  it('the allowlist carries the fallback entries exactly while the arm64 pin differs', () => {
    const allow = JSON.parse(
      readFileSync(join(REPO_ROOT, 'scripts', 'supply-chain', 'container-allowlist.json'), 'utf8'),
    ).allow;
    const command = commands[0].command;
    const differs =
      resolvePins(command, 'arm64').pins.get('busybox') !== resolvePins(command, 'amd64').pins.get('busybox');
    const entries = allow.filter((entry) => FALLBACK_IDS.includes(entry.id));
    if (differs) {
      assert.deepEqual(entries.map((entry) => entry.id).sort(), [...FALLBACK_IDS].sort());
      assert.ok(
        entries.every((entry) => entry.package === undefined),
        'an entry scoped to busybox would leave busybox-binsh and ssl_client blocking',
      );
    } else {
      assert.deepEqual(entries, [], 'the pin has collapsed, so the fallback entries must go');
    }
  });
});

describe('the pin check catches a broken command', () => {
  const real = commands[0].command;

  it('an arm64 branch pinned to r35 (the build main could not do)', () => {
    const broken = real.replace('arm64) busybox=1.37.0-r32', 'arm64) busybox=1.37.0-r35');
    assert.notEqual(broken, real);
    assert.match(pinProblems(broken).join('\n'), /arm64: busybox is pinned to 1\.37\.0-r35/);
  });

  it('an amd64 branch pinned to r32', () => {
    const broken = real.replace('amd64) busybox=1.37.0-r35', 'amd64) busybox=1.37.0-r32');
    assert.notEqual(broken, real);
    assert.match(pinProblems(broken).join('\n'), /amd64: busybox is pinned to 1\.37\.0-r32/);
  });

  it('an unknown arch that falls through to a default', () => {
    const broken = real.replace(/\*\) echo [^;]*; exit 1 ;;/, '*) busybox=1.37.0-r35 ;;');
    assert.notEqual(broken, real);
    assert.match(pinProblems(broken).join('\n'), /TARGETARCH 's390x' did not fail the build/);
  });

  it('a refusal that does not say which arch it refused', () => {
    const broken = real.replace(/\*\) echo [^;]*;/, '*) echo "unsupported" >&2;');
    assert.notEqual(broken, real);
    assert.match(pinProblems(broken).join('\n'), /TARGETARCH 's390x' failed without naming itself/);
  });

  it('another pin that differs by arch', () => {
    const broken = real
      .replace('amd64) busybox=1.37.0-r35 ;;', 'amd64) busybox=1.37.0-r35; r=0 ;;')
      .replace('arm64) busybox=1.37.0-r32 ;;', 'arm64) busybox=1.37.0-r32; r=1 ;;')
      .replace('zlib=1.4-r0', 'zlib=1.4-r$r');
    assert.notEqual(broken, real);
    assert.match(pinProblems(broken).join('\n'), /the other pins differ by arch/);
  });
});
