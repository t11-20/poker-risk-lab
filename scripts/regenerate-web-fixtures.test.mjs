#!/usr/bin/env node
/**
 * `fixtures:check` reads the engine from `src/`, but `buildHandReview` reaches `poker-math` through
 * node_modules, which is `dist/`. A stale `dist/` must be refused, not compared and called current
 * (fix abd6c127). The stale build is served by a module hook, so no build output is touched.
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
const DIST = pathToFileURL(join(REPO_ROOT, 'packages', 'poker-math', 'dist', 'index.js')).href;

const dataUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;

/** Runs `--check` with `poker-math/dist` replaced by `source`, which may import the real one as `?real`. */
function checkWithDist(source) {
  const hooks = `
    export async function load(url, context, next) {
      if (url !== ${JSON.stringify(DIST)}) return next(url, context);
      return { format: 'module', shortCircuit: true, source: ${JSON.stringify(source)} };
    }`;
  const register = `import { register } from 'node:module'; register(${JSON.stringify(dataUrl(hooks))});`;
  return spawnSync(process.execPath, ['--import', dataUrl(register), SCRIPT, '--check'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
}

const REAL = JSON.stringify(`${DIST}?real`);

// Read from the review's own import line, so a name the script's walk missed shows up as a diff.
const REVIEW_IMPORTS = [
  ...readFileSync(join(REPO_ROOT, 'apps', 'api', 'src', 'review', 'build-review.ts'), 'utf8').matchAll(
    /^import \{([^}]*)\} from '@prl\/poker-math';/gmu,
  ),
]
  .flatMap((match) => match[1].split(','))
  .map((name) => name.trim())
  .filter(Boolean)
  .sort();

describe('fixtures:check and a poker-math dist that disagrees with its src', () => {
  it('still has the reason to look: the hand review reaches poker-math through dist', () => {
    const review = join(REPO_ROOT, 'apps', 'api', 'src', 'review', 'build-review.ts');
    assert.equal(pathToFileURL(createRequire(review).resolve('@prl/poker-math')).href, DIST);
  });

  it('passes a dist that is the real build, after probing every poker-math value the review imports', () => {
    const run = checkWithDist(`export * from ${REAL};`);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /already the analysis the engine produces today/u);
    assert.ok(REVIEW_IMPORTS.length > 0, 'read no value import of @prl/poker-math from build-review.ts');
    assert.match(run.stdout, new RegExp(`dist agrees with src on ${REVIEW_IMPORTS.join(', ')}\\.`, 'u'));
  });

  for (const name of REVIEW_IMPORTS) {
    it(`refuses a dist whose ${name} differs from src, before comparing any fixture`, () => {
      const stale = `
        import * as real from ${REAL};
        export * from ${REAL};
        export const ${name} = (...args) => {
          const answer = real.${name}(...args);
          return Array.isArray(answer) ? [...answer, 'stale'] : { ...answer, stale: true };
        };`;
      const run = checkWithDist(stale);
      assert.equal(run.status, 78, `${run.stdout}\n${run.stderr}`);
      assert.match(run.stderr, new RegExp(`dist disagrees with its src on ${name}\\b`, 'u'));
    });
  }

  it('refuses a dist parseRange that has stopped removing blocked combinations', () => {
    const stale = `
      import * as real from ${REAL};
      export * from ${REAL};
      export const parseRange = (notation) => real.parseRange(notation);`;
    const run = checkWithDist(stale);
    assert.equal(run.status, 78, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stderr, /dist disagrees with its src on parseRange\b/u);
  });
});
