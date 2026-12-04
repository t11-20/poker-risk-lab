#!/usr/bin/env node
/**
 * Tests for the `osv-vulnerability-scan` gate: a resolved graph with nothing in it is refused, since
 * querying OSV for zero versions finds zero advisories and reads as a clean result.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('an empty resolved graph', () => {
  it('refuses when pnpm list resolves no package, and queries and writes nothing', () => {
    // A copy, because REPO_ROOT is the script's own location and the gate writes its report there.
    const root = mkdtempSync(join(tmpdir(), 'prl-osv-empty-'));
    try {
      mkdirSync(join(root, 'scripts', 'supply-chain'), { recursive: true });
      for (const file of ['osv-scan.mjs', 'lib.mjs', 'osv-allowlist.json']) {
        copyFileSync(join(HERE, file), join(root, 'scripts', 'supply-chain', file));
      }
      mkdirSync(join(root, 'docs', 'sbom'), { recursive: true });
      mkdirSync(join(root, 'bin'));
      writeFileSync(join(root, 'bin', 'pnpm'), '#!/bin/sh\necho "[]"\n');
      chmodSync(join(root, 'bin', 'pnpm'), 0o755);

      const run = spawnSync(process.execPath, [join('scripts', 'supply-chain', 'osv-scan.mjs')], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, NO_COLOR: '1' },
        timeout: 60_000,
      });
      const out = `${run.stdout}${run.stderr}`;
      assert.notEqual(run.status, 0, `the gate passed a graph with nothing in it:\n${out}`);
      assert.match(out, /the OSV query examined nothing: `pnpm list` resolved 0 third-party package/u, out);
      assert.equal(existsSync(join(root, 'docs', 'sbom', 'osv-report.json')), false, 'a report was written');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
