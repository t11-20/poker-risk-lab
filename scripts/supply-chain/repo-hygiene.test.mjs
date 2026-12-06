#!/usr/bin/env node
/**
 * Each encoding detector in repo-hygiene.mjs gets one hostile file in a copy that already clears
 * the gate's floors. A detector that stops matching goes red here, and a pass over an empty tree
 * cannot: the copy is built to the floors the gate itself asserts.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** One of the forty-five sources. Every planted defect overwrites this file and no other. */
const SUBJECT = 'apps/api/src/file-0.ts';

/**
 * Nine `src/` trees and five sources each: the gate fails below nine trees or forty scanned files,
 * and below three container files. Meeting the floors is what makes a pass mean something.
 */
const TREES = [
  'apps/api/src',
  'apps/bot/src',
  'apps/web/src',
  'packages/content/src',
  'packages/contracts/src',
  'packages/poker-ai/src',
  'packages/poker-engine/src',
  'packages/poker-math/src',
  'packages/ui/src',
];
const FILES_PER_TREE = 5;
const CONTAINER_FILES = ['Dockerfile.api', 'Dockerfile.web', '.dockerignore'];
const GATE_FILES = ['repo-hygiene.mjs', 'lib.mjs'];
/** Checked for encoding but outside the Math.random scan, so `.json` and `.md` stay covered. */
const DATA_FILES = ['packages/content/data/sample.json', 'docs/note.md'];

const FLOORS = {
  checked: TREES.length * FILES_PER_TREE + CONTAINER_FILES.length + GATE_FILES.length + DATA_FILES.length,
  containers: CONTAINER_FILES.length,
  scanned: TREES.length * FILES_PER_TREE,
  trees: TREES.length,
};

const temporary = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

function cleanRepository() {
  const root = mkdtempSync(join(tmpdir(), 'prl-repo-hygiene-'));
  temporary.push(root);
  const gateDir = join(root, 'scripts', 'supply-chain');
  mkdirSync(gateDir, { recursive: true });
  for (const name of GATE_FILES) copyFileSync(join(HERE, name), join(gateDir, name));
  for (const name of CONTAINER_FILES) writeFileSync(join(root, name), `# fixture ${name}\n`);
  for (const name of DATA_FILES) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), name.endsWith('.json') ? '{"n": 1}\n' : '# note\n');
  }
  for (const tree of TREES) {
    // The web tree is .tsx, so a scan narrowed to .ts loses a tree's worth of files.
    const extension = tree === 'apps/web/src' ? 'tsx' : 'ts';
    for (let i = 0; i < FILES_PER_TREE; i++) {
      const full = join(root, tree, `file-${i}.${extension}`);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, `export const n${i} = ${i};\n`);
    }
  }
  return root;
}

function plant(root, contents) {
  writeFileSync(join(root, SUBJECT), contents);
}

function run(root) {
  const res = spawnSync(process.execPath, [join('scripts', 'supply-chain', 'repo-hygiene.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    timeout: 30_000,
  });
  return { status: res.status, out: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

function floorsOf(out) {
  const checked = /checked (\d+) first-party source files/u.exec(out);
  const containers = /(\d+) container file\(s\) \(Dockerfiles, \.dockerignore\) were among them/u.exec(out);
  const scanned = /scanned (\d+) source files across (\d+) src\/ trees/u.exec(out);
  assert.ok(checked && containers && scanned, `the gate did not report its floors:\n${out}`);
  return {
    checked: Number(checked[1]),
    containers: Number(containers[1]),
    scanned: Number(scanned[1]),
    trees: Number(scanned[2]),
  };
}

/** The copy still cleared every floor, and the only failure is the one this case planted. */
function assertCaught(root, message) {
  const { status, out } = run(root);
  assert.deepEqual(floorsOf(out), FLOORS, out);
  assert.equal(status, 1, out);
  assert.match(out, /repo-hygiene — 1 failure\(s\)/u, out);
  assert.match(out, message, out);
}

describe('repo-hygiene encoding detectors', () => {
  it('passes a clean copy and reports its file, container and scan counts', () => {
    const { status, out } = run(cleanRepository());
    assert.equal(status, 0, out);
    assert.deepEqual(floorsOf(out), FLOORS, out);
    assert.match(out, /✓ repo-hygiene — pass$/mu, out);
  });

  it('FAILS on a NUL byte and names the file', () => {
    const root = cleanRepository();
    plant(root, 'export const subject = "\u0000";\n');
    assertCaught(root, /NUL byte in apps\/api\/src\/file-0\.ts at 1:25/u);
  });

  it('FAILS on every C0 control except tab, LF and CR, and names the file', () => {
    // The bytes come from the C0 range, not the gate's allow-list, so widening that list goes red.
    const forbidden = [];
    for (let byte = 0x01; byte <= 0x1f; byte += 1) {
      if (byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
      forbidden.push(byte);
    }
    assert.equal(forbidden.length, 0x1f - 0x01 + 1 - 3);
    for (const byte of forbidden) {
      const root = cleanRepository();
      const hex = byte.toString(16).padStart(2, '0');
      plant(root, `export const subject = "${String.fromCharCode(byte)}";\n`);
      assertCaught(root, new RegExp(`control character 0x${hex} in apps/api/src/file-0\\.ts`, 'u'));
    }
  });

  it('FAILS on a DEL character and names the file', () => {
    const root = cleanRepository();
    plant(root, 'export const subject = "\u007f";\n');
    assertCaught(root, /DEL character in apps\/api\/src\/file-0\.ts at 1:25/u);
  });

  it('FAILS on invalid UTF-8 and names the file', () => {
    const root = cleanRepository();
    // 0xFF is not a UTF-8 byte. A string escape cannot spell a sequence the decoder must reject.
    plant(
      root,
      Buffer.concat([Buffer.from('export const subject = "'), Buffer.from([0xff]), Buffer.from('";\n')]),
    );
    assertCaught(root, /apps\/api\/src\/file-0\.ts is not valid UTF-8/u);
  });

  it('FAILS on a bidi override and names the file', () => {
    const root = cleanRepository();
    plant(root, 'export const subject = "\u202e";\n');
    assertCaught(
      root,
      /hidden\/bidi character U\+202E \(RIGHT-TO-LEFT OVERRIDE\) in apps\/api\/src\/file-0\.ts/u,
    );
  });

  it('FAILS on every UAX #9 bidi mark and five zero-width formatters, one file at a time', () => {
    // UAX #9 bidi marks (LRM, RLM, ALM, LRE-RLO, LRI-PDI) and Cf formatters ZWSP, ZWNJ, ZWJ, WJ, U+FEFF.
    const bidi = [0x200e, 0x200f, 0x061c];
    for (let cp = 0x202a; cp <= 0x202e; cp += 1) {
      bidi.push(cp);
    }
    for (let cp = 0x2066; cp <= 0x2069; cp += 1) {
      bidi.push(cp);
    }
    const zeroWidth = [0x200b, 0x200c, 0x200d, 0x2060, 0xfeff];
    const hidden = [...bidi, ...zeroWidth];
    assert.equal(hidden.length, 3 + (0x202e - 0x202a + 1) + (0x2069 - 0x2066 + 1) + zeroWidth.length);
    // Keep going after a miss so one gap cannot hide the next.
    const missed = [];
    for (const cp of hidden) {
      const root = cleanRepository();
      plant(root, `export const subject = "${String.fromCodePoint(cp)}";\n`);
      const hex = cp.toString(16).toUpperCase().padStart(4, '0');
      const message = new RegExp(
        `hidden/bidi character U\\+${hex} \\(.+\\) in apps/api/src/file-0\\.ts`,
        'u',
      );
      const { status, out } = run(root);
      if (status !== 1 || !message.test(out)) {
        missed.push(`U+${hex} status ${status}: ${out.trim()}`);
        continue;
      }
      assert.deepEqual(floorsOf(out), FLOORS, out);
      assert.match(out, /repo-hygiene — 1 failure\(s\)/u, out);
    }
    assert.deepEqual(missed, [], missed.join('\n'));
  });

  it('FAILS on a BOM after the first character and names the file', () => {
    const root = cleanRepository();
    plant(root, 'export const subject = "\uFEFF";\n');
    assertCaught(
      root,
      /hidden\/bidi character U\+FEFF \(ZERO WIDTH NO-BREAK SPACE \(BOM in the middle of a file\)\) in apps\/api\/src\/file-0\.ts/u,
    );
  });

  it('tolerates a BOM that is the first character of a file', () => {
    const root = cleanRepository();
    plant(root, '\uFEFFexport const subject = 1;\n');
    const { status, out } = run(root);
    assert.equal(status, 0, out);
    assert.deepEqual(floorsOf(out), FLOORS, out);
    assert.match(out, /✓ repo-hygiene — pass$/mu, out);
    assert.doesNotMatch(out, /U\+FEFF/u, out);
  });

  it('still scans the rest of a file that starts with a BOM', () => {
    const root = cleanRepository();
    plant(root, '\uFEFFexport const subject = "\u202e";\n');
    assertCaught(root, /hidden\/bidi character U\+202E .* in apps\/api\/src\/file-0\.ts/u);
  });

  it('checks .json and .md files, not only sources', () => {
    const json = cleanRepository();
    writeFileSync(join(json, DATA_FILES[0]), '{"n": "\u0000"}\n');
    assertCaught(json, /NUL byte in packages\/content\/data\/sample\.json/u);
    const md = cleanRepository();
    writeFileSync(join(md, DATA_FILES[1]), '# note\r\n');
    assertCaught(md, /CRLF or lone CR line endings in docs\/note\.md/u);
  });

  it('FAILS on CRLF line endings and names the file', () => {
    const root = cleanRepository();
    plant(root, 'export const subject = 1;\r\n');
    assertCaught(root, /CRLF or lone CR line endings in apps\/api\/src\/file-0\.ts/u);
  });

  it('FAILS on a lone CR and names the file', () => {
    const root = cleanRepository();
    plant(root, 'export const a = 1;\rexport const b = 2;\n');
    assertCaught(root, /CRLF or lone CR line endings in apps\/api\/src\/file-0\.ts/u);
  });
});

describe('repo-hygiene randomness ban and scan floors', () => {
  it('FAILS when a scanned source calls Math.random', () => {
    const root = cleanRepository();
    plant(root, 'export const subject = Math.random();\n');
    assertCaught(root, /Math\.random in apps\/api\/src\/file-0\.ts/u);
  });

  it('FAILS when a .tsx source calls Math.random', () => {
    const root = cleanRepository();
    writeFileSync(join(root, 'apps/web/src/file-0.tsx'), 'export const subject = Math.random();\n');
    assertCaught(root, /Math\.random in apps\/web\/src\/file-0\.tsx/u);
  });

  it('FAILS when one src/ tree is gone', () => {
    const root = cleanRepository();
    // Forty files remain, so this crosses the tree floor and not the scanned floor.
    rmSync(join(root, 'packages/ui/src'), { recursive: true });
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /repo-hygiene — 1 failure\(s\)/u, out);
    assert.match(out, /found only 8 src\/ trees to scan for Math\.random/u, out);
  });

  it('FAILS when one container file is gone', () => {
    const root = cleanRepository();
    rmSync(join(root, 'Dockerfile.web'));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /repo-hygiene — 1 failure\(s\)/u, out);
    assert.match(out, /only 2 container file\(s\) were encoding-checked/u, out);
  });

  it('FAILS when the Math.random scan is under forty files', () => {
    const root = cleanRepository();
    // Each tree keeps file-0, so this crosses the scanned floor and not the tree floor.
    for (const tree of ['packages/poker-math/src', 'packages/ui/src']) {
      for (let i = 1; i < FILES_PER_TREE; i++) rmSync(join(root, tree, `file-${i}.ts`));
    }
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /repo-hygiene — 1 failure\(s\)/u, out);
    assert.match(out, /the Math\.random scan matched only 37 files/u, out);
    assert.match(out, /scanned 37 source files across 9 src\/ trees/u, out);
  });
});
