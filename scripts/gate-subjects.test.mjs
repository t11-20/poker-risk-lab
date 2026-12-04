#!/usr/bin/env node
/**
 * Invariant 30: a gate's pass is over a non-empty subject, and the subject is the one named. Each
 * supply-chain gate below runs, as `security:audit` runs it, in a copy of the repository whose every
 * input is present and empty, and must refuse for having examined nothing. Where a gate exports the
 * collector that names its subject, that set is compared with what git says is there.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { collectActionReferences, listWorkflowFiles } from './supply-chain/ci-pinning.mjs';
import { EXPECTED_WORKFLOWS } from './supply-chain/denied-packages.mjs';
import { REPO_ROOT } from './supply-chain/lib.mjs';
import { COMPOSE_SOURCES, NGINX_SOURCES } from './supply-chain/log-policy.mjs';

const SUPPLY_CHAIN = join(REPO_ROOT, 'scripts', 'supply-chain');

function git(...args) {
  const run = spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.split('\n').filter((line) => line !== '');
}

/** The gates `audit.mjs` runs, read from its source, since importing it runs the audit. */
function auditGates() {
  const text = readFileSync(join(SUPPLY_CHAIN, 'audit.mjs'), 'utf8');
  const block = /const GATES = \[([\s\S]*?)\n\];/u.exec(text)?.[1] ?? '';
  return [...block.matchAll(/file: '([^']+)'/gu)].map((match) => match[1]);
}

/**
 * The gate scripts and every sibling module they import, so the copy runs exactly the code the audit
 * runs. The sibling list is read from the imports rather than kept here, which would go stale.
 */
function filesToCopy() {
  const files = readdirSync(SUPPLY_CHAIN)
    .filter((name) => /\.(mjs|json)$/u.test(name) && !name.endsWith('.test.mjs'))
    .map((name) => `scripts/supply-chain/${name}`);
  const outside = new Set();
  for (const file of files) {
    const text = readFileSync(join(REPO_ROOT, file), 'utf8');
    for (const match of text.matchAll(/from '\.\.\/([\w-]+\.mjs)'/gu)) outside.add(`scripts/${match[1]}`);
  }
  return [...files, ...outside];
}

/**
 * Every input a gate reads, present and empty: an empty lockfile, store, proxy and compose config, a
 * release manifest naming no image, no workflow, no source tree, no tracked file, and a `pnpm list`
 * that reports no project. The policy files that say what a
 * gate must demand are kept, so each gate gets as far as its sweep before it can refuse.
 */
function emptyRepository() {
  const root = mkdtempSync(join(tmpdir(), 'prl-gate-subjects-'));
  for (const file of filesToCopy()) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), join(root, file));
  }
  for (const dir of ['.github/workflows', 'node_modules/.pnpm', 'apps', 'packages', 'docs/sbom', 'bin']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  for (const kept of ['pnpm-workspace.yaml', '.npmrc', 'deploy/signing/keyless-policy.json']) {
    mkdirSync(dirname(join(root, kept)), { recursive: true });
    copyFileSync(join(REPO_ROOT, kept), join(root, kept));
  }
  writeFileSync(join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  mkdirSync(join(root, 'deploy', 'staging'), { recursive: true });
  writeFileSync(join(root, 'deploy', 'staging', 'release-manifest.json'), '{ "images": {} }\n');
  for (const config of ['deploy/staging/nginx.conf', ...COMPOSE_SOURCES])
    writeFileSync(join(root, config), '');
  writeFileSync(join(root, 'package.json'), '{ "name": "empty", "private": true }\n');
  writeFileSync(join(root, 'bin', 'pnpm'), '#!/bin/sh\necho "[]"\n');
  chmodSync(join(root, 'bin', 'pnpm'), 0o755);
  const init = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  return root;
}

/** What each gate must say when it examined nothing: the refusal, not any failure. */
const REFUSALS = [
  ['repo-hygiene.mjs', /found only 0 src\/ trees to scan for Math\.random/u],
  ['deny-list.mjs', /the on-disk deny check inspected 0 of 0 resolved package versions/u],
  ['dep-shapes.mjs', /parsed zero package entries from the lockfile/u],
  ['ioc-scan.mjs', /the IOC store sweep inspected 0 of 0 resolved package versions/u],
  ['secret-scan.mjs', /git tracks no files here/u],
  ['ci-pinning.mjs', /no workflow files found/u],
  ['keyless-provenance.mjs', /no workflow files were read/u],
  ['log-policy.mjs', /deploy\/staging\/nginx\.conf contains no nginx configuration/u],
  ['provenance.mjs', /parsed zero packages from pnpm-lock\.yaml/u],
  ['action-advisories.mjs', /found 0 action reference\(s\); this gate refuses to run below/u],
  ['container-scan.mjs', /release-manifest\.json names no images/u],
  ['osv-scan.mjs', /the OSV query examined nothing: `pnpm list` resolved 0/u],
  ['sbom.mjs', /the SBOM examined nothing: `pnpm list` resolved 0/u],
];

let fixture = null;
after(() => {
  if (fixture !== null) rmSync(fixture, { recursive: true, force: true });
});

describe('invariant 30: a supply-chain gate given nothing to examine refuses', () => {
  it(`each listed gate exits non-zero and names the empty subject (examples, ${REFUSALS.length} gates on one present-but-empty repository)`, () => {
    const gates = new Set(auditGates());
    assert.ok(gates.size >= 15, `read ${gates.size} gates out of audit.mjs`);
    fixture = emptyRepository();
    const ran = [];
    for (const [file, refusal] of REFUSALS) {
      assert.ok(gates.has(file), `${file} is not a gate security:audit runs`);
      const run = spawnSync(process.execPath, [join('scripts', 'supply-chain', file)], {
        cwd: fixture,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(fixture, 'bin')}:${process.env.PATH}`, NO_COLOR: '1' },
        timeout: 60_000,
      });
      const out = `${run.stdout}${run.stderr}`;
      assert.notEqual(run.status, 0, `${file} passed a repository with nothing in it:\n${out}`);
      assert.match(out, refusal, `${file} failed, but not for having examined nothing:\n${out}`);
      ran.push(file);
    }
    assert.deepEqual(
      ran,
      REFUSALS.map(([file]) => file),
      'a sweep of nothing is not a pass',
    );
  });
});

describe('invariant 30: the subject a gate sweeps is the one it names', () => {
  it('ci-pinning reads exactly the workflow files git tracks, and the inventory names the same set (examples, the repository as it is)', () => {
    const tracked = git('ls-files', '.github/workflows')
      .filter((path) => /\.ya?ml$/u.test(path))
      .map((path) => path.slice('.github/workflows/'.length))
      .sort();
    assert.ok(tracked.length >= 3, `git tracks ${tracked.length} workflow files`);
    assert.deepEqual(listWorkflowFiles(join(REPO_ROOT, '.github', 'workflows')), tracked);
    assert.deepEqual([...EXPECTED_WORKFLOWS].sort(), tracked);
  });

  it('the pinning sweeps count every `uses:` line git tracks in a workflow or action file (examples, the repository as it is and one workflow with both step spellings)', () => {
    let counted = 0;
    const files = git('ls-files').filter(
      (path) => /^\.github\/workflows\/[^/]+\.ya?ml$/u.test(path) || /(^|\/)action\.ya?ml$/u.test(path),
    );
    for (const path of files) {
      for (const line of readFileSync(join(REPO_ROOT, path), 'utf8').split('\n')) {
        const code = line.trimStart().startsWith('#') ? '' : line.split(' #')[0];
        if (/^[\s-]*uses:\s*\S/u.test(code)) counted += 1;
      }
    }
    assert.ok(counted >= 60, `counted ${counted} uses: lines`);
    assert.equal(collectActionReferences(REPO_ROOT).length, counted);
    // Both spellings YAML allows for a step, which the repository happens not to mix today.
    const shapes = mkdtempSync(join(tmpdir(), 'prl-gate-subjects-uses-'));
    try {
      mkdirSync(join(shapes, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(shapes, '.github', 'workflows', 'shapes.yml'),
        [
          'jobs:',
          '  build:',
          '    steps:',
          '      - uses: owner/first@0123456789abcdef0123456789abcdef01234567 # v1',
          '      - name: second',
          '        uses: owner/second@0123456789abcdef0123456789abcdef01234567',
          '      # uses: owner/commented@v1',
          '      - run: echo uses: not-a-step',
          '',
        ].join('\n'),
      );
      assert.deepEqual(
        collectActionReferences(shapes).map((found) => found.reference.split('@')[0]),
        ['owner/first', 'owner/second'],
      );
    } finally {
      rmSync(shapes, { recursive: true, force: true });
    }
  });

  it('log-policy reads files git tracks, every one it names (examples, its two source lists)', () => {
    const tracked = new Set(git('ls-files'));
    const named = [...NGINX_SOURCES.map((source) => source.file), ...COMPOSE_SOURCES];
    assert.ok(named.length >= 4, `log-policy names ${named.length} files`);
    for (const file of named) assert.ok(tracked.has(file), `${file} is named but git does not track it`);
  });
});

/** Every scanner the release gate runs: the node scripts `verify` reaches, and the gates audit.mjs runs. */
function scannersOf(scripts, auditText) {
  const verify =
    /for gate in ([^;]+);/u
      .exec(scripts.verify ?? '')?.[1]
      ?.trim()
      .split(/\s+/u) ?? [];
  const found = new Set();
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const command = scripts[name];
    if (command === undefined) throw new Error(`verify reaches ${name}, which package.json does not define`);
    for (const part of command.split('&&')) {
      const run = /\bpnpm run (\S+)/u.exec(part);
      if (run?.[1] !== undefined) visit(run[1]);
      if (/\bnode\b.*--test\b/u.test(part)) continue;
      const script = /\bnode\b.*?\s((?:scripts|apps)\/[\w./-]+\.mjs)/u.exec(part)?.[1];
      if (script !== undefined) found.add(script);
    }
  };
  for (const gate of verify) visit(gate);
  for (const match of auditText.matchAll(/file: '([^']+)'/gu)) found.add(`scripts/supply-chain/${match[1]}`);
  return [...found].sort();
}

const ON_EMPTY_REPOSITORY = 'refuses on the present-but-empty repository';

/** How each scanner proves it refuses an empty subject: a REFUSALS row above, or a named test. */
const CONTROLS = new Map([
  ...REFUSALS.map(([file]) => [`scripts/supply-chain/${file}`, ON_EMPTY_REPOSITORY]),
  [
    'scripts/supply-chain/image-provenance.mjs',
    ['scripts/supply-chain/image-provenance.test.mjs', 'FAILS on a signature record that names no images'],
  ],
  [
    'scripts/supply-chain/policy-check.mjs',
    [
      'scripts/supply-chain/policy-check.test.mjs',
      'asserts every policy setting the workspace file declares',
    ],
  ],
  [
    'scripts/keyboard-audit.mjs',
    ['scripts/keyboard-audit.test.mjs', 'holds enough routes to be a journey audit'],
  ],
  [
    'apps/api/scripts/verify-schema.mjs',
    [
      'apps/api/test/coverage-verify-schema.test.ts',
      'fails against a database with no schema at all, rather than finding nothing to complain about',
    ],
  ],
  [
    'scripts/supply-chain/audit.mjs',
    ['scripts/supply-chain/audit.test.mjs', 'runs every gate script in the directory'],
  ],
  ['scripts/client-bundle-audit.mjs', ['scripts/client-bundle-audit.test.mjs', 'refuses a sweep of nothing']],
  [
    'scripts/check-contrast.mjs',
    [
      'scripts/check-contrast.test.mjs',
      'PASS 3 refuses a sweep that composited no text, rather than passing over nothing',
    ],
  ],
  [
    'scripts/a11y-audit.mjs',
    ['scripts/a11y-audit.test.mjs', 'refuses a run that audited no route, rather than passing over nothing'],
  ],
  [
    'scripts/ax-tree-audit.mjs',
    [
      'scripts/ax-assertions.test.mjs',
      'refuses a sweep that found almost nothing, rather than reporting a clean background',
    ],
  ],
  [
    'scripts/text-layout-audit.mjs',
    [
      'scripts/text-layout-audit.test.mjs',
      'refuses a sweep that asked for nothing, or reports no matrix at all',
    ],
  ],
  [
    'scripts/csp-negative-control.mjs',
    ['scripts/csp-negative-control.test.mjs', 'buildVerdict fails on an empty record with both reasons'],
  ],
  [
    'scripts/age-gate-audit.mjs',
    ['scripts/age-gate-audit.test.mjs', 'buildVerdict refuses a run that never refused anything'],
  ],
]);

describe('invariant 30: every scanner the release gate runs refuses an empty subject', () => {
  it('derives the scanners from verify and audit.mjs, and a scanner added to either is noticed (proved, exhaustive over the derived list)', () => {
    const scripts = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts;
    const auditText = readFileSync(join(SUPPLY_CHAIN, 'audit.mjs'), 'utf8');
    const derived = scannersOf(scripts, auditText);
    assert.ok(derived.length >= 24, `derived ${derived.length} scanners`);
    for (const anchor of [
      'scripts/client-bundle-audit.mjs',
      'scripts/supply-chain/osv-scan.mjs',
      'apps/api/scripts/verify-schema.mjs',
    ]) {
      assert.ok(derived.includes(anchor), `${anchor} was not derived`);
    }
    const doctored = {
      ...scripts,
      verify: scripts.verify.replace('db:verify', 'db:verify test:new'),
      'test:new': 'node scripts/new-audit.mjs',
    };
    assert.ok(
      scannersOf(doctored, auditText).includes('scripts/new-audit.mjs'),
      'a new verify gate went unseen',
    );
    const unaccounted = derived.filter((file) => !CONTROLS.has(file));
    assert.deepEqual(unaccounted, [], 'these scanners have no test that feeds them an empty subject');
    assert.deepEqual(
      [...CONTROLS.keys()].filter((file) => !derived.includes(file)),
      [],
      'a control for no scanner',
    );
  });

  it('each named control exists (proved, exhaustive over the derived list)', () => {
    // The REFUSALS rows are run, message and all, by the first describe above.
    const named = [...CONTROLS.values()].filter((control) => control !== ON_EMPTY_REPOSITORY);
    assert.ok(named.length >= 12, `${named.length} named controls`);
    for (const [test, title] of named) {
      assert.ok(
        readFileSync(join(REPO_ROOT, test), 'utf8').includes(`'${title}'`),
        `${test}: no test '${title}'`,
      );
    }
  });
});
