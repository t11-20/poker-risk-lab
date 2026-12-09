#!/usr/bin/env node
/**
 * `fixtures:check` reads the engine from `src/`, but `buildHandReview` reaches `poker-math` and
 * `poker-engine` through node_modules, which is `dist/`. A stale `dist/` must be refused, not compared
 * and called current (fix abd6c127). The stale build is served by a module hook, so no build output is
 * touched.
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
const REVIEW = join(REPO_ROOT, 'apps', 'api', 'src', 'review', 'build-review.ts');
const distOf = (pkg) => pathToFileURL(join(REPO_ROOT, 'packages', pkg, 'dist', 'index.js')).href;

const dataUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;

/** Runs `--check` with `pkg`'s dist replaced by `source`, which may import the real one as `?real`. */
function checkWithDist(pkg, source) {
  const hooks = `
    export async function load(url, context, next) {
      if (url !== ${JSON.stringify(distOf(pkg))}) return next(url, context);
      return { format: 'module', shortCircuit: true, source: ${JSON.stringify(source)} };
    }`;
  const register = `import { register } from 'node:module'; register(${JSON.stringify(dataUrl(hooks))});`;
  return spawnSync(process.execPath, ['--import', dataUrl(register), SCRIPT, '--check'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
}

const realOf = (pkg) => JSON.stringify(`${distOf(pkg)}?real`);

// The script reads legends.ts as text; changing it in memory leaves no scratch file for a web scan to race.
function checkWithChangedLegends(before, after) {
  const fixture = join(REPO_ROOT, 'apps', 'web', 'src', 'fixtures', 'legends.ts');
  const preload = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...rest) => {
      const text = read(file, ...rest);
      if (file !== ${JSON.stringify(fixture)}) return text;
      const before = ${JSON.stringify(before)};
      if (text.split(before).length !== 2) throw new Error('expected exactly one ' + before);
      return text.replace(before, ${JSON.stringify(after)});
    };
    syncBuiltinESMExports();`;
  return spawnSync(process.execPath, ['--import', dataUrl(preload), SCRIPT, '--check'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
}

describe('NEGATIVE CONTROL — Legends demo hole cards', () => {
  for (const [name, before, after] of [
    ['changed', "holeCards: ['Ah', 'Kh'],", "holeCards: ['Ac', 'Kh'],"],
    ['removed', "  holeCards: ['Ah', 'Kh'],\n", ''],
  ]) {
    it(`--check refuses a demo fixture whose hole cards were ${name}`, () => {
      const run = checkWithChangedLegends(before, after);
      assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /legends\.ts\s+HAND_COMPARISON_FIXTURE\.holeCards/u);
      assert.match(run.stderr, /--check: not rewriting/u);
    });
  }
});

// Read from the review's own import lines, so a name the script's walk missed shows up as a diff.
const REVIEW_IMPORTS = new Map();
for (const [, clause, pkg] of readFileSync(REVIEW, 'utf8').matchAll(
  /^import \{([^}]*)\} from '@prl\/([a-z-]+)';/gmu,
)) {
  const names = clause
    .split(',')
    .map((specifier) => specifier.trim())
    .filter((specifier) => specifier !== '' && !specifier.startsWith('type '))
    .map((specifier) => specifier.split(/\s+as\s+/u)[0]);
  REVIEW_IMPORTS.set(pkg, [...(REVIEW_IMPORTS.get(pkg) ?? []), ...names].sort());
}

describe('fixtures:check and a workspace dist that disagrees with its src', () => {
  it('still has the reason to look: the hand review reaches each package through dist', () => {
    assert.deepEqual([...REVIEW_IMPORTS.keys()].sort(), ['contracts', 'poker-engine', 'poker-math']);
    for (const pkg of REVIEW_IMPORTS.keys()) {
      assert.equal(pathToFileURL(createRequire(REVIEW).resolve(`@prl/${pkg}`)).href, distOf(pkg));
    }
  });

  it('passes the real builds, after probing every value the review imports from them', () => {
    const run = checkWithDist('poker-math', `export * from ${realOf('poker-math')};`);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /already the analysis the engine produces today/u);
    for (const [pkg, names] of REVIEW_IMPORTS) {
      assert.ok(names.length > 0, `read no value import of @prl/${pkg} from build-review.ts`);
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

  it('refuses a dist parseRange that has stopped removing blocked combinations', () => {
    const real = realOf('poker-math');
    const stale = `
      import * as real from ${real};
      export * from ${real};
      export const parseRange = (notation) => real.parseRange(notation);`;
    const run = checkWithDist('poker-math', stale);
    assert.equal(run.status, 78, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stderr, /dist disagrees with its src on parseRange\b/u);
  });
});
