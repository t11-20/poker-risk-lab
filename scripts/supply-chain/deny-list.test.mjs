#!/usr/bin/env node
/**
 * Tests for the `deny-list` gate: it fires on an entry that cannot occur in the current graph, and
 * its on-disk half does not pass over a missing store.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DENIED_NAMES, DENIED_SCOPES, denyReason } from './denied-packages.mjs';
import { checkInstalledStore, checkResolvedGraph } from './deny-list.mjs';
import { Gate } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

function failureText(gate) {
  return gate.failures.map((f) => `${f.message} ${f.detail ?? ''}`).join('\n');
}

describe('denied names and scopes', () => {
  it('FAILS on a denied package reached transitively', () => {
    const gate = new Gate('t');
    checkResolvedGraph(
      gate,
      new Map([
        ['fastify@5.11.3', { name: 'fastify', importers: new Set(['@prl/api']) }],
        ['keyv@5.7.0', { name: 'keyv', importers: new Set(['@prl/api']) }],
      ]),
    );
    assert.equal(gate.failures.length, 1);
    assert.match(failureText(gate), /denied package in resolved graph: keyv@5\.7\.0/);
    assert.match(failureText(gate), /reached from: @prl\/api/);
  });

  it('FAILS on any member of a denied scope, at any version', () => {
    for (const name of ['@antv/g2', '@cacheable/node-cache', '@tanstack/react-query']) {
      const gate = new Gate('t');
      checkResolvedGraph(gate, new Map([[`${name}@1.2.3`, { name, importers: new Set(['@prl/web']) }]]));
      assert.equal(gate.failures.length, 1, `${name} was not denied`);
    }
  });

  it('FAILS on a denied package that is on disk but somehow absent from the graph', () => {
    const gate = new Gate('t');
    checkInstalledStore(
      gate,
      new Map([['keyv@5.7.0', { manifest: { name: 'keyv' }, manifestPath: '/x/package.json', dir: '/x' }]]),
    );
    assert.match(failureText(gate), /denied package on disk: keyv@5\.7\.0/);
  });

  it('FAILS on an unparseable package.json in the store', () => {
    const gate = new Gate('t');
    checkInstalledStore(
      gate,
      new Map([
        ['UNPARSEABLE:/x/package.json', { manifest: null, manifestPath: '/x/package.json', dir: '/x' }],
      ]),
    );
    assert.match(failureText(gate), /unparseable package\.json in the installed store/);
  });

  it('lets an ordinary package through, so the list is not matching everything', () => {
    const gate = new Gate('t');
    checkResolvedGraph(
      gate,
      new Map([['fastify@5.11.3', { name: 'fastify', importers: new Set(['@prl/api']) }]]),
    );
    assert.deepEqual(gate.failures, []);
  });
});

describe("coverage of the campaign named in the repository's own sources", () => {
  it('denies every ecosystem the advisory snapshot names', () => {
    // Snapshot §1 names TanStack, Mistral AI and OpenSearch.
    for (const scope of ['@antv/', '@tanstack/', '@mistralai/', '@opensearch-project/', '@cacheable/']) {
      assert.ok(DENIED_SCOPES.has(scope), `${scope} is named in the cited sources but not denied`);
    }
    for (const name of ['keyv', 'echarts-for-react', 'size-sensor', 'timeago.js', 'jest-canvas-mock']) {
      assert.ok(DENIED_NAMES.has(name), `${name} is named in the snapshot but not denied`);
    }
  });

  it('records a reason for every entry, so a future maintainer can judge an unblock', () => {
    for (const [name, reason] of DENIED_NAMES) {
      assert.ok(typeof reason === 'string' && reason.length > 10, `${name} has no usable reason`);
    }
    for (const [scope, reason] of DENIED_SCOPES) {
      assert.ok(typeof reason === 'string' && reason.length > 10, `${scope} has no usable reason`);
    }
  });

  it('does not deny anything this repository actually depends on', () => {
    // If this fails, the dependency goes, not the deny-list entry.
    for (const name of ['fastify', 'react', 'next', 'typescript', 'postgres', 'toad-cache']) {
      assert.equal(denyReason(name), null, `${name} is a real dependency and must not be denied`);
    }
  });
});

describe('an empty resolved graph', () => {
  it('refuses when pnpm list resolves no package, though the store half has something to read', () => {
    // A store with one package, so only the resolved-graph half is empty and the store half passes.
    const root = mkdtempSync(join(tmpdir(), 'prl-deny-empty-'));
    try {
      mkdirSync(join(root, 'scripts', 'supply-chain'), { recursive: true });
      for (const file of ['deny-list.mjs', 'denied-packages.mjs', 'lib.mjs']) {
        copyFileSync(join(HERE, file), join(root, 'scripts', 'supply-chain', file));
      }
      const pkg = join(root, 'node_modules', '.pnpm', 'left-pad@1.3.0', 'node_modules', 'left-pad');
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, 'package.json'), '{ "name": "left-pad", "version": "1.3.0" }\n');
      mkdirSync(join(root, 'bin'));
      writeFileSync(join(root, 'bin', 'pnpm'), '#!/bin/sh\necho "[]"\n');
      chmodSync(join(root, 'bin', 'pnpm'), 0o755);

      const run = spawnSync(process.execPath, [join('scripts', 'supply-chain', 'deny-list.mjs')], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, NO_COLOR: '1' },
        timeout: 60_000,
      });
      const out = `${run.stdout}${run.stderr}`;
      assert.notEqual(run.status, 0, `the gate passed a graph with nothing in it:\n${out}`);
      assert.match(
        out,
        /the resolved-graph deny check examined nothing: `pnpm list` resolved 0 third-party package/u,
        out,
      );
      assert.match(out, /installed store: 1 package versions on disk/u, out);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
