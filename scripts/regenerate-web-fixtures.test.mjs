#!/usr/bin/env node
/**
 * `fixtures:check` reads the engine from `src/`, but `buildHandReview` reaches `poker-math` through
 * node_modules, which is `dist/`. A stale `dist/` must be refused, not compared and called current
 * (fix abd6c127). The stale build is served by a module hook, so no build output is touched.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

describe('fixtures:check and a poker-math dist that disagrees with its src', () => {
  it('still has the reason to look: the hand review reaches poker-math through dist', () => {
    const review = join(REPO_ROOT, 'apps', 'api', 'src', 'review', 'build-review.ts');
    assert.equal(pathToFileURL(createRequire(review).resolve('@prl/poker-math')).href, DIST);
  });

  it('passes a dist that is the real build, served through the same hook', () => {
    const run = checkWithDist(`export * from ${REAL};`);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /already the analysis the engine produces today/u);
  });

  it('refuses a dist whose Coach report differs from src, before comparing any fixture', () => {
    const stale = `
      import * as real from ${REAL};
      export * from ${REAL};
      export const buildCoachReport = (input) => ({ ...real.buildCoachReport(input), stale: true });`;
    const run = checkWithDist(stale);
    assert.equal(run.status, 78, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stderr, /packages\/poker-math\/dist disagrees with its src/u);
  });
});
