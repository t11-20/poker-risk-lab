#!/usr/bin/env node
/**
 * Tests for `scripts/a11y-audit.mjs`: a run with no route to audit refuses. The audit is static, so
 * these need no browser, and they pass `--no-start` so no web app is started.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const GATE = resolve(dirname(fileURLToPath(import.meta.url)), 'a11y-audit.mjs');

function runGate(args) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [GATE, '--no-start', ...args], {
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.on('error', fail);
    child.on('exit', (code) => done({ code, output }));
  });
}

describe('an empty subject', () => {
  it('refuses a run that audited no route, rather than passing over nothing [empty subject: run]', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html lang="en"><title>gone</title></html>');
    });
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    try {
      const { port } = server.address();
      const { code, output } = await runGate([
        '--base-url',
        `http://127.0.0.1:${port}`,
        '--crawl-depth',
        '0',
      ]);
      assert.equal(code, 1, output);
      assert.match(output, /routes audited {6}0/u, output);
      assert.match(output, /FAIL — no route was audited at all\./u, output);
    } finally {
      await new Promise((closed) => server.close(closed));
    }
  });

  it('refuses an empty --routes before it contacts anything', async () => {
    const { code, output } = await runGate(['--base-url', 'http://127.0.0.1:1', '--routes', ',']);
    assert.equal(code, 1, output);
    assert.match(output, /--routes needs at least one route/u, output);
  });
});
