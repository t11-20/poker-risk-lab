#!/usr/bin/env node
/**
 * Invariant 30: a gate's pass is over a non-empty subject, and the subject is the one named. Each
 * supply-chain gate below is spawned with `node`, as audit.mjs spawns it, in a copy of the repository
 * whose every input is present and empty, and must refuse for having examined nothing. Where a gate
 * exports the collector that names its subject, that set is compared with what git says is there.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix } from 'node:path';
import { after, before, describe, it } from 'node:test';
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
 * Stand-ins for the tools a gate shells out to, first on PATH so a machine with or without the real
 * ones runs the same case. Each answers only the question a gate asks before its sweep, and refuses
 * anything else, so it can never stand in for a scan.
 */
function writeFakeTools(root) {
  const tools = {
    pnpm: [
      'case "$1" in',
      '  list) echo "[]" ;;',
      '  config) echo "{}" ;;',
      '  *) echo "fixture pnpm has no answer for: $*" >&2; exit 1 ;;',
      'esac',
    ],
    trivy: [
      'if [ "$1" = "--version" ]; then echo "Version: 0.0.0-fixture"; exit 0; fi',
      'echo "fixture trivy refuses to scan: $*" >&2; exit 1',
    ],
  };
  mkdirSync(join(root, 'bin'), { recursive: true });
  for (const [name, lines] of Object.entries(tools)) {
    writeFileSync(join(root, 'bin', name), ['#!/bin/sh', ...lines, ''].join('\n'));
    chmodSync(join(root, 'bin', name), 0o755);
  }
}

function copyIn(root, files) {
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), join(root, file));
  }
}

/**
 * Every input a gate reads, present and empty: an empty lockfile, store, proxy and compose config, a
 * release manifest naming no image, no workflow, no source tree, no tracked file, a `pnpm list` that
 * reports no project and a `pnpm config` that reports no setting. The policy files that say what a
 * gate must demand are kept, so each gate gets as far as its sweep before it can refuse.
 */
function emptyRepository() {
  const root = mkdtempSync(join(tmpdir(), 'prl-gate-subjects-'));
  copyIn(root, [...filesToCopy(), 'pnpm-workspace.yaml', '.npmrc', 'deploy/signing/keyless-policy.json']);
  for (const dir of ['.github/workflows', 'node_modules/.pnpm', 'apps', 'packages', 'docs/sbom']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  writeFileSync(join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  mkdirSync(join(root, 'deploy', 'staging'), { recursive: true });
  writeFileSync(join(root, 'deploy', 'staging', 'release-manifest.json'), '{ "images": {} }\n');
  for (const config of ['deploy/staging/nginx.conf', ...COMPOSE_SOURCES])
    writeFileSync(join(root, config), '');
  writeFileSync(join(root, 'package.json'), '{ "name": "empty", "private": true }\n');
  writeFakeTools(root);
  const init = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  return root;
}

/**
 * Only the resolved graph is empty: the real lockfile, a store holding one package, and the container
 * files ioc-scan holds a floor on, so a gate that refuses here refuses for `pnpm list` alone.
 */
function emptyGraphRepository() {
  const root = mkdtempSync(join(tmpdir(), 'prl-gate-subjects-graph-'));
  copyIn(root, [
    ...filesToCopy(),
    'pnpm-workspace.yaml',
    '.npmrc',
    'package.json',
    'pnpm-lock.yaml',
    'Dockerfile.api',
    'Dockerfile.web',
    '.dockerignore',
  ]);
  const pkg = join(root, 'node_modules', '.pnpm', 'left-pad@1.3.0', 'node_modules', 'left-pad');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), '{ "name": "left-pad", "version": "1.3.0" }\n');
  mkdirSync(join(root, 'docs', 'sbom'), { recursive: true });
  writeFakeTools(root);
  return root;
}

function runGateIn(root, file) {
  const run = spawnSync(process.execPath, [join('scripts', 'supply-chain', file)], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, NO_COLOR: '1' },
    timeout: 60_000,
  });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

const AS_AUDIT_RUNS_IT = 'spawned with node, as security:audit spawns it';

/** What each gate must say when it examined nothing: the refusal, not any failure. */
const REFUSALS = [
  { file: 'policy-check.mjs', refusal: /policy setting not in effect: ignoreScripts = undefined/u },
  { file: 'repo-hygiene.mjs', refusal: /found only 0 src\/ trees to scan for Math\.random/u },
  { file: 'deny-list.mjs', refusal: /the on-disk deny check inspected 0 of 0 resolved package versions/u },
  { file: 'dep-shapes.mjs', refusal: /parsed zero package entries from the lockfile/u },
  { file: 'ioc-scan.mjs', refusal: /the IOC store sweep inspected 0 of 0 resolved package versions/u },
  { file: 'secret-scan.mjs', refusal: /git tracks no files here/u },
  { file: 'ci-pinning.mjs', refusal: /no workflow files found/u },
  { file: 'keyless-provenance.mjs', refusal: /no workflow files were read/u },
  { file: 'log-policy.mjs', refusal: /deploy\/staging\/nginx\.conf contains no nginx configuration/u },
  { file: 'provenance.mjs', refusal: /parsed zero packages from pnpm-lock\.yaml/u },
  {
    file: 'action-advisories.mjs',
    refusal: /found 0 action reference\(s\); this gate refuses to run below/u,
  },
  {
    file: 'container-scan.mjs',
    // security:audit reports this gate not applicable on an imageless manifest and never spawns it.
    how: 'spawned directly with an empty manifest and a stub trivy, as security:containers runs it',
    reached: /trivy 0\.0\.0-fixture/u,
    refusal: /release-manifest\.json names no images/u,
  },
  { file: 'osv-scan.mjs', refusal: /the OSV query examined nothing: `pnpm list` resolved 0/u },
  { file: 'sbom.mjs', refusal: /the SBOM examined nothing: `pnpm list` resolved 0/u },
];

/** The gates security:audit runs that the empty repository cannot reach, and why. */
const NOT_ON_EMPTY_REPOSITORY = new Map([
  [
    'image-provenance.mjs',
    'it verifies cosign signatures through a loopback registry; its own test feeds it a record naming no image',
  ],
]);

const EMPTY_GRAPH = /examined nothing: `pnpm list` resolved 0 third-party package versions/u;

const fixtures = [];
after(() => {
  for (const root of fixtures) rmSync(root, { recursive: true, force: true });
});

describe('invariant 30: a supply-chain gate given nothing to examine refuses (examples, one present-but-empty repository)', () => {
  const gates = new Set(auditGates());
  let fixture = null;
  const ran = [];
  before(() => {
    fixture = emptyRepository();
    fixtures.push(fixture);
  });

  it('every gate security:audit runs is a row here, or is named with the reason it is not', () => {
    assert.ok(gates.size >= 15, `read ${gates.size} gates out of audit.mjs`);
    for (const { file } of REFUSALS) assert.ok(gates.has(file), `${file} is not a gate security:audit runs`);
    assert.deepEqual(
      [...gates].filter((file) => !REFUSALS.some((row) => row.file === file)).sort(),
      [...NOT_ON_EMPTY_REPOSITORY.keys()].sort(),
    );
  });

  for (const { file, how, reached, refusal } of REFUSALS) {
    it(`${file}, ${how ?? AS_AUDIT_RUNS_IT}, exits non-zero and names the empty subject`, () => {
      const { status, out } = runGateIn(fixture, file);
      assert.notEqual(status, 0, `${file} passed a repository with nothing in it:\n${out}`);
      if (reached !== undefined) assert.match(out, reached, `${file} stopped before its sweep:\n${out}`);
      assert.match(out, refusal, `${file} failed, but not for having examined nothing:\n${out}`);
      ran.push(file);
    });
  }

  it('ran every row, so this was not a sweep of nothing', () => {
    assert.deepEqual(
      ran,
      REFUSALS.map(({ file }) => file),
    );
  });
});

describe('invariant 30: a gate that reads the resolved graph refuses an empty one on its own (examples, a populated lockfile and store)', () => {
  const graphGates = auditGates().filter((file) =>
    /\bresolvedGraph\(\)/u.test(readFileSync(join(SUPPLY_CHAIN, file), 'utf8')),
  );
  let fixture = null;
  before(() => {
    fixture = emptyGraphRepository();
    fixtures.push(fixture);
  });

  it('finds every gate that reads it', () => {
    for (const file of ['ioc-scan', 'deny-list', 'osv-scan', 'sbom', 'provenance', 'dep-shapes']) {
      assert.ok(graphGates.includes(`${file}.mjs`), `${file}.mjs no longer reads the resolved graph`);
    }
  });

  for (const file of graphGates) {
    it(`${file} refuses for the graph alone, and writes no report`, () => {
      const { status, out } = runGateIn(fixture, file);
      assert.notEqual(status, 0, `${file} passed an empty resolved graph:\n${out}`);
      assert.match(out, EMPTY_GRAPH, `${file} failed, but not for the empty graph:\n${out}`);
      assert.match(out, / — 1 failure\(s\)/u, `${file} failed for more than the empty graph:\n${out}`);
      assert.doesNotMatch(out, /parsed zero/u, `the lockfile half was empty too:\n${out}`);
      assert.doesNotMatch(out, /inspected 0 of/u, `the store half was empty too:\n${out}`);
      assert.deepEqual(readdirSync(join(fixture, 'docs', 'sbom')), [], `${file} wrote a report`);
    });
  }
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

/** Programs a script may run that are configured tools, not scanners this repository wrote. */
const TOOLS = new Set(['biome', 'tsc', 'next']);

/** Node options written with their value as the next word, so that word is not read as the script. */
const NODE_VALUE_FLAGS = new Set([
  '--import',
  '--require',
  '-r',
  '--env-file',
  '--env-file-if-exists',
  '--loader',
  '--experimental-loader',
  '--conditions',
  '-C',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-name-pattern',
  '--test-concurrency',
  '--test-timeout',
]);

const SCRIPT_PATH = /\.(?:mjs|cjs|js|mts|cts|ts|sh)$/u;

/** Splits a package.json command into simple commands of words, refusing any shell it cannot read. */
function simpleCommands(command) {
  const commands = [[]];
  let word = null;
  let quote = null;
  const end = () => {
    if (word !== null) commands.at(-1).push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (quote !== null) {
      if (c === quote) quote = null;
      else if (quote === '"' && '$`\\'.includes(c))
        throw new Error(`cannot classify \`${c}\` in: ${command}`);
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= '';
    } else if (/\s/u.test(c)) {
      end();
    } else if (c === ';' || c === '|' || (c === '&' && command[i + 1] === '&')) {
      end();
      if (command[i + 1] === c) i += 1;
      commands.push([]);
    } else if ('&$`()<>\\{}'.includes(c)) {
      throw new Error(`cannot classify \`${c}\` in: ${command}`);
    } else {
      word = (word ?? '') + c;
    }
  }
  if (quote !== null) throw new Error(`unterminated quote in: ${command}`);
  end();
  return commands.filter((words) => words.length > 0);
}

/** The workspace projects `pnpm -r` and `--filter` can reach, read from pnpm-workspace.yaml. */
function workspaceProjects() {
  const yaml = readFileSync(join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8');
  const globs = /^packages:\n((?:\s+-\s+\S+\n)+)/mu.exec(yaml)?.[1] ?? '';
  const projects = [];
  for (const glob of globs.matchAll(/-\s+(\S+)\/\*$/gmu)) {
    for (const name of readdirSync(join(REPO_ROOT, glob[1]))) {
      const manifest = join(REPO_ROOT, glob[1], name, 'package.json');
      if (!existsSync(manifest)) continue;
      const { name: label, scripts = {} } = JSON.parse(readFileSync(manifest, 'utf8'));
      projects.push({ dir: `${glob[1]}/${name}`, label, scripts });
    }
  }
  return projects;
}

/**
 * Every scanner the release gate runs: each script file `verify` reaches through every command of every
 * chain, and the gates audit.mjs runs. `pnpm -r` and `--filter` visit the script in every project that
 * defines it, a superset, so a scanner is never missed; a command it cannot classify throws.
 */
function scannersOf({ root, projects, auditText }) {
  const verify =
    /for gate in ([^;]+);/u
      .exec(root.scripts.verify ?? '')?.[1]
      ?.trim()
      .split(/\s+/u) ?? [];
  if (verify.length === 0) throw new Error('read no gate out of verify');
  const found = new Set();
  const seen = new Set();
  const visit = (project, name) => {
    const key = `${project.dir}#${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    const command = project.scripts[name];
    if (command === undefined)
      throw new Error(`verify reaches ${name}, which ${project.label} does not define`);
    for (const words of simpleCommands(command)) classify(project, name, words);
  };
  const fileIn = (project, path) => {
    if (path.startsWith('/'))
      throw new Error(`${project.label} ${path}: an absolute path is not this repo's`);
    return posix.normalize(posix.join(project.dir, path));
  };
  const classify = (project, name, words) => {
    const unclassified = () => new Error(`${project.label} ${name}: cannot classify \`${words.join(' ')}\``);
    let at = 0;
    while (/^[A-Za-z_]\w*=/u.test(words[at] ?? '')) at += 1;
    const [program, ...rest] = words.slice(at);
    if (program === 'pnpm') {
      let everywhere = false;
      let i = 0;
      for (; rest[i]?.startsWith('-'); i += 1) {
        if (rest[i] === '-r' || rest[i] === '--recursive' || rest[i].startsWith('--filter='))
          everywhere = true;
        else if (rest[i] === '--filter' || rest[i] === '-F') {
          everywhere = true;
          i += 1;
        } else throw unclassified();
      }
      const script = rest[i] === 'run' ? rest[i + 1] : rest[i];
      if (script === undefined) throw unclassified();
      if (!everywhere) return visit(project, script);
      const reached = [root, ...projects].filter((p) => p.scripts[script] !== undefined);
      if (reached.length === 0) throw new Error(`${project.label} ${name}: no project defines ${script}`);
      for (const p of reached) visit(p, script);
      return;
    }
    if (program === 'node') {
      let i = 0;
      let isTestRunner = false;
      for (; rest[i]?.startsWith('-'); i += 1) {
        if (['-e', '--eval', '-p', '--print'].includes(rest[i])) throw unclassified();
        if (rest[i] === '--test') isTestRunner = true;
        if (NODE_VALUE_FLAGS.has(rest[i])) i += 1;
      }
      if (isTestRunner) return;
      if (!SCRIPT_PATH.test(rest[i] ?? '')) throw unclassified();
      found.add(fileIn(project, rest[i]));
      return;
    }
    if (program === 'bash' || program === 'sh') {
      if (!SCRIPT_PATH.test(rest[0] ?? '')) throw unclassified();
      found.add(fileIn(project, rest[0]));
      return;
    }
    if (program?.includes('/') && SCRIPT_PATH.test(program)) {
      found.add(fileIn(project, program));
      return;
    }
    if (TOOLS.has(program)) return;
    throw unclassified();
  };
  for (const gate of verify) visit(root, gate);
  for (const match of auditText.matchAll(/file: '([^']+)'/gu)) found.add(`scripts/supply-chain/${match[1]}`);
  return [...found].sort();
}

/**
 * How each scanner proves it refuses an empty subject. `run` spawns the scanner on one, and `verdict`
 * calls the exported function the scanner's exit is decided by. Any other kind says why neither fits.
 */
const CONTROLS = new Map([
  ...REFUSALS.map(({ file }) => [`scripts/supply-chain/${file}`, { kind: 'empty-repository' }]),
  [
    'scripts/supply-chain/image-provenance.mjs',
    {
      kind: 'run',
      test: 'scripts/supply-chain/image-provenance.test.mjs',
      title: 'FAILS on a signature record that names no images [empty subject: run]',
    },
  ],
  [
    'apps/api/scripts/verify-schema.mjs',
    {
      kind: 'run',
      test: 'apps/api/test/coverage-verify-schema.test.ts',
      title:
        'fails against a database with no schema at all, rather than finding nothing to complain about [empty subject: run]',
    },
  ],
  [
    'scripts/check-contrast.mjs',
    {
      kind: 'run',
      test: 'scripts/check-contrast.test.mjs',
      title:
        'PASS 3 refuses a sweep that composited no text, rather than passing over nothing [empty subject: run]',
    },
  ],
  [
    'scripts/a11y-audit.mjs',
    {
      kind: 'run',
      test: 'scripts/a11y-audit.test.mjs',
      title: 'refuses a run that audited no route, rather than passing over nothing [empty subject: run]',
    },
  ],
  [
    'scripts/keyboard-audit.mjs',
    {
      kind: 'verdict',
      fn: 'keyboardVerdict',
      test: 'scripts/keyboard-audit.test.mjs',
      title: 'refuses a run in which no check passed, though none failed [empty subject: verdict]',
    },
  ],
  [
    'scripts/client-bundle-audit.mjs',
    {
      kind: 'verdict',
      fn: 'audit',
      test: 'scripts/client-bundle-audit.test.mjs',
      title: 'refuses a sweep of nothing [empty subject: verdict]',
    },
  ],
  [
    'scripts/text-layout-audit.mjs',
    {
      kind: 'verdict',
      fn: 'coverageFailures',
      test: 'scripts/text-layout-audit.test.mjs',
      title: 'refuses a sweep that asked for nothing, or reports no matrix at all [empty subject: verdict]',
    },
  ],
  [
    'scripts/csp-negative-control.mjs',
    {
      kind: 'verdict',
      fn: 'buildVerdict',
      test: 'scripts/csp-negative-control.test.mjs',
      title: 'buildVerdict fails on an empty record with both reasons [empty subject: verdict]',
    },
  ],
  [
    'scripts/age-gate-audit.mjs',
    {
      kind: 'verdict',
      fn: 'buildVerdict',
      test: 'scripts/age-gate-audit.test.mjs',
      title: 'buildVerdict refuses a run that never refused anything [empty subject: verdict]',
    },
  ],
  [
    'scripts/supply-chain/audit.mjs',
    {
      kind: 'inventory',
      test: 'scripts/supply-chain/audit.test.mjs',
      title: 'runs every gate script in the directory [empty subject: inventory]',
      why: 'its subject is the GATES list in its own source, which the control holds to the non-empty set of gate scripts on disk',
    },
  ],
  [
    'scripts/ax-tree-audit.mjs',
    {
      kind: 'per-check',
      test: 'scripts/ax-assertions.test.mjs',
      title:
        'refuses a sweep that found almost nothing, rather than reporting a clean background [empty subject: per-check]',
      why: "its run-level `passed === 0` refusal is inline in main(), which needs Chrome, an API and test:ax's fixed ports; this is one assertion's verdict over an almost empty sweep",
    },
  ],
]);

const KINDS = new Set(['empty-repository', 'run', 'verdict', 'inventory', 'per-check']);

/** What is wrong with a control's claim about its kind, read from the test and the scanner's source. */
function controlProblems(scanner, control) {
  if (!KINDS.has(control.kind)) return [`${scanner}: unknown control kind ${control.kind}`];
  if (control.kind === 'empty-repository') return [];
  const problems = [];
  const test = readFileSync(join(REPO_ROOT, control.test), 'utf8');
  if (!test.includes(`'${control.title}'`)) problems.push(`${control.test}: no test '${control.title}'`);
  if (!control.title.endsWith(`[empty subject: ${control.kind}]`)) {
    problems.push(`${control.test}: '${control.title}' does not carry [empty subject: ${control.kind}]`);
  }
  if (control.kind === 'run') {
    // The scanner's file name as a path argument, not as an import, and a process to run it in.
    const spawner = /import \{[^}]*\b(?:spawn|spawnSync|execFile)\b[^}]*\} from 'node:child_process'/u;
    if (!test.includes(`'${basename(scanner)}'`) || !spawner.test(test)) {
      problems.push(`${control.test} never spawns ${basename(scanner)}, so it cannot be a run of it`);
    }
  } else if (control.kind === 'verdict') {
    const source = readFileSync(join(REPO_ROOT, scanner), 'utf8');
    const fn = control.fn ?? '';
    const defined = new RegExp(`^export (?:async )?function ${fn}\\(`, 'mu').test(source);
    const calls = source.match(new RegExp(`(?<!function )\\b${fn}\\(`, 'gu'))?.length ?? 0;
    if (!defined || calls === 0) problems.push(`${scanner} does not export and itself call ${fn}()`);
    const imported = new RegExp(`import \\{[^}]*\\b${fn}\\b[^}]*\\} from '[^']*/${basename(scanner)}'`, 'u');
    if (!imported.test(test))
      problems.push(`${control.test} does not import ${fn} from ${basename(scanner)}`);
  } else if ((control.why ?? '').length < 40) {
    problems.push(`${scanner}: a ${control.kind} control must say why neither a run nor a verdict fits`);
  }
  return problems;
}

function realScanners() {
  const scripts = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts;
  return scannersOf({
    root: { dir: '.', label: 'package.json', scripts },
    projects: workspaceProjects(),
    auditText: readFileSync(join(SUPPLY_CHAIN, 'audit.mjs'), 'utf8'),
  });
}

describe('invariant 30: the release gate scanners are derived from every command shape (examples, one script per shape)', () => {
  const project = { dir: 'apps/api', label: '@prl/api', scripts: { audit: 'node scripts/api-audit.mjs' } };
  const derive = (scripts) =>
    scannersOf({
      root: {
        dir: '.',
        label: 'package.json',
        scripts: { verify: `for gate in ${Object.keys(scripts).join(' ')}; do x; done`, ...scripts },
      },
      projects: [project],
      auditText: '',
    });

  const SHAPES = [
    ['bash scripts/x.sh', ['scripts/x.sh']],
    ['node packages/x/audit.mjs', ['packages/x/audit.mjs']],
    ['node tools/x.mjs', ['tools/x.mjs']],
    ['node ./scripts/dot.mjs', ['scripts/dot.mjs']],
    ['node scripts/typed.ts', ['scripts/typed.ts']],
    ['node --test-reporter=spec scripts/flagged.mjs', ['scripts/flagged.mjs']],
    ['node --env-file .env scripts/spaced.mjs --start', ['scripts/spaced.mjs']],
    ['PRL_X=1 node scripts/env.mjs', ['scripts/env.mjs']],
    ['./scripts/direct.sh', ['scripts/direct.sh']],
    ['pnpm --filter @prl/api audit', ['apps/api/scripts/api-audit.mjs']],
    ['pnpm -r audit', ['apps/api/scripts/api-audit.mjs']],
    [
      "node scripts/a.mjs; node scripts/b.mjs || node scripts/c.mjs && node 'scripts/d.mjs'",
      ['scripts/a.mjs', 'scripts/b.mjs', 'scripts/c.mjs', 'scripts/d.mjs'],
    ],
    ["node --test 'scripts/**/*.test.mjs' && biome check . && tsc -p x --noEmit && next build", []],
  ];
  for (const [command, expected] of SHAPES) {
    it(`derives ${JSON.stringify(expected)} from \`${command}\``, () => {
      assert.deepEqual(derive({ g: command }), expected);
    });
  }

  const REFUSED = [
    'curl https://example.invalid',
    'node -e "process.exit(0)"',
    'node scripts/x.mjs > out.txt',
    'node $(echo scripts/x.mjs)',
    'node scripts/x.mjs &',
    'pnpm exec tool',
    'pnpm run missing',
    'node --title name scripts/x.mjs',
    "node 'scripts/x.mjs",
  ];
  for (const command of REFUSED) {
    it(`refuses to classify \`${command}\``, () => {
      assert.throws(() => derive({ g: command }), /cannot classify|does not define|unterminated/u);
    });
  }

  it('derives the real package.json without a command it cannot classify, and notices a new gate', () => {
    const derived = realScanners();
    assert.ok(derived.length >= 24, `derived ${derived.length} scanners`);
    for (const anchor of [
      'scripts/client-bundle-audit.mjs',
      'scripts/supply-chain/osv-scan.mjs',
      'apps/api/scripts/verify-schema.mjs',
    ]) {
      assert.ok(derived.includes(anchor), `${anchor} was not derived`);
    }
    const scripts = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts;
    const doctored = scannersOf({
      root: {
        dir: '.',
        label: 'package.json',
        scripts: {
          ...scripts,
          verify: scripts.verify.replace('db:verify', 'db:verify test:new'),
          'test:new': 'node scripts/new-audit.mjs',
        },
      },
      projects: workspaceProjects(),
      auditText: '',
    });
    assert.ok(doctored.includes('scripts/new-audit.mjs'), 'a new verify gate went unseen');
  });
});

describe('invariant 30: every scanner the release gate runs refuses an empty subject', () => {
  it('has a control for each derived scanner and none for a scanner it does not run (proved, exhaustive over the derived list)', () => {
    const derived = realScanners();
    const unaccounted = derived.filter((file) => !CONTROLS.has(file));
    assert.deepEqual(unaccounted, [], 'these scanners have no test that feeds them an empty subject');
    assert.deepEqual(
      [...CONTROLS.keys()].filter((file) => !derived.includes(file)),
      [],
      'a control for no scanner',
    );
  });

  it('each control is the kind it claims, read from the test and the scanner (proved, exhaustive over the controls)', () => {
    // The empty-repository rows are run, message and all, by the first describe above.
    const named = [...CONTROLS].filter(([, control]) => control.kind !== 'empty-repository');
    assert.ok(named.length >= 11, `${named.length} named controls`);
    assert.deepEqual(
      named.flatMap(([scanner, control]) => controlProblems(scanner, control)),
      [],
    );
  });

  it('a control that claims the wrong kind is caught (examples, three misclaims)', () => {
    const keyboard = CONTROLS.get('scripts/keyboard-audit.mjs');
    const contrast = CONTROLS.get('scripts/check-contrast.mjs');
    const ax = CONTROLS.get('scripts/ax-tree-audit.mjs');
    const claim = (scanner, control, kind) =>
      controlProblems(scanner, {
        ...control,
        kind,
        title: control.title.replace(/\w+-?\w*\]$/u, `${kind}]`),
      });
    assert.match(
      claim('scripts/keyboard-audit.mjs', keyboard, 'run').join('\n'),
      /never spawns keyboard-audit/u,
    );
    assert.match(
      claim('scripts/check-contrast.mjs', { ...contrast, fn: 'main' }, 'verdict').join('\n'),
      /does not export and itself call main\(\)/u,
    );
    assert.match(
      controlProblems('scripts/ax-tree-audit.mjs', { ...ax, why: 'because' }).join('\n'),
      /must say why neither a run nor a verdict fits/u,
    );
  });
});
