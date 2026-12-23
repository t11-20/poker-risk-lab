#!/usr/bin/env node
/**
 * The API's hand-review and Legends comparison builders resolve workspace imports to `dist/`.
 * A module hook exercises the refusal path without editing build output.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(REPO_ROOT, 'scripts', 'regenerate-web-fixtures.mjs');
const REVIEW_ENTRIES = ['build-review.ts', 'build-comparison.ts'].map((file) =>
  join(REPO_ROOT, 'apps', 'api', 'src', 'review', file),
);
const distOf = (pkg) => pathToFileURL(join(REPO_ROOT, 'packages', pkg, 'dist', 'index.js')).href;

const dataUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;

function checkWithHook(hook) {
  const register = `import { register } from 'node:module'; register(${JSON.stringify(dataUrl(hook))});`;
  return spawnSync(process.execPath, ['--import', dataUrl(register), SCRIPT, '--check'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
}

/** Runs `--check` with `pkg`'s dist replaced by `source`, which may import the real one as `?real`. */
function checkWithDist(pkg, source) {
  return checkWithHook(`
    export async function load(url, context, next) {
      if (url !== ${JSON.stringify(distOf(pkg))}) return next(url, context);
      return { format: 'module', shortCircuit: true, source: ${JSON.stringify(source)} };
    }`);
}

const realOf = (pkg) => JSON.stringify(`${distOf(pkg)}?real`);

// Mutate the module in memory so a concurrent web source scan never sees a temporary .ts file.
function checkWithChangedLegends(before, after) {
  const fixture = pathToFileURL(join(REPO_ROOT, 'apps', 'web', 'src', 'fixtures', 'legends.ts')).href;
  return checkWithHook(`
    export async function load(url, context, next) {
      const loaded = await next(url, context);
      if (url !== ${JSON.stringify(fixture)}) return loaded;
      const source = Buffer.from(loaded.source).toString('utf8');
      const before = ${JSON.stringify(before)};
      if (source.split(before).length !== 2) throw new Error('expected exactly one ' + before);
      return { ...loaded, source: source.replace(before, ${JSON.stringify(after)}) };
    }`);
}

describe('NEGATIVE CONTROL — Legends demo fixture drift', () => {
  for (const [name, before, after] of [
    [
      'a derived figure',
      'confidenceHalfWidthPoints: 1.0024522057294534',
      'confidenceHalfWidthPoints: 1.1024522057294534',
    ],
    ['a hole card', "holeCards: ['Ah', 'Kh'],", "holeCards: ['Ac', 'Kh'],"],
  ]) {
    it(`--check refuses a fixture copy with ${name} changed`, () => {
      const run = checkWithChangedLegends(before, after);
      assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /legends\.ts\s+HAND_COMPARISON_FIXTURE/u);
      assert.match(run.stderr, /--check: not rewriting/u);
    });
  }
});

// Read the import lines independently so a name the script missed shows up as a diff. The review reaches
// `coach-task.ts` by a relative import.
const REVIEW_IMPORTS = new Map();
for (const entry of [...REVIEW_ENTRIES, join(REPO_ROOT, 'apps/api/src/workers/coach-task.ts')]) {
  for (const [, clause, pkg] of readFileSync(entry, 'utf8').matchAll(
    /^import \{([^}]*)\} from '@prl\/([a-z-]+)';/gmu,
  )) {
    const names = clause
      .split(',')
      .map((specifier) => specifier.trim())
      .filter((specifier) => specifier !== '' && !specifier.startsWith('type '))
      .map((specifier) => specifier.split(/\s+as\s+/u)[0]);
    REVIEW_IMPORTS.set(pkg, [...new Set([...(REVIEW_IMPORTS.get(pkg) ?? []), ...names])].sort());
  }
}

describe('fixtures:check and a workspace dist that disagrees with its src', () => {
  it('still has the reason to look: hand review and Legends comparison reach each package through dist', () => {
    assert.deepEqual([...REVIEW_IMPORTS.keys()].sort(), [
      'contracts',
      'poker-ai',
      'poker-engine',
      'poker-math',
    ]);
    for (const pkg of REVIEW_IMPORTS.keys()) {
      assert.equal(pathToFileURL(createRequire(REVIEW_ENTRIES[1]).resolve(`@prl/${pkg}`)).href, distOf(pkg));
    }
  });

  it('passes the real builds, after probing every value the review imports from them', () => {
    const run = checkWithDist('poker-math', `export * from ${realOf('poker-math')};`);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /already the analysis the engine produces today/u);
    for (const [pkg, names] of REVIEW_IMPORTS) {
      assert.ok(names.length > 0, `read no value import of @prl/${pkg} from the review builders`);
      assert.ok(
        run.stdout.includes(`@prl/${pkg} dist agrees with src on ${names.join(', ')}.\n`),
        `the script did not report probing exactly ${names.join(', ')} from @prl/${pkg}:\n${run.stdout}`,
      );
    }
  });

  for (const [pkg, names] of REVIEW_IMPORTS) {
    for (const name of names) {
      it(`refuses a ${pkg} dist whose ${name} differs from src, before comparing any fixture`, () => {
        const real = realOf(pkg);
        const stale = `
          import * as real from ${real};
          export * from ${real};
          const value = real.${name};
          const drift = (answer) =>
            Array.isArray(answer) ? [...answer, 'stale'] : { ...answer, stale: 1 };
          export const ${name} =
            typeof value === 'function'
              ? (...args) => drift(value(...args))
              : typeof value === 'number' ? value + 1 : String(value) + '-stale';`;
        const run = checkWithDist(pkg, stale);
        assert.equal(run.status, 78, `${run.stdout}\n${run.stderr}`);
        assert.match(
          run.stderr,
          new RegExp(`packages/${pkg}/dist disagrees with its src on ${name}\\b`, 'u'),
        );
      });
    }
  }

  it('refuses a poker-ai dist that drops the learner’s hole cards before reporting fixture drift', () => {
    const real = realOf('poker-ai');
    const stale = `
      import * as real from ${real};
      export * from ${real};
      export const buildHandComparison = (input) => ({ ...real.buildHandComparison(input), holeCards: null });`;
    const run = checkWithDist('poker-ai', stale);
    assert.equal(run.status, 78, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stderr, /packages\/poker-ai\/dist disagrees with its src on buildHandComparison\b/u);
    assert.doesNotMatch(run.stdout, /stale computed figures/u);
  });

  it('refuses a dist coachInputFor that has stopped removing blocked combinations', () => {
    const real = realOf('poker-math');
    const stale = `
      import * as real from ${real};
      export * from ${real};
      export const coachInputFor = (spot) => ({
        ...real.coachInputFor({ ...spot, board: [] }),
        board: spot.board,
      });`;
    const run = checkWithDist('poker-math', stale);
    assert.equal(run.status, 78, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stderr, /dist disagrees with its src on coachInputFor\b/u);
  });
});
