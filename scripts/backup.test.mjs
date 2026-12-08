#!/usr/bin/env node
/**
 * Tests for scripts/backup.mjs: retention, the encrypted container, the manifest signature and every
 * refusal. Each negative control is paired with a positive one, so a detector that always fires fails.
 *
 * No PostgreSQL is needed: `create` runs against fake psql, pg_dump and pg_dumpall on PATH. The real
 * tools, pg_restore and the row census are exercised by the drill in docs/production/backup-restore.md.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  archiveHeader,
  archiveStamp,
  assessRestoreSafety,
  BackupError,
  CHUNK_BYTES,
  canonicalJson,
  compareCensus,
  decodeKeyMaterial,
  decryptFrames,
  deepVerifyResults,
  encryptFrames,
  FRESHNESS_METRIC,
  freshnessExposition,
  isPlainArchiveFileName,
  isSafeDatabaseName,
  manifestSignature,
  manifestSignatureValid,
  neutraliseGrantedBy,
  parseArgs,
  readInventory,
  readStrays,
  resolveDirectory,
  resolveMetricsFile,
  selectForRetention,
  sourceDatabaseOf,
  sourceDatabases,
  strayArchiveFiles,
  unsafeArchiveFileNames,
  weekBucket,
  writeFreshness,
} from './backup.mjs';

// Root ignores directory permissions, so a chmod cannot make a removal or a stat fail.
const asRoot = process.getuid?.() === 0;
const ROOT_SKIP = 'running as root, which ignores directory permissions';

const MATERIAL = Buffer.alloc(32, 7);
const OTHER_MATERIAL = Buffer.alloc(32, 9);

async function collect(iterable) {
  const parts = [];
  for await (const chunk of iterable) parts.push(chunk);
  return Buffer.concat(parts);
}

async function seal(
  plaintext,
  { archive = 'prl-test-20260822T000000Z', payload = 'database', salt = Buffer.alloc(32, 1) } = {},
) {
  const header = archiveHeader({ archive, payload, salt, noncePrefix: Buffer.alloc(4, 2) });
  let digest = null;
  const bytes = await collect(
    encryptFrames([plaintext], { material: MATERIAL, header, report: (r) => (digest = r) }),
  );
  return { bytes, digest, header };
}

const open = (bytes, material = MATERIAL) => collect(decryptFrames([bytes], { material }));

// Uses `canonicalJson` because that is what the writer serialises with.
const frameRegionStart = (header) => 8 + 4 + Buffer.byteLength(canonicalJson(header), 'utf8');

function backupAt(iso, { good = true, id = null, source = null } = {}) {
  return {
    id: id ?? `prl-${source ?? 'test'}-${iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}`,
    createdAt: iso,
    createdAtMs: Date.parse(iso),
    manifestPath: `/nowhere/${iso}.manifest.json`,
    manifest: source === null ? { files: [] } : { files: [], source: { database: source } },
    bytes: 1024,
    signatureOk: good,
    problems: good ? [] : ['manifest signature does not verify'],
    good,
  };
}

function dailySeries(days, endIso = '2026-08-22T02:00:00.000Z') {
  const end = Date.parse(endIso);
  const out = [];
  for (let i = days - 1; i >= 0; i--) out.push(backupAt(new Date(end - i * 86400000).toISOString()));
  return out;
}

const POLICY = { daily: 7, weekly: 4, monthly: 6 };
const idsOf = (list) => list.map((entry) => entry.id);

describe('applying cluster globals', () => {
  // The exact tail of this cluster's `pg_dumpall --globals-only`, decrypted from a real archive.
  const GLOBALS = [
    'CREATE ROLE prl_app;',
    "ALTER ROLE prl_api WITH LOGIN PASSWORD 'SCRAM-SHA-256$4096:notarealverifier';",
    'GRANT prl_app TO prl_api WITH INHERIT TRUE GRANTED BY poker;',
    'GRANT prl_migrator TO prl_deployer WITH INHERIT TRUE GRANTED BY poker;',
  ].join('\n');

  it('NEGATIVE CONTROL: the GRANTED BY clause PostgreSQL 16 refuses is removed', () => {
    // Measured on a fresh postgres:16-bookworm with the command from disaster-recovery.md §5.4, the raw
    // GRANTED BY clauses fail with `permission denied to grant privileges as role "poker"` and leave the
    // roles with zero memberships.
    const { sql, stripped } = neutraliseGrantedBy(GLOBALS);
    assert.equal(stripped, 2, 'both membership grants must be rewritten');
    assert.doesNotMatch(sql, /GRANTED BY/i, 'no clause may survive; one is enough to fail the restore');
    assert.match(sql, /GRANT prl_app TO prl_api WITH INHERIT TRUE;/, 'the membership itself is kept');
    assert.match(sql, /GRANT prl_migrator TO prl_deployer WITH INHERIT TRUE;/);
  });

  it('leaves everything that is not a GRANT alone, including a password', () => {
    // Touching the verifier would restore the roles with no way to log in.
    const { sql } = neutraliseGrantedBy(GLOBALS);
    assert.match(sql, /ALTER ROLE prl_api WITH LOGIN PASSWORD 'SCRAM-SHA-256\$4096:notarealverifier';/);
    assert.match(sql, /^CREATE ROLE prl_app;$/m);
  });

  it('does not rewrite a line that merely mentions the words', () => {
    const text = "SELECT 'granted by poker';\nCOMMENT ON ROLE prl_app IS 'granted by poker';";
    const { sql, stripped } = neutraliseGrantedBy(text);
    assert.equal(stripped, 0);
    assert.equal(sql, text);
  });

  it('is a no-op on a globals dump that has no grantor recorded', () => {
    const text = 'CREATE ROLE prl_app;\nGRANT prl_app TO prl_api;';
    const { sql, stripped } = neutraliseGrantedBy(text);
    assert.equal(stripped, 0);
    assert.equal(sql, text);
  });
});

describe('retention selection', () => {
  it('keeps one backup per day, week and month, within the policy limits', () => {
    // 400 days is longer than every tier, so each tier's limit bounds the result.
    const backups = dailySeries(400);
    assert.ok(backups.length > 12, `the fixture must be a real set, got ${backups.length}`);
    const plan = selectForRetention(backups, POLICY);

    assert.ok(plan.keep.length >= 7, `expected at least the dailies, kept ${plan.keep.length}`);
    assert.ok(plan.keep.length <= 17, `a 7/4/6 policy cannot keep ${plan.keep.length}`);
    assert.equal(plan.keep.length + plan.delete.length, backups.length, 'every backup must be classified');

    const days = new Set();
    const weeks = new Set();
    const months = new Set();
    for (const kept of plan.keep) {
      const at = new Date(kept.createdAtMs);
      for (const reason of kept.reasons) {
        if (reason.startsWith('daily ')) days.add(at.toISOString().slice(0, 10));
        if (reason.startsWith('weekly ')) weeks.add(weekBucket(at));
        if (reason.startsWith('monthly ')) months.add(at.toISOString().slice(0, 7));
      }
    }
    assert.equal(days.size, 7, 'exactly 7 daily slots');
    assert.equal(weeks.size, 4, 'exactly 4 weekly slots');
    assert.equal(months.size, 6, 'exactly 6 monthly slots');
  });

  it('keeps the NEWEST backup of a day when several were taken that day', () => {
    const backups = [
      backupAt('2026-08-22T01:00:00.000Z'),
      backupAt('2026-08-22T13:00:00.000Z'),
      backupAt('2026-08-22T07:00:00.000Z'),
    ];
    const plan = selectForRetention(backups, { daily: 1, weekly: 0, monthly: 0 });
    assert.deepEqual(idsOf(plan.keep), [backupAt('2026-08-22T13:00:00.000Z').id]);
    assert.equal(plan.delete.length, 2);
  });

  it('NEGATIVE CONTROL: a zero policy still keeps the newest good backup', () => {
    // Without the rule this policy deletes every backup.
    const backups = dailySeries(30);
    const plan = selectForRetention(backups, { daily: 0, weekly: 0, monthly: 0 });
    assert.equal(plan.keep.length, 1, 'exactly one survivor');
    assert.equal(plan.keep[0].id, backups[backups.length - 1].id, 'and it is the newest');
    assert.deepEqual(plan.keep[0].reasons, ['newest good backup (never deleted)']);
    assert.equal(plan.delete.length, 29);
  });

  it('NEGATIVE CONTROL: when the newest backup is corrupt, the newest GOOD one survives', () => {
    // The plain reading keeps the broken newest file and deletes the last intact one.
    const backups = dailySeries(10);
    const corrupt = backupAt('2026-08-23T02:00:00.000Z', { good: false });
    const plan = selectForRetention([...backups, corrupt], { daily: 0, weekly: 0, monthly: 0 });
    assert.equal(plan.keep.length, 1);
    assert.equal(plan.keep[0].id, backups[backups.length - 1].id, 'the newest GOOD backup, not the newest');
    assert.ok(
      idsOf(plan.delete).includes(corrupt.id),
      'a corrupt archive is still deletable — it just cannot protect itself',
    );
  });

  it('NEGATIVE CONTROL: a corrupt backup cannot occupy a bucket and evict the good one under it', () => {
    // A corrupt 13:00 backup must not become today's daily over an intact 07:00 one.
    const good = backupAt('2026-08-22T07:00:00.000Z');
    const bad = backupAt('2026-08-22T13:00:00.000Z', { good: false });
    const plan = selectForRetention([good, bad], { daily: 1, weekly: 0, monthly: 0 });
    assert.deepEqual(idsOf(plan.keep), [good.id]);
    assert.deepEqual(idsOf(plan.delete), [bad.id]);
  });

  it('classifies a backup with an unusable timestamp as deletable, and says why', () => {
    // A distinct id, because the selector keys its decisions by id.
    const broken = {
      ...backupAt('2026-08-22T02:00:00.000Z', { id: 'prl-test-undated' }),
      createdAt: 'not a date',
      createdAtMs: Number.NaN,
    };
    const plan = selectForRetention([broken, ...dailySeries(3)], POLICY);
    const removed = plan.delete.find((entry) => entry.id === broken.id);
    assert.ok(removed !== undefined, 'it must not silently be kept');
    assert.match(removed.reason, /createdAt/);
  });

  it('NEGATIVE CONTROL: one directory, two source databases — each keeps its own newest good', () => {
    // Measured with the 7/4/6 policy and no per-source grouping: a 149.8 MiB archive of
    // `poker_risk_lab` was planned for deletion because a newer 77.6 KiB archive of another database
    // shared its directory. A shared directory is what disaster-recovery.md §5.5 recommends.
    const big = backupAt('2026-08-25T18:28:44.000Z', { source: 'poker_risk_lab' });
    const small = backupAt('2026-08-25T18:38:52.000Z', { source: 'poker_risk_lab_restored' });
    const plan = selectForRetention([small, big], POLICY);
    assert.deepEqual(idsOf(plan.delete), [], 'neither database may lose its only backup');
    assert.equal(plan.keep.length, 2);
    for (const kept of plan.keep) {
      assert.ok(
        kept.reasons.includes('newest good backup (never deleted)'),
        `${kept.id} must be protected in its own group, got ${kept.reasons.join(', ')}`,
      );
    }
  });

  it('NEGATIVE CONTROL: a zero policy keeps one survivor PER source database, not one overall', () => {
    // With all tiers at 0 and two sources, grouping by directory leaves one database with no archive.
    const plan = selectForRetention(
      [
        ...dailySeries(5).map((entry) => ({
          ...entry,
          id: `${entry.id}-a`,
          manifest: { files: [], source: { database: 'alpha' } },
        })),
        ...dailySeries(5).map((entry) => ({
          ...entry,
          id: `${entry.id}-b`,
          manifest: { files: [], source: { database: 'beta' } },
        })),
      ],
      { daily: 0, weekly: 0, monthly: 0 },
    );
    assert.equal(plan.keep.length, 2, 'one survivor for alpha and one for beta');
    assert.deepEqual(
      plan.keep.map((entry) => sourceDatabaseOf(entry)).sort(),
      ['alpha', 'beta'],
      'the survivors must be one of each, not two of whichever is newest',
    );
  });

  it('reports the distinct source databases in an inventory', () => {
    const inventory = [
      backupAt('2026-08-25T03:00:00.000Z', { source: 'beta' }),
      backupAt('2026-08-25T02:00:00.000Z', { source: 'alpha' }),
      backupAt('2026-08-24T02:00:00.000Z', { source: 'alpha' }),
    ];
    assert.deepEqual(sourceDatabases(inventory), ['beta', 'alpha']);
    assert.deepEqual(sourceDatabases([backupAt('2026-08-25T02:00:00.000Z')]), [null]);
  });

  it('keeps everything when the policy is wider than the history', () => {
    const backups = dailySeries(3);
    const plan = selectForRetention(backups, POLICY);
    assert.equal(plan.delete.length, 0);
    assert.equal(plan.keep.length, 3);
  });

  it('buckets weeks the way a calendar does, not the way the epoch does', () => {
    // Epoch-millisecond division puts the week boundary on a Thursday. 2026-01-01 is in 2026-W01 and
    // 2025-12-28 is in 2025-W52.
    assert.equal(weekBucket(new Date('2026-01-01T00:00:00Z')), '2026-W01');
    assert.equal(weekBucket(new Date('2025-12-28T00:00:00Z')), '2025-W52');
    assert.equal(weekBucket(new Date('2025-12-29T00:00:00Z')), '2026-W01', 'Monday starts the week');
    assert.equal(weekBucket(new Date('2026-08-22T00:00:00Z')), '2026-W34');
  });
});

describe('the encrypted container', () => {
  it('round-trips a multi-frame payload byte for byte', async () => {
    // Larger than one chunk, so the counter, the AAD binding and the terminator are exercised.
    const plaintext = randomBytes(CHUNK_BYTES * 2 + 4096);
    const { bytes, digest } = await seal(plaintext);
    assert.ok(digest.frames >= 3, `expected several frames, sealed ${digest.frames}`);
    assert.equal(digest.plainBytes, plaintext.length);
    const recovered = await open(bytes);
    assert.equal(recovered.length, plaintext.length);
    assert.ok(recovered.equals(plaintext), 'the recovered plaintext must be identical');
  });

  it('round-trips an empty payload', async () => {
    const { bytes, digest } = await seal(Buffer.alloc(0));
    assert.equal(digest.frames, 1, 'just the terminator');
    assert.equal((await open(bytes)).length, 0);
  });

  it('never writes the plaintext anywhere in the archive', async () => {
    const secret = Buffer.from('SCRAM-SHA-256$4096:this-would-be-a-role-password-verifier', 'utf8');
    const { bytes } = await seal(secret, { payload: 'globals' });
    assert.equal(bytes.includes(secret), false, 'the payload appears in the file in the clear');
  });

  it('NEGATIVE CONTROL: a single flipped ciphertext byte fails authentication', async () => {
    const { bytes } = await seal(randomBytes(CHUNK_BYTES + 1000));
    const tampered = Buffer.from(bytes);
    tampered[5000] ^= 0x01;
    await assert.rejects(() => open(tampered), /failed authentication/);
  });

  it('NEGATIVE CONTROL: the wrong key fails authentication rather than returning rubbish', async () => {
    const { bytes } = await seal(randomBytes(2048));
    await assert.rejects(() => open(bytes, OTHER_MATERIAL), /failed authentication/);
  });

  it('NEGATIVE CONTROL: a truncated archive is refused for having no terminator', async () => {
    // A checksum recomputed over the truncated file cannot catch this.
    const { bytes } = await seal(randomBytes(CHUNK_BYTES * 2));
    const truncated = bytes.subarray(0, bytes.length - 40);
    await assert.rejects(() => open(truncated), /terminator|ends mid-structure/);
  });

  it('NEGATIVE CONTROL: dropping only the terminator frame is refused', async () => {
    // The terminator is 4 length bytes plus a 16-byte tag.
    const { bytes } = await seal(randomBytes(4096));
    await assert.rejects(() => open(bytes.subarray(0, bytes.length - 20)), /no terminator frame/);
  });

  it('NEGATIVE CONTROL: appending frames after the terminator is refused', async () => {
    const { bytes } = await seal(randomBytes(4096));
    const spliced = Buffer.concat([bytes, bytes.subarray(bytes.length - 20)]);
    await assert.rejects(() => open(spliced), /past its terminator/);
  });

  it('NEGATIVE CONTROL: a frame lifted from another archive fails, even under the same key', async () => {
    // Frame 0 of one archive must not open as frame 0 of another under the same key.
    const first = await seal(randomBytes(CHUNK_BYTES + 512), { archive: 'prl-a-20260101T000000Z' });
    const second = await seal(randomBytes(CHUNK_BYTES + 512), { archive: 'prl-b-20260101T000000Z' });
    // Same-length ids put the frame region at the same offset, so this is a clean transplant.
    const cut = frameRegionStart(first.header);
    assert.equal(
      cut,
      frameRegionStart(second.header),
      'the transplant must be byte-aligned to be meaningful',
    );
    const frankenstein = Buffer.concat([first.bytes.subarray(0, cut), second.bytes.subarray(cut)]);
    await assert.rejects(() => open(frankenstein), /failed authentication|impossible length/);
  });

  it('NEGATIVE CONTROL: editing the header breaks every frame', async () => {
    const { bytes, header } = await seal(randomBytes(4096));
    const edited = Buffer.from(bytes);
    // Same byte length, so the header still parses and only the AAD binding can catch it.
    const label = Buffer.from('"payload":"database"', 'utf8');
    const at = edited.indexOf(label);
    assert.ok(at > 0, `the header must contain the payload label; header was ${canonicalJson(header)}`);
    edited[at + 18] = 'X'.charCodeAt(0);
    assert.equal(edited.includes(label), false, 'the fixture must actually have changed the header');
    await assert.rejects(() => open(edited), /failed authentication/);
  });

  it('NEGATIVE CONTROL: a file that is not an archive is refused by its magic', async () => {
    await assert.rejects(
      () => open(Buffer.from('PGDMP not an archive at all', 'utf8')),
      /not a Poker Risk Lab archive/,
    );
  });

  it('NEGATIVE CONTROL: an implausible frame length is refused before anything is allocated', async () => {
    const { bytes, header } = await seal(Buffer.from('short', 'utf8'));
    const cut = frameRegionStart(header);
    const evil = Buffer.from(bytes);
    // Without the ceiling this is a 4 GiB allocation driven by four attacker-controlled bytes.
    evil.writeUInt32BE(0xffffffff, cut);
    await assert.rejects(() => open(evil), /impossible length/);
  });
});

describe('the manifest signature', () => {
  const salt = Buffer.alloc(32, 3);
  const body = {
    format: 'prl-backup/1',
    id: 'prl-poker_risk_lab-20260822T000000Z',
    createdAt: '2026-08-22T00:00:00.000Z',
    source: { database: 'poker_risk_lab' },
    encryption: { salt: salt.toString('base64') },
    files: [{ name: 'a.dump.enc', cipherSha256: 'a'.repeat(64), cipherBytes: 10 }],
    rowCounts: { users: 3 },
  };
  const signed = { ...body, hmac: manifestSignature(MATERIAL, salt, body) };

  it('verifies a manifest it signed', () => {
    assert.equal(manifestSignatureValid(MATERIAL, signed), true);
  });

  it('NEGATIVE CONTROL: a rewritten checksum invalidates the signature', () => {
    // Whoever can corrupt the archive can also rewrite the plain-JSON checksum.
    const doctored = structuredClone(signed);
    doctored.files[0].cipherSha256 = 'b'.repeat(64);
    assert.equal(manifestSignatureValid(MATERIAL, doctored), false);
  });

  it('NEGATIVE CONTROL: and re-signing it with the RIGHT key does verify', () => {
    // Re-signed with the real key, so this proves the signature is what the previous test measured.
    const doctored = structuredClone(body);
    doctored.files[0].cipherSha256 = 'b'.repeat(64);
    const resigned = { ...doctored, hmac: manifestSignature(MATERIAL, salt, doctored) };
    assert.equal(manifestSignatureValid(MATERIAL, resigned), true);
  });

  it('NEGATIVE CONTROL: another key does not verify', () => {
    assert.equal(manifestSignatureValid(OTHER_MATERIAL, signed), false);
  });

  it('NEGATIVE CONTROL: a missing or malformed hmac does not verify', () => {
    assert.equal(manifestSignatureValid(MATERIAL, { ...body }), false);
    assert.equal(manifestSignatureValid(MATERIAL, { ...body, hmac: 'nope' }), false);
    assert.equal(manifestSignatureValid(MATERIAL, { ...body, hmac: 42 }), false);
  });

  it('signs the canonical form, so key order cannot change the signature', () => {
    const reordered = {
      rowCounts: body.rowCounts,
      files: body.files,
      encryption: body.encryption,
      source: body.source,
      createdAt: body.createdAt,
      id: body.id,
      format: body.format,
    };
    assert.equal(canonicalJson(reordered), canonicalJson(body));
    assert.equal(manifestSignature(MATERIAL, salt, reordered), signed.hmac);
  });

  it('canonicalises nested objects and arrays, not just the top level', () => {
    assert.equal(
      canonicalJson({ a: { z: 1, b: 2 }, l: [3, { y: 1, x: 2 }] }),
      '{"a":{"b":2,"z":1},"l":[3,{"x":2,"y":1}]}',
    );
    assert.equal(canonicalJson(null), 'null');
    assert.equal(canonicalJson([]), '[]');
  });
});

describe('reading an archive directory', () => {
  it('marks a good backup good, and a damaged one not good, with the reason', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prl-backup-test-'));
    try {
      const salt = Buffer.alloc(32, 5);
      const payload = await seal(Buffer.from('pretend this is a dump', 'utf8'), {
        archive: 'prl-x-20260822T000000Z',
        salt,
      });
      const write = async (id, createdAt, mutate) => {
        await writeFile(join(dir, `${id}.dump.enc`), payload.bytes);
        const draft = {
          format: 'prl-backup/1',
          id,
          createdAt,
          source: { database: 'poker_risk_lab' },
          encryption: { salt: salt.toString('base64') },
          files: [
            {
              name: `${id}.dump.enc`,
              payload: 'database',
              cipherBytes: payload.digest.cipherBytes,
              cipherSha256: payload.digest.cipherSha256,
              plainBytes: payload.digest.plainBytes,
              plainSha256: payload.digest.plainSha256,
              frames: payload.digest.frames,
            },
          ],
          rowCounts: {},
        };
        const body = mutate === undefined ? draft : mutate(draft);
        await writeFile(
          join(dir, `${id}.manifest.json`),
          JSON.stringify({ ...body, hmac: manifestSignature(MATERIAL, salt, body) }, null, 2),
        );
      };

      await write('prl-good-20260822T000000Z', '2026-08-22T00:00:00.000Z');
      // The size catches a truncated copy without reading a byte of it.
      await write('prl-short-20260822T000001Z', '2026-08-22T00:00:01.000Z', (draft) => {
        draft.files[0].cipherBytes = draft.files[0].cipherBytes + 99;
        return draft;
      });
      await write('prl-absent-20260822T000002Z', '2026-08-22T00:00:02.000Z', (draft) => {
        draft.files[0].name = 'nothing-here.dump.enc';
        return draft;
      });

      const inventory = await readInventory(dir, MATERIAL);
      assert.equal(inventory.length, 3, 'every manifest must be reported, broken ones included');
      const byId = new Map(inventory.map((entry) => [entry.id, entry]));

      assert.equal(byId.get('prl-good-20260822T000000Z').good, true);
      assert.deepEqual(byId.get('prl-good-20260822T000000Z').problems, []);

      const short = byId.get('prl-short-20260822T000001Z');
      assert.equal(short.good, false, 'a size mismatch must not be "good"');
      assert.match(short.problems.join(' '), /bytes, manifest says/);

      const absent = byId.get('prl-absent-20260822T000002Z');
      assert.equal(absent.good, false);
      assert.match(absent.problems.join(' '), /is missing/);

      // Newest first, which `prune` and the default `--id` selection depend on.
      assert.deepEqual(
        inventory.map((entry) => entry.id),
        ['prl-absent-20260822T000002Z', 'prl-short-20260822T000001Z', 'prl-good-20260822T000000Z'],
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('says where to look when the directory does not exist', async () => {
    await assert.rejects(
      () => readInventory(join(tmpdir(), 'prl-backup-definitely-not-here'), MATERIAL),
      /no archive directory/,
    );
  });

  // `prune --apply` passes a manifest name to `rm(join(dir, name))`, so `../VICTIM.txt` would delete
  // the file one level up and exit 0.
  it('refuses a manifest whose payload name is a path rather than a file name', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prl-backup-test-'));
    try {
      const salt = Buffer.alloc(32, 5);
      const id = 'prl-evil-20260822T000000Z';
      // The victim exists, so a regression to a resolve-and-compare check would make the archive look good.
      const victim = join(dir, '..', `prl-victim-${process.pid}.txt`);
      await writeFile(victim, 'do not delete me');
      const body = {
        format: 'prl-backup/1',
        id,
        createdAt: '2026-08-22T00:00:00.000Z',
        source: { database: 'poker_risk_lab' },
        encryption: { salt: salt.toString('base64') },
        files: [
          {
            name: `../prl-victim-${process.pid}.txt`,
            payload: 'database',
            cipherBytes: 16,
            cipherSha256: 'a'.repeat(64),
            plainBytes: 16,
            plainSha256: 'b'.repeat(64),
            frames: 1,
          },
        ],
        rowCounts: {},
      };
      // Signed with the real key, so the refusal is not the signature check.
      await writeFile(
        join(dir, `${id}.manifest.json`),
        JSON.stringify({ ...body, hmac: manifestSignature(MATERIAL, salt, body) }, null, 2),
      );

      const inventory = await readInventory(dir, MATERIAL);
      assert.equal(inventory.length, 1);
      assert.equal(inventory[0].signatureOk, true, 'the fixture must be a correctly signed manifest');
      assert.equal(inventory[0].good, false, 'an archive naming a path outside the directory is not good');
      assert.match(inventory[0].problems.join(' '), /not a plain file name/);

      const offences = unsafeArchiveFileNames(inventory);
      assert.equal(offences.length, 1, 'the traversal must be reported, not skipped');
      assert.equal(offences[0].id, id);
      assert.match(offences[0].name, /\.\./);
    } finally {
      await rm(join(dir, '..', `prl-victim-${process.pid}.txt`), { force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('the freshness signal BackupStale reads', () => {
  async function archive(dir, id, createdAt, database, damaged = false) {
    const salt = Buffer.alloc(32, 5);
    const payload = await seal(Buffer.from('pretend this is a dump', 'utf8'), { archive: id, salt });
    await writeFile(join(dir, `${id}.dump.enc`), payload.bytes);
    const body = {
      format: 'prl-backup/1',
      id,
      createdAt,
      source: { database },
      encryption: { salt: salt.toString('base64') },
      files: [
        {
          name: `${id}.dump.enc`,
          payload: 'database',
          // A truncated copy: the size no longer matches, so the archive is not good.
          cipherBytes: payload.digest.cipherBytes + (damaged ? 1 : 0),
          cipherSha256: payload.digest.cipherSha256,
          plainBytes: payload.digest.plainBytes,
          plainSha256: payload.digest.plainSha256,
          frames: payload.digest.frames,
        },
      ],
      rowCounts: {},
    };
    await writeFile(
      join(dir, `${id}.manifest.json`),
      JSON.stringify({ ...body, hmac: manifestSignature(MATERIAL, salt, body) }),
    );
  }

  it('reports the newest GOOD archive of each database, not the newest archive', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prl-backup-test-'));
    try {
      await archive(dir, 'prl-a-1', '2026-08-21T02:30:00.000Z', 'poker_risk_lab');
      await archive(dir, 'prl-a-2', '2026-08-22T02:30:00.000Z', 'poker_risk_lab');
      // Newer and damaged: if it counted, a run of corrupt nightly archives would look fresh.
      await archive(dir, 'prl-a-3', '2026-08-23T02:30:00.000Z', 'poker_risk_lab', true);
      await archive(dir, 'prl-b-1', '2026-08-20T02:30:00.000Z', 'other');

      const text = freshnessExposition(await readInventory(dir, MATERIAL));
      const samples = text.split('\n').filter((line) => line.startsWith(FRESHNESS_METRIC));
      assert.deepEqual(samples, [
        `${FRESHNESS_METRIC}{database="other"} ${Date.parse('2026-08-20T02:30:00.000Z') / 1000}`,
        `${FRESHNESS_METRIC}{database="poker_risk_lab"} ${Date.parse('2026-08-22T02:30:00.000Z') / 1000}`,
      ]);
      assert.match(text, new RegExp(`^# TYPE ${FRESHNESS_METRIC} gauge$`, 'm'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('writes no sample when no archive is good, so the rule sees absence rather than a stale zero', () => {
    const text = freshnessExposition([{ good: false, createdAtMs: Date.now(), manifest: null }]);
    assert.equal(text.split('\n').filter((line) => line.startsWith(FRESHNESS_METRIC)).length, 0);
  });

  it('escapes a label value the exposition format would otherwise misread', () => {
    const text = freshnessExposition([
      { good: true, createdAtMs: 1000, manifest: { source: { database: 'a"b\\c' } } },
    ]);
    assert.match(text, /database="a\\"b\\\\c"\} 1$/m);
  });

  it('accepts only an absolute *.prom path, and nothing when unset', () => {
    assert.equal(resolveMetricsFile({}), null);
    assert.equal(resolveMetricsFile({ PRL_BACKUP_METRICS_FILE: '' }), null);
    assert.equal(
      resolveMetricsFile({ PRL_BACKUP_METRICS_FILE: '/var/lib/prl-backup/prl-backup.prom' }),
      '/var/lib/prl-backup/prl-backup.prom',
    );
    // The collector ignores any other suffix, so the gauge would never appear.
    assert.throws(
      () => resolveMetricsFile({ PRL_BACKUP_METRICS_FILE: '/var/lib/prl-backup/x.txt' }),
      BackupError,
    );
    assert.throws(() => resolveMetricsFile({ PRL_BACKUP_METRICS_FILE: 'prl-backup.prom' }), BackupError);
  });

  it('replaces the file whole, readable by node_exporter under the unit umask, with no partial left', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prl-backup-test-'));
    const previous = process.umask(0o077);
    try {
      const path = join(dir, 'prl-backup.prom');
      await writeFreshness(path, 'first\n');
      await writeFreshness(path, 'second\n');
      assert.equal(await readFile(path, 'utf8'), 'second\n');
      assert.equal((await stat(path)).mode & 0o777, 0o644);
      assert.deepEqual(await readdir(dir), ['prl-backup.prom']);
    } finally {
      process.umask(previous);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('archive payload names', () => {
  it('accepts the two shapes this format actually writes', () => {
    assert.equal(isPlainArchiveFileName('prl-x-20260822T000000Z.dump.enc'), true);
    assert.equal(isPlainArchiveFileName('prl-x-20260822T000000Z.globals.sql.enc'), true);
  });

  it('refuses every shape that escapes the archive directory', () => {
    for (const name of ['../VICTIM.txt', '../../etc/passwd', '..', '../']) {
      assert.equal(isPlainArchiveFileName(name), false, `${JSON.stringify(name)} must be refused`);
      // Stated independently of the predicate: `join(directory, name)` lands outside the archive directory.
      assert.equal(
        join('/archives', name).startsWith('/archives/'),
        false,
        `${JSON.stringify(name)} would have been unlinked at ${join('/archives', name)}`,
      );
    }
  });

  // Contained names with separators are refused too, because this format writes exactly two names
  // (see `archiveFileName`).
  it('refuses contained names that this format nevertheless never writes', () => {
    for (const name of ['sub/x.dump.enc', 'sub/../x.dump.enc', './x.dump.enc', '..\\VICTIM.txt', '.', '']) {
      assert.equal(isPlainArchiveFileName(name), false, `${JSON.stringify(name)} must be refused`);
    }
  });

  // `join` neutralises an absolute name only because of the call site, so the name is refused here.
  it('refuses an absolute name even though `join` currently neutralises it', () => {
    assert.equal(join('/archives', '/etc/passwd'), '/archives/etc/passwd', 'join, not resolve');
    assert.equal(resolve('/archives', '/etc/passwd'), '/etc/passwd', 'which is what resolve would do');
    assert.equal(isPlainArchiveFileName('/etc/passwd'), false);
    assert.equal(isPlainArchiveFileName('/var/backups/x.dump.enc'), false);
  });

  it('refuses a name carrying a NUL, which is not the name the kernel would act on', () => {
    assert.equal(isPlainArchiveFileName('x.dump.enc\0.txt'), false);
  });

  it('refuses a name that is not a string at all', () => {
    for (const name of [undefined, null, 42, {}, ['x.dump.enc']]) {
      assert.equal(isPlainArchiveFileName(name), false);
    }
  });

  it('reports nothing for a delete set whose manifests are all well formed', () => {
    const clean = [
      { id: 'a', manifestPath: '/archives/a.manifest.json', manifest: { files: [{ name: 'a.dump.enc' }] } },
      { id: 'b', manifestPath: '/archives/b.manifest.json', manifest: { files: [] } },
      { id: 'c', manifestPath: '/archives/c.manifest.json', manifest: null },
    ];
    assert.deepEqual(unsafeArchiveFileNames(clean), []);
  });

  it('reports every offending name in the set, not just the first', () => {
    const offences = unsafeArchiveFileNames([
      { id: 'a', manifestPath: '/archives/a.manifest.json', manifest: { files: [{ name: '../one' }] } },
      { id: 'b', manifestPath: '/archives/b.manifest.json', manifest: { files: [{ name: 'b.dump.enc' }] } },
      {
        id: 'c',
        manifestPath: '/archives/c.manifest.json',
        manifest: { files: [{ name: 'c.dump.enc' }, { name: '/etc/passwd' }] },
      },
    ]);
    assert.deepEqual(
      offences.map((offence) => `${offence.id}:${offence.name}`),
      ['a:../one', 'c:/etc/passwd'],
    );
  });
});

describe('the verdict a --deep verification reports', () => {
  const CENSUS_OK = { ok: true, summary: '3 tables compared' };

  it('passes both claims when the restore matched and the scratch database went away', () => {
    const results = deepVerifyResults({
      comparison: CENSUS_OK,
      dropFailure: null,
      scratch: 'prl_verify_x',
      elapsedMs: 1234,
    });
    assert.equal(
      results.every((result) => result.ok),
      true,
    );
    assert.match(results.map((result) => result.message).join(' | '), /dropped the scratch database/);
  });

  // The old `verifyArchive` printed a failed scratch drop with `cross`, which feeds no verdict, so
  // `verify --deep` printed PASS and returned 0. Both the verdict and the sentence are asserted.
  it('fails, and does not claim a drop, when the scratch database could not be dropped', () => {
    const results = deepVerifyResults({
      comparison: CENSUS_OK,
      dropFailure: 'psql: FATAL: database "prl_verify_x" is being accessed by other users',
      scratch: 'prl_verify_x',
      elapsedMs: 1234,
    });
    assert.equal(
      results.some((result) => !result.ok),
      true,
      'a leftover plaintext copy of the database must fail the command',
    );
    const prose = results.map((result) => `${result.message} ${result.detail}`).join(' | ');
    assert.equal(/dropped it/.test(prose), false, 'no line may claim a drop that did not happen');
    assert.match(prose, /STILL ON THE CLUSTER/);
    assert.match(prose, /DROP DATABASE prl_verify_x/, 'the operator must be told how to finish the job');
  });

  it('reports the census failure and the drop failure separately', () => {
    const results = deepVerifyResults({
      comparison: { ok: false, summary: 'EMPTY after restore: users' },
      dropFailure: 'connection refused',
      scratch: 'prl_verify_y',
      elapsedMs: 10,
    });
    assert.equal(results.length, 2, 'two claims, two records');
    assert.equal(
      results.every((result) => !result.ok),
      true,
    );
    assert.match(results[0].detail, /EMPTY after restore/);
    assert.match(results[1].detail, /connection refused/);
  });
});

describe('argument parsing', () => {
  it('reads a subcommand and its options', () => {
    const options = parseArgs(['create', '--dir', '/var/backups/x', '--container', 'pg', '--no-globals']);
    assert.equal(options.command, 'create');
    assert.equal(options.dir, '/var/backups/x');
    assert.equal(options.container, 'pg');
    assert.equal(options.globals, false);
  });

  it('absorbs the `--` that `pnpm run backup create -- --dir x` forwards', () => {
    const options = parseArgs(['create', '--', '--dir', '/x']);
    assert.equal(options.command, 'create');
    assert.equal(options.dir, '/x');
  });

  it('takes the command after the `--` that `pnpm run backup -- list` forwards', () => {
    assert.equal(parseArgs(['--', 'list']).command, 'list');
    assert.equal(parseArgs(['--', 'list', '--dir', '/x']).dir, '/x');
  });

  it('takes the command after an option, as the other operator CLIs do', () => {
    const options = parseArgs(['--json', 'list']);
    assert.equal(options.command, 'list');
    assert.equal(options.json, true);
    assert.equal(parseArgs(['--dir', '/x', 'prune', '--apply']).command, 'prune');
  });

  it('NEGATIVE CONTROL: a second command is refused, wherever it sits', () => {
    assert.throws(
      () => parseArgs(['create', 'restore']),
      /only one command at a time, got restore after create/,
    );
    assert.throws(() => parseArgs(['--json', 'list', '--', 'prune']), /only one command at a time/);
  });

  it('NEGATIVE CONTROL: an option value is not mistaken for a command', () => {
    const options = parseArgs(['restore', '--target', 'prl_restore_drill', '--id', 'list']);
    assert.equal(options.command, 'restore');
    assert.equal(options.id, 'list');
  });

  it('NEGATIVE CONTROL: an unknown option names itself rather than saying "invalid"', () => {
    assert.throws(() => parseArgs(['create', '--encrypt-later']), /unknown option --encrypt-later/);
  });

  it('NEGATIVE CONTROL: an unknown command lists the ones that exist', () => {
    assert.throws(() => parseArgs(['restor']), /unknown command restor.*create, verify, restore/s);
  });

  it('NEGATIVE CONTROL: an option missing its value says which option', () => {
    assert.throws(() => parseArgs(['restore', '--target']), /--target needs a value/);
  });

  it('NEGATIVE CONTROL: a retention count that is not a whole number is refused with the reason', () => {
    assert.throws(() => parseArgs(['prune', '--daily', 'seven']), /--daily must be a whole number/);
    assert.throws(() => parseArgs(['prune', '--weekly', '-1']), /--weekly must be a whole number/);
    assert.throws(() => parseArgs(['prune', '--monthly', '2.5']), /--monthly must be a whole number/);
    assert.throws(() => parseArgs(['prune', '--daily', '9999']), /implausible; the ceiling is 365/);
  });

  it('accepts zero, which is a legal policy the last-good-backup rule then overrides', () => {
    const options = parseArgs(['prune', '--daily', '0', '--weekly', '0', '--monthly', '0']);
    assert.equal(options.daily, 0);
  });

  it('offers no --key flag, because argv is visible in ps', () => {
    assert.throws(() => parseArgs(['create', '--key', 'aaaa']), /unknown option --key/);
  });

  it('resolves the archive directory flag over env over default', () => {
    assert.equal(resolveDirectory({ PRL_BACKUP_DIR: '/from/env' }, '/from/flag').path, '/from/flag');
    assert.equal(resolveDirectory({ PRL_BACKUP_DIR: '/from/env' }, null).source, 'PRL_BACKUP_DIR');
    assert.equal(resolveDirectory({}, null).path, '/var/backups/poker-risk-lab');
    assert.equal(resolveDirectory({}, null).source, 'default');
  });

  it('does not default the archive directory into the repository', () => {
    // A default of ./backups is one `git add -A` away from a public remote.
    const fallback = resolveDirectory({}, null).path;
    assert.ok(fallback.startsWith('/'), 'the default must be absolute');
    assert.equal(fallback.includes('poker-risk-lab/backups'), false);
  });
});

describe('key material', () => {
  it('accepts hex, base64 and base64url of exactly 32 bytes', () => {
    const key = Buffer.alloc(32, 4);
    assert.ok(decodeKeyMaterial(key.toString('hex'), 'k').equals(key));
    assert.ok(decodeKeyMaterial(key.toString('base64'), 'k').equals(key));
    assert.ok(decodeKeyMaterial(key.toString('base64url'), 'k').equals(key));
    assert.ok(
      decodeKeyMaterial(`  ${key.toString('base64url')}\n`, 'k').equals(key),
      'trailing newline from a file',
    );
  });

  it('NEGATIVE CONTROL: refuses a short key and says how short it was', () => {
    // base64, not hex: 32 hex characters are also valid base64url and decode to 24 bytes.
    assert.throws(
      () => decodeKeyMaterial(Buffer.alloc(16, 1).toString('base64'), 'PRL_BACKUP_KEY'),
      /decodes to 16 bytes/,
    );
    assert.throws(() => decodeKeyMaterial('', 'PRL_BACKUP_KEY'), /is empty/);
    assert.throws(
      () => decodeKeyMaterial('not a key at all!!', 'PRL_BACKUP_KEY'),
      /not hex, base64 or base64url/,
    );
  });
});

describe('restore refusals', () => {
  const safe = {
    target: 'prl_restore_2026',
    liveDatabase: 'poker_risk_lab',
    targetExists: false,
    nodeEnv: 'development',
    dropExisting: false,
    overwriteLive: false,
    productionAcknowledged: false,
  };

  it('POSITIVE CONTROL: allows the safe case, so the refusals below mean something', () => {
    assert.deepEqual(assessRestoreSafety(safe), []);
  });

  it('requires --target, and says there is no default', () => {
    const refusals = assessRestoreSafety({ ...safe, target: null });
    assert.equal(refusals.length, 1);
    assert.match(refusals[0], /--target is required.*no default/s);
  });

  it('NEGATIVE CONTROL: refuses an existing target without --drop-existing', () => {
    const refusals = assessRestoreSafety({ ...safe, targetExists: true });
    assert.equal(refusals.length, 1);
    assert.match(refusals[0], /--drop-existing/);
    assert.deepEqual(assessRestoreSafety({ ...safe, targetExists: true, dropExisting: true }), []);
  });

  it('NEGATIVE CONTROL: refuses the live database even with --drop-existing', () => {
    // A mistyped --target naming the live database. One flag for both dangers would grant the second.
    const refusals = assessRestoreSafety({
      ...safe,
      target: 'poker_risk_lab',
      targetExists: true,
      dropExisting: true,
    });
    assert.equal(refusals.length, 1);
    assert.match(refusals[0], /--overwrite-live-database/);
    assert.deepEqual(
      assessRestoreSafety({
        ...safe,
        target: 'poker_risk_lab',
        targetExists: true,
        dropExisting: true,
        overwriteLive: true,
      }),
      [],
    );
  });

  it('NEGATIVE CONTROL: refuses under NODE_ENV=production without the second acknowledgement', () => {
    const refusals = assessRestoreSafety({ ...safe, nodeEnv: 'production' });
    assert.equal(refusals.length, 1);
    assert.match(refusals[0], /--yes-i-am-restoring-production/);
    assert.deepEqual(
      assessRestoreSafety({ ...safe, nodeEnv: 'production', productionAcknowledged: true }),
      [],
    );
  });

  it('reports every applicable refusal at once, not one at a time', () => {
    const refusals = assessRestoreSafety({
      ...safe,
      target: 'poker_risk_lab',
      targetExists: true,
      nodeEnv: 'production',
    });
    assert.equal(refusals.length, 3, `expected three refusals, got:\n${refusals.join('\n')}`);
  });

  it('NEGATIVE CONTROL: refuses a database name that is not a plain identifier', () => {
    for (const name of [
      'Robert; DROP DATABASE x',
      'has space',
      'MixedCase',
      '1leading',
      '',
      'a'.repeat(64),
      '-x',
    ]) {
      assert.equal(isSafeDatabaseName(name), false, `${name} must be refused`);
      assert.match(assessRestoreSafety({ ...safe, target: name })[0], /required|not a usable database name/);
    }
    for (const name of ['prl_restore_drill', '_scratch', 'a', 'a'.repeat(63)]) {
      assert.equal(isSafeDatabaseName(name), true, `${name} must be accepted`);
    }
  });
});

describe('census comparison', () => {
  it('POSITIVE CONTROL: an exact match passes', () => {
    const result = compareCensus({ users: 266, hands: 36 }, { users: 266, hands: 36 });
    assert.equal(result.ok, true);
  });

  it('NEGATIVE CONTROL: a table that was populated and came back empty fails', () => {
    // The failure that happens in practice: schema restored, data not.
    const result = compareCensus({ users: 266, hands: 36 }, { users: 0, hands: 36 });
    assert.equal(result.ok, false);
    assert.deepEqual(result.emptied, ['users']);
    assert.match(result.summary, /EMPTY after restore: users/);
  });

  it('NEGATIVE CONTROL: a table missing from the restored database fails', () => {
    const result = compareCensus({ users: 266, hands: 36 }, { users: 266 });
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, ['hands']);
  });

  it('reports ordinary drift without failing, because the census is a second snapshot', () => {
    // The census follows pg_dump, so live writes make small differences that must not fire.
    const result = compareCensus({ users: 266, sessions: 197 }, { users: 266, sessions: 195 });
    assert.equal(result.ok, true);
    assert.deepEqual(result.drifted, ['sessions 197→195']);
  });

  it('says so rather than throwing when a manifest predates the census', () => {
    assert.equal(compareCensus(undefined, { users: 1 }).ok, true);
    assert.match(compareCensus(null, { users: 1 }).summary, /no census recorded/);
  });
});

describe('BackupError', () => {
  it('carries a detail line, because a refusal without a next step is a dead end', () => {
    const error = new BackupError('the thing failed', 'here is what to do about it');
    assert.equal(error.name, 'BackupError');
    assert.equal(error.detail, 'here is what to do about it');
    assert.equal(new BackupError('no detail').detail, null);
  });
});

describe('payloads no manifest names', () => {
  const named = (...names) => ({ manifest: { files: names.map((name) => ({ name })) } });

  it('reports the encrypted and partial files no manifest names, and nothing else', () => {
    const files = [
      { name: 'prl-a-20261207T000000Z.dump.enc', bytes: 10 },
      { name: 'prl-a-20261207T000000Z.globals.sql.enc', bytes: 4 },
      { name: 'prl-a-20261207T000000Z.manifest.json', bytes: 2 },
      { name: 'prl-b-20261207T010000Z.dump.enc', bytes: 317 },
      { name: 'prl-c-20261207T020000Z.dump.enc.partial', bytes: 99 },
      { name: 'README', bytes: 1 },
    ];
    const strays = strayArchiveFiles(files, [
      named('prl-a-20261207T000000Z.dump.enc', 'prl-a-20261207T000000Z.globals.sql.enc'),
    ]);
    assert.deepEqual(strays, [
      { name: 'prl-b-20261207T010000Z.dump.enc', bytes: 317 },
      { name: 'prl-c-20261207T020000Z.dump.enc.partial', bytes: 99 },
    ]);
  });

  it('treats the payloads of an unreadable manifest as unnamed, since nothing can delete them', () => {
    const files = [{ name: 'prl-a-20261207T000000Z.dump.enc', bytes: 10 }];
    assert.deepEqual(strayArchiveFiles(files, [{ manifest: null }]), files);
  });

  it('NEGATIVE CONTROL: a stray that cannot be measured fails the read rather than vanishing', {
    skip: asRoot && ROOT_SKIP,
  }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prl-backup-strays-'));
    try {
      await writeFile(join(dir, 'prl-a-20261207T000000Z.dump.enc'), 'x');
      assert.deepEqual(await readStrays(dir, []), [{ name: 'prl-a-20261207T000000Z.dump.enc', bytes: 1 }]);
      // Listable but not searchable: readdir works and every stat fails with EACCES.
      await chmod(dir, 0o444);
      await assert.rejects(readStrays(dir, []), { code: 'EACCES' });
    } finally {
      await chmod(dir, 0o700);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// psql answers the version probe and the census; FAKE_* in the environment makes one step fail or plants
// a file in the archive directory (FAKE_DIR) at the moment a run would reach for that name.
const HELPERS = [
  'strip() { printf %s "$1" | sed "s/$2$//"; }',
  'wait_for() {',
  '  i=0',
  '  while :; do',
  '    for f in $1; do [ -e "$f" ] && return 0; done',
  '    i=$((i + 1)); [ "$i" -gt 1000 ] && { echo "fake: $1 never appeared" >&2; exit 1; }',
  '    sleep 0.01',
  '  done',
  '}',
];
const FAKE_TOOLS = {
  psql: [
    ...HELPERS,
    'input=$(cat)',
    'case "$input" in',
    '  *server_version*) echo 16.4 ;;',
    '  *information_schema*) [ -n "$FAKE_CENSUS_FAIL" ] && { echo "census refused" >&2; exit 1; }',
    '    if [ -n "$FAKE_FOREIGN_MANIFEST" ]; then',
    '      for f in "$FAKE_DIR"/*.dump.enc; do',
    '        printf foreign > "$(strip "$f" "\\.dump\\.enc").manifest.json"',
    '      done',
    '    fi',
    "    echo 'users|3' ;;",
    'esac',
  ],
  pg_dump: [
    ...HELPERS,
    'case "$*" in',
    '  *--version*)',
    '    if [ -n "$FAKE_BARRIER" ]; then',
    '      touch "$FAKE_ROOT/ready-$FAKE_BARRIER"; wait_for "$FAKE_ROOT/go"',
    '    fi',
    '    [ -n "$FAKE_START_AFTER_DUMP" ] && wait_for "$FAKE_DIR/*.dump.enc"',
    "    echo 'pg_dump (PostgreSQL) 16.4' ;;",
    '  *)',
    '    if [ -n "$FAKE_FOREIGN_DUMP" ]; then',
    '      wait_for "$FAKE_DIR/*.dump.enc.partial"',
    '      for p in "$FAKE_DIR"/*.dump.enc.partial; do printf foreign > "$(strip "$p" "\\.partial")"; done',
    '    fi',
    '    [ -n "$FAKE_AFTER_MANIFEST" ] && wait_for "$FAKE_DIR/*.manifest.json"',
    "    printf 'fake custom-format dump\\n' ;;",
    'esac',
  ],
  pg_dumpall: [
    ...HELPERS,
    'if [ -n "$FAKE_DUMPALL_READONLY" ]; then',
    '  wait_for "$FAKE_DIR/*.globals.sql.enc.partial"',
    '  chmod 555 "$FAKE_DIR"; echo "pg_dumpall: connection refused" >&2; exit 1',
    'fi',
    '[ -n "$FAKE_DUMPALL_FAIL" ] && { echo "pg_dumpall: connection refused" >&2; exit 1; }',
    '[ -n "$FAKE_DUMPALL_EMPTY" ] && exit 0',
    'if [ -n "$FAKE_DUMPALL_BLOCK" ]; then',
    '  wait_for "$FAKE_DIR/*.globals.sql.enc.partial"',
    '  for p in "$FAKE_DIR"/*.globals.sql.enc.partial; do',
    '    mkdir -p "$(strip "$p" "\\.partial")/blocker"',
    '  done',
    'fi',
    "printf 'CREATE ROLE prl_api;\\n'",
  ],
};

// FAKE_ARCHIVE_TIME fixes create times so retention order is deterministic. FAKE_NO_LINK exercises the
// exFAT fallback, FAKE_RENAME_FAIL cleanup when publication fails, FAKE_LSTAT_EIO a read error in prune.
const NO_LINK_PRELOAD = `
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
const refuse = (code, call, from, to) =>
  Object.assign(new Error(\`\${code}: refused by the test, \${call} '\${from}' -> '\${to}'\`), { code });
const { link, lstat, rename } = fsp;
if (process.env.FAKE_ARCHIVE_TIME) {
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [process.env.FAKE_ARCHIVE_TIME]));
    }
  };
}
fsp.link = async (from, to) => {
  if (process.env.FAKE_LINK_IO_ERROR) throw refuse('EIO', 'link', from, to);
  if (!process.env.FAKE_NO_LINK) return link(from, to);
  appendFileSync(join(process.env.FAKE_ROOT, 'links-refused'), \`\${to}\\n\`);
  throw refuse('ENOTSUP', 'link', from, to);
};
fsp.lstat = async (path, ...rest) => {
  const suffix = process.env.FAKE_LSTAT_EIO;
  if (suffix && path.endsWith(suffix)) throw refuse('EIO', 'lstat', path, path);
  return lstat(path, ...rest);
};
fsp.rename = async (from, to) => {
  const suffix = process.env.FAKE_RENAME_FAIL;
  if (suffix && to.endsWith(suffix)) throw refuse('EACCES', 'rename', from, to);
  if (process.env.FAKE_PLAN_BEFORE_MANIFEST && to.endsWith('.manifest.json')) {
    const published = existsSync(to);
    const result = spawnSync(process.execPath, [
      process.argv[1], 'prune', '--dir', process.env.FAKE_DIR, '--json', '--quiet',
    ], { encoding: 'utf8' });
    if (result.error) throw result.error;
    appendFileSync(join(process.env.FAKE_ROOT, 'publication-plan'), JSON.stringify({
      published, status: result.status, output: result.stdout,
    }));
  }
  return rename(from, to);
};
syncBuiltinESMExports();
`;

const BACKUP = resolve(import.meta.dirname, 'backup.mjs');

async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), 'prl-backup-create-'));
  const bin = join(root, 'bin');
  const dir = join(root, 'archives');
  await mkdir(bin);
  const preload = join(root, 'no-link.mjs');
  await writeFile(preload, NO_LINK_PRELOAD);
  for (const [tool, lines] of Object.entries(FAKE_TOOLS)) {
    await writeFile(join(bin, tool), `#!/bin/sh\n${lines.join('\n')}\n`);
    await chmod(join(bin, tool), 0o755);
  }
  const environment = (extra) => {
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      PRL_BACKUP_KEY: MATERIAL.toString('base64url'),
      DATABASE_URL: 'postgres://fake:fake@127.0.0.1:1/fakedb',
      NO_COLOR: '1',
      FAKE_ROOT: root,
      FAKE_DIR: dir,
      NODE_OPTIONS: `--import ${pathToFileURL(preload)}`,
      ...extra,
    };
    for (const name of ['PRL_BACKUP_METRICS_FILE', 'PRL_BACKUP_PG_CONTAINER', 'PRL_BACKUP_DIR']) {
      delete env[name];
    }
    return env;
  };
  const backup = (args, extra = {}) => {
    const result = spawnSync(process.execPath, [BACKUP, ...args, '--dir', dir], {
      env: environment(extra),
      encoding: 'utf8',
    });
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      output: `${result.stdout}${result.stderr}`,
    };
  };
  const start = (args, extra = {}) =>
    new Promise((resolveRun) => {
      const child = spawn(process.execPath, [BACKUP, ...args, '--dir', dir], { env: environment(extra) });
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      child.on('close', (status) => resolveRun({ status, output }));
    });
  const refusedLinks = async () =>
    (await readFile(join(root, 'links-refused'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  return {
    root,
    dir,
    backup,
    start,
    refusedLinks,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

const leftAfter = async (box) => (await readdir(box.dir)).sort();

describe('prune archive ownership', () => {
  const retainNewest = ['--daily', '0', '--weekly', '0', '--monthly', '0'];

  function createPrunePair(box) {
    return ['2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z'].map((time) => {
      const created = box.backup(['create', '--quiet', '--json', '--with-globals'], {
        FAKE_ARCHIVE_TIME: time,
      });
      assert.equal(created.status, 0, created.output);
      return JSON.parse(created.stdout);
    });
  }

  const writePruneManifest = (box, manifest, fileName = `${manifest.id}.manifest.json`) =>
    writeFile(join(box.dir, fileName), JSON.stringify(manifest));

  async function addSignedPruneFile(box, manifest, name, fileName = `${manifest.id}.manifest.json`) {
    const { hmac: _hmac, ...body } = manifest;
    const { size: cipherBytes } = await stat(join(box.dir, name));
    body.files = [...body.files, { name, cipherBytes }];
    const hmac = manifestSignature(MATERIAL, Buffer.from(body.encryption.salt, 'base64'), body);
    await writePruneManifest(box, { ...body, hmac }, fileName);

    const inventory = await readInventory(box.dir, MATERIAL);
    const entry = inventory.find((backup) => backup.manifestPath === join(box.dir, fileName));
    assert.equal(entry?.good, true, `${fileName} must be good: ${entry?.problems.join(', ')}`);
  }

  async function assertPruneRefused(box, manifest, name, reason, flags = []) {
    const before = await leftAfter(box);
    const pruned = box.backup(['prune', ...flags, ...retainNewest, '--json']);
    const lines = pruned.stdout.trim().split('\n');
    const jsonLine = lines.pop();
    const verdict = [...lines, pruned.stderr].join('\n');
    assert.deepEqual(await leftAfter(box), before, verdict);
    assert.equal(pruned.status, 1, verdict);
    assert.match(verdict, /FAIL.*prune.*nothing was deleted/);
    const manifestPath = join(box.dir, `${manifest.id}.manifest.json`);
    for (const detail of [manifestPath, name, reason]) assert.ok(verdict.includes(detail), verdict);

    const json = JSON.parse(jsonLine);
    assert.equal(json.applied, false);
    assert.equal(json.offences.length, 1);
    const [offence] = json.offences;
    assert.equal(offence.manifestPath, manifestPath);
    assert.equal(offence.name, name);
    assert.ok(offence.reason.includes(reason), offence.reason);
    return verdict;
  }

  const LINK_HINT = /holds a link or special file, which create never writes/;

  // Every offence is named exactly once, kept-side ones under the kept manifest that names them.
  async function assertLinksRefused(box, expected, flags) {
    const before = await leftAfter(box);
    const pruned = box.backup(['prune', ...flags, ...retainNewest, '--json']);
    const lines = pruned.stdout.trim().split('\n');
    const json = JSON.parse(lines.pop());
    const verdict = [...lines, pruned.stderr].join('\n');
    assert.deepEqual(await leftAfter(box), before, verdict);
    assert.equal(pruned.status, 1, verdict);
    assert.match(verdict, /FAIL.*prune.*nothing was deleted/);
    assert.match(verdict, LINK_HINT);
    assert.equal(json.applied, false);
    const key = (offence) => [offence.name, offence.manifestPath, offence.reason, offence.kept === true];
    assert.deepEqual(
      json.offences.map(key).sort(),
      expected
        .map(({ backup, name, kind, kept }) => [
          name,
          join(box.dir, `${backup.id}.manifest.json`),
          `is ${kind}, which create never writes`,
          kept,
        ])
        .sort(),
    );
    for (const { name } of expected) assert.ok(verdict.includes(join(box.dir, name)), verdict);
    return verdict;
  }

  const dumpOf = (backup) => backup.files.find((file) => file.payload === 'database').name;

  for (const flags of [[], ['--apply']]) {
    it(`refuses a kept dump named by an older manifest (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older, newer] = createPrunePair(box);
        const keptDump = newer.files.find((file) => file.payload === 'database');
        await writePruneManifest(box, { ...older, files: [...older.files, keptDump] });
        const verdict = await assertPruneRefused(box, older, keptDump.name, `kept backup ${newer.id}`, flags);
        assert.match(verdict, /confirm which backup owns each file/);
        assert.doesNotMatch(verdict, /changed outside this tool/);
        assert.doesNotMatch(verdict, LINK_HINT);

        if (flags.includes('--apply')) {
          await writePruneManifest(box, older);
          const ordinary = box.backup(['prune', '--apply', ...retainNewest]);
          assert.equal(ordinary.status, 0, ordinary.output);
          assert.deepEqual(
            await leftAfter(box),
            [`${newer.id}.manifest.json`, ...newer.files.map((file) => file.name)].sort(),
          );
        }
      } finally {
        await box.cleanup();
      }
    });

    // Where case folds, `.ENC` is the kept dump itself; elsewhere it is a name create never writes.
    for (const [variant, reason] of [
      ['enc', ({ newer }) => `is named by kept backup ${newer.id}`],
      ['ENC', ({ junkId }) => `is not a file create writes for ${junkId}`],
    ]) {
      it(`refuses a junk manifest naming the kept dump as .${variant} (${flags[0] ?? 'plan'})`, async () => {
        const box = await sandbox();
        try {
          const [, newer] = createPrunePair(box);
          const junkId = newer.files
            .find((file) => file.payload === 'database')
            .name.slice(0, -'.enc'.length);
          const name = `${junkId}.${variant}`;
          await writePruneManifest(box, { id: junkId, files: [{ name }] });

          await assertPruneRefused(box, { id: junkId }, name, reason({ junkId, newer }), flags);
        } finally {
          await box.cleanup();
        }
      });
    }

    it(`refuses a case variant of a kept manifest's name (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older, newer] = createPrunePair(box);
        const owner = `${older.id}.copy`;
        await writePruneManifest(box, newer, `${owner}.manifest.json`);
        const name = `${owner}.MANIFEST.JSON`;
        await writePruneManifest(box, { ...older, files: [...older.files, { name }] });

        await assertPruneRefused(box, older, name, `is not a file create writes for ${older.id}`, flags);
      } finally {
        await box.cleanup();
      }
    });

    it(`refuses a hard link to a kept dump under the older dump's name (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older, newer] = createPrunePair(box);
        const keptDump = newer.files.find((file) => file.payload === 'database').name;
        const name = older.files.find((file) => file.payload === 'database').name;
        await unlink(join(box.dir, name));
        await link(join(box.dir, keptDump), join(box.dir, name));

        await assertPruneRefused(
          box,
          older,
          name,
          `is the same file as ${keptDump} of kept backup ${newer.id}`,
          flags,
        );
      } finally {
        await box.cleanup();
      }
    });

    it(`refuses a case variant of a backup's own payload name (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older] = createPrunePair(box);
        const name = `${older.id}.DUMP.ENC`;
        await writePruneManifest(box, { ...older, files: [...older.files, { name }] });

        await assertPruneRefused(box, older, name, `is not a file create writes for ${older.id}`, flags);
      } finally {
        await box.cleanup();
      }
    });

    it(`refuses a kept backup's dump that is a symbolic link (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older, newer] = createPrunePair(box);
        await unlink(join(box.dir, dumpOf(newer)));
        await symlink(dumpOf(older), join(box.dir, dumpOf(newer)));
        const inventory = await readInventory(box.dir, MATERIAL);
        assert.equal(
          inventory.find((backup) => backup.id === newer.id)?.good,
          true,
          'the kept backup is good',
        );

        const verdict = await assertLinksRefused(
          box,
          [{ backup: newer, name: dumpOf(newer), kind: 'a symbolic link', kept: true }],
          flags,
        );
        assert.ok(verdict.includes(`kept ${newer.id} names a file that is a symbolic link`), verdict);
      } finally {
        await box.cleanup();
      }
    });

    // An unsigned manifest whose body copies the newest id is kept with it; the headline must name the file.
    it(`names a kept manifest by its file name, not its body's id (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older, newer] = createPrunePair(box);
        await symlink(dumpOf(older), join(box.dir, 'junk.dump.enc'));
        await writePruneManifest(box, { ...newer, files: [{ name: 'junk.dump.enc' }] }, 'junk.manifest.json');

        const verdict = await assertLinksRefused(
          box,
          [{ backup: { id: 'junk' }, name: 'junk.dump.enc', kind: 'a symbolic link', kept: true }],
          flags,
        );
        assert.ok(verdict.includes('kept junk names a file that is a symbolic link'), verdict);
        assert.ok(!verdict.includes(`kept ${newer.id} names`), verdict);
      } finally {
        await box.cleanup();
      }
    });

    it(`refuses a deletable dump that is a symbolic link (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older, newer] = createPrunePair(box);
        await unlink(join(box.dir, dumpOf(older)));
        await symlink(dumpOf(newer), join(box.dir, dumpOf(older)));

        await assertLinksRefused(
          box,
          [{ backup: older, name: dumpOf(older), kind: 'a symbolic link', kept: false }],
          flags,
        );
      } finally {
        await box.cleanup();
      }
    });

    it(`refuses a two-hop symlink chain through a deletable dump (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older, newer] = createPrunePair(box);
        await rename(join(box.dir, dumpOf(newer)), join(box.dir, 'real.bin'));
        await unlink(join(box.dir, dumpOf(older)));
        await symlink('real.bin', join(box.dir, dumpOf(older)));
        await symlink(dumpOf(older), join(box.dir, dumpOf(newer)));
        const inventory = await readInventory(box.dir, MATERIAL);
        assert.deepEqual(
          inventory.map((backup) => [backup.id, backup.good]),
          [
            [newer.id, true],
            [older.id, true],
          ],
        );

        await assertLinksRefused(
          box,
          [
            { backup: newer, name: dumpOf(newer), kind: 'a symbolic link', kept: true },
            { backup: older, name: dumpOf(older), kind: 'a symbolic link', kept: false },
          ],
          flags,
        );
      } finally {
        await box.cleanup();
      }
    });

    it(`refuses a deletable payload that is a directory (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older] = createPrunePair(box);
        const name = older.files.find((file) => file.payload === 'globals').name;
        await unlink(join(box.dir, name));
        await mkdir(join(box.dir, name));

        await assertLinksRefused(box, [{ backup: older, name, kind: 'a directory', kept: false }], flags);
      } finally {
        await box.cleanup();
      }
    });

    it(`refuses a newest manifest that is a symbolic link (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [, newer] = createPrunePair(box);
        const name = `${newer.id}.manifest.json`;
        await rename(join(box.dir, name), join(box.root, name));
        await symlink(join(box.root, name), join(box.dir, name));
        const listed = box.backup(['list']);
        assert.equal(listed.status, 0, listed.output);
        assert.ok(
          listed.output.includes('manifest is a symbolic link, which create never writes'),
          listed.output,
        );
        const verified = box.backup(['verify', '--all']);
        assert.equal(verified.status, 1, verified.output);
        assert.match(
          verified.output,
          /manifest unreadable\n.*manifest is a symbolic link, which create never/,
        );

        await assertLinksRefused(box, [{ backup: newer, name, kind: 'a symbolic link', kept: false }], flags);
      } finally {
        await box.cleanup();
      }
    });

    it(`refuses a kept backup's manifest even when its name matches the older archive id (${flags[0] ?? 'plan'})`, async () => {
      const box = await sandbox();
      try {
        const [older, newer] = createPrunePair(box);
        const owner = `${older.id}.copy`;
        const name = `${owner}.manifest.json`;
        await writePruneManifest(box, newer, name);
        await addSignedPruneFile(box, older, name);

        await assertPruneRefused(box, older, name, `is the manifest of kept backup ${owner}`, flags);
      } finally {
        await box.cleanup();
      }
    });
  }

  it('names a symlinked payload once when its manifest lists it twice, on either side', async () => {
    const box = await sandbox();
    try {
      const [older, newer] = createPrunePair(box);
      await addSignedPruneFile(box, newer, dumpOf(newer));
      const olderDump = older.files.find((file) => file.payload === 'database');
      await writePruneManifest(box, { ...older, files: [...older.files, olderDump] });
      for (const backup of [older, newer]) {
        await rename(join(box.dir, dumpOf(backup)), join(box.root, dumpOf(backup)));
        await symlink(join(box.root, dumpOf(backup)), join(box.dir, dumpOf(backup)));
      }

      const verdict = await assertLinksRefused(
        box,
        [
          { backup: newer, name: dumpOf(newer), kind: 'a symbolic link', kept: true },
          { backup: older, name: dumpOf(older), kind: 'a symbolic link', kept: false },
        ],
        [],
      );
      for (const headline of [`kept ${newer.id} names`, `${older.id} would delete`]) {
        assert.equal(verdict.split(headline).length, 2, verdict);
      }
    } finally {
      await box.cleanup();
    }
  });

  it('refuses a deletable payload that is a FIFO', async (context) => {
    const box = await sandbox();
    try {
      const [older] = createPrunePair(box);
      const name = older.files.find((file) => file.payload === 'globals').name;
      await unlink(join(box.dir, name));
      const made = spawnSync('mkfifo', [join(box.dir, name)], { encoding: 'utf8' });
      if (made.error !== undefined || made.status !== 0) {
        context.skip(`mkfifo failed (${made.error?.code ?? made.stderr.trim()}), so no FIFO. NOT a pass.`);
        return;
      }

      await assertLinksRefused(box, [{ backup: older, name, kind: 'a special file', kept: false }], []);
    } finally {
      await box.cleanup();
    }
  });

  it("refuses a deletable payload that is a hard link to a kept backup's manifest", async () => {
    const box = await sandbox();
    try {
      const [older, newer] = createPrunePair(box);
      const keptManifest = `${newer.id}.manifest.json`;
      const name = older.files.find((file) => file.payload === 'globals').name;
      await unlink(join(box.dir, name));
      await link(join(box.dir, keptManifest), join(box.dir, name));

      await assertPruneRefused(
        box,
        older,
        name,
        `is the same file as ${keptManifest} of kept backup ${newer.id}`,
      );
    } finally {
      await box.cleanup();
    }
  });

  it("refuses a deletable manifest that is a hard link to a kept backup's dump", async () => {
    const box = await sandbox();
    try {
      const [older, newer] = createPrunePair(box);
      const keptDump = newer.files.find((file) => file.payload === 'database').name;
      const name = `${older.id}.manifest.json`;
      await unlink(join(box.dir, name));
      await link(join(box.dir, keptDump), join(box.dir, name));

      await assertPruneRefused(
        box,
        older,
        name,
        `is the same file as ${keptDump} of kept backup ${newer.id}`,
      );
    } finally {
      await box.cleanup();
    }
  });

  it('refuses a file named by a kept manifest even when its name matches the older archive id', async () => {
    const box = await sandbox();
    try {
      const [older, newer] = createPrunePair(box);
      const name = older.files[0].name;
      await addSignedPruneFile(box, newer, name);

      await assertPruneRefused(box, older, name, `is named by kept backup ${newer.id}`);
    } finally {
      await box.cleanup();
    }
  });

  it('refuses to delete its own manifest when a kept backup names it', async () => {
    const box = await sandbox();
    try {
      const [older, newer] = createPrunePair(box);
      const name = `${older.id}.manifest.json`;
      await addSignedPruneFile(box, newer, name);

      await assertPruneRefused(box, older, name, `is named by kept backup ${newer.id}`, ['--apply']);
    } finally {
      await box.cleanup();
    }
  });

  it('uses the manifest filename to check the archive id of a payload', async () => {
    const box = await sandbox();
    try {
      const [older] = createPrunePair(box);
      const claimedId = `${older.id}-copy`;
      const name = `${claimedId}.dump.enc`;
      await writeFile(join(box.dir, name), 'foreign');
      await addSignedPruneFile(box, { ...older, id: claimedId }, name, `${older.id}.manifest.json`);

      await assertPruneRefused(box, older, name, `is not a file create writes for ${older.id}`);
    } finally {
      await box.cleanup();
    }
  });

  it('refuses another deletable manifest with a name that starts with the older archive id', async () => {
    const box = await sandbox();
    try {
      const [older] = createPrunePair(box);
      const name = `${older.id}.copy.manifest.json`;
      await writeFile(join(box.dir, name), '{ not json');
      await addSignedPruneFile(box, older, name);

      await assertPruneRefused(box, older, name, "is another backup's manifest");
    } finally {
      await box.cleanup();
    }
  });

  it('prunes a backup whose dump is missing, and leaves the kept backup whole', async () => {
    const box = await sandbox();
    try {
      const [older, newer] = createPrunePair(box);
      await unlink(join(box.dir, dumpOf(older)));

      const pruned = box.backup(['prune', '--apply', ...retainNewest]);
      assert.equal(pruned.status, 0, pruned.output);
      assert.match(pruned.output, new RegExp(`deleted ${older.id}`));
      assert.deepEqual(
        await leftAfter(box),
        [`${newer.id}.manifest.json`, ...newer.files.map((file) => file.name)].sort(),
      );
      const inventory = await readInventory(box.dir, MATERIAL);
      assert.deepEqual(
        inventory.map((backup) => [backup.id, backup.good]),
        [[newer.id, true]],
      );
    } finally {
      await box.cleanup();
    }
  });

  it('stops the prune on a read error other than a missing file, and names it', async () => {
    const box = await sandbox();
    try {
      const [, newer] = createPrunePair(box);
      const before = await leftAfter(box);

      const pruned = box.backup(['prune', '--apply', ...retainNewest], { FAKE_LSTAT_EIO: dumpOf(newer) });
      assert.equal(pruned.status, 1, pruned.output);
      assert.ok(
        pruned.output.includes(`prune could not read ${join(box.dir, dumpOf(newer))}: EIO`),
        pruned.output,
      );
      assert.match(pruned.output, /nothing was deleted/);
      assert.doesNotMatch(pruned.output, /deleted prl-/);
      assert.deepEqual(await leftAfter(box), before);
    } finally {
      await box.cleanup();
    }
  });

  it('prunes through an archive directory that is itself a symbolic link', async () => {
    const box = await sandbox();
    try {
      const real = join(box.root, 'real-archives');
      await mkdir(real);
      await symlink(real, box.dir);
      const [older, newer] = createPrunePair(box);
      assert.ok((await readdir(real)).includes(`${older.id}.manifest.json`), 'create wrote through the link');

      const pruned = box.backup(['prune', '--apply', ...retainNewest]);
      assert.equal(pruned.status, 0, pruned.output);
      assert.deepEqual(
        (await readdir(real)).sort(),
        [`${newer.id}.manifest.json`, ...newer.files.map((file) => file.name)].sort(),
      );
    } finally {
      await box.cleanup();
    }
  });

  it('tells the operator to inspect the archive directory when a manifest names a path', async () => {
    const box = await sandbox();
    try {
      const [older] = createPrunePair(box);
      const name = `./${older.files[0].name}`;
      await writePruneManifest(box, { ...older, files: [...older.files, { name }] });

      const verdict = await assertPruneRefused(box, older, name, 'is not a plain file name');
      assert.match(verdict, /archive directory's contents were changed outside this tool/i);
      assert.match(verdict, /inspect the directory before using --apply/i);
      assert.doesNotMatch(verdict, LINK_HINT);
    } finally {
      await box.cleanup();
    }
  });
});

describe('a create that fails before its manifest', () => {
  // Exercise publication with and without hard links.
  const MODES = [
    ['with hard links', {}],
    ['without hard links', { FAKE_NO_LINK: '1' }],
  ];
  const assertFallback = async (box, mode, atLeast) => {
    const refused = await box.refusedLinks();
    if (mode.FAKE_NO_LINK) assert.ok(refused.length >= atLeast, `link() refused ${refused.length} time(s)`);
    else assert.deepEqual(refused, []);
  };

  for (const [label, mode] of MODES) {
    it(`POSITIVE CONTROL: a create ${label} leaves both payloads and a manifest naming them`, async () => {
      const box = await sandbox();
      try {
        const created = box.backup(['create'], mode);
        assert.equal(created.status, 0, created.output);
        const names = (await readdir(box.dir)).sort();
        assert.equal(names.length, 3, names.join(', '));
        assert.ok(names.some((name) => name.endsWith('.manifest.json')));
        const listed = box.backup(['list']);
        assert.match(listed.output, /good {8}1/);
        assert.match(listed.output, /PASS inventory read/);
        assert.doesNotMatch(listed.output, /no manifest names/);
        // Both payloads and the manifest went through the fallback, not one of them.
        await assertFallback(box, mode, 3);
      } finally {
        await box.cleanup();
      }
    });
  }

  it('keeps a manifest out of the prune plan until it is ready on a filesystem without hard links', async () => {
    const box = await sandbox();
    try {
      const created = box.backup(['create'], { FAKE_NO_LINK: '1', FAKE_PLAN_BEFORE_MANIFEST: '1' });
      assert.equal(created.status, 0, created.output);
      const before = JSON.parse(await readFile(join(box.root, 'publication-plan'), 'utf8'));
      assert.equal(before.published, false, 'the final name was visible before publication');
      assert.equal(before.status, 0, before.output);
      const planned = JSON.parse(before.output);
      assert.deepEqual(planned.plan.delete, []);
      assert.deepEqual(planned.plan.keep, []);
      assert.ok(planned.strays.some(({ name }) => name.endsWith('.manifest.json.partial')));
      const listed = box.backup(['list']);
      assert.equal(listed.status, 0, listed.output);
      assert.match(listed.output, /good {8}1/);
    } finally {
      await box.cleanup();
    }
  });

  it('reports an I/O error from link and leaves the directory empty', async () => {
    const box = await sandbox();
    try {
      const created = box.backup(['create'], { FAKE_LINK_IO_ERROR: '1' });
      assert.equal(created.status, 1, created.output);
      assert.match(created.stderr, /EIO: refused by the test, link/);
      assert.deepEqual(await leftAfter(box), []);
    } finally {
      await box.cleanup();
    }
  });

  it('NEGATIVE CONTROL: a failed fallback rename removes the staging file and the published payload', async () => {
    const box = await sandbox();
    try {
      const created = box.backup(['create'], { FAKE_NO_LINK: '1', FAKE_RENAME_FAIL: '.globals.sql.enc' });
      assert.equal(created.status, 1, created.output);
      // The error names the call that failed and its errno, and blames nothing else.
      assert.match(created.stderr, /EACCES: refused by the test, rename .*\.globals\.sql\.enc\.partial'/);
      assert.match(created.stdout, /removed the 1 file\(s\) this run wrote/);
      assert.deepEqual(await leftAfter(box), []);
      await assertFallback(box, { FAKE_NO_LINK: '1' }, 2);
    } finally {
      await box.cleanup();
    }
  });

  for (const [step, env, removed] of [
    ['pg_dumpall', { FAKE_DUMPALL_FAIL: '1' }, 1],
    ['the census', { FAKE_CENSUS_FAIL: '1' }, 2],
  ]) {
    it(`NEGATIVE CONTROL: a failure in ${step} leaves no payload behind`, async () => {
      const box = await sandbox();
      try {
        const created = box.backup(['create'], env);
        assert.equal(created.status, 1, created.output);
        assert.match(
          created.output,
          /database dumped and encrypted/,
          'the dump must have been written first',
        );
        assert.deepEqual(await readdir(box.dir), []);
        assert.match(created.output, new RegExp(`removed the ${removed} file\\(s\\) this run wrote`));
      } finally {
        await box.cleanup();
      }
    });
  }

  it('NEGATIVE CONTROL: list counts and names a payload no manifest names, and prune leaves it', async () => {
    const box = await sandbox();
    try {
      assert.equal(box.backup(['create']).status, 0);
      const good = await readdir(box.dir);
      let goodBytes = 0;
      for (const name of good)
        if (!name.endsWith('.json')) goodBytes += (await stat(join(box.dir, name))).size;
      const strays = [
        { name: 'prl-fakedb-20261207T073146Z.dump.enc', bytes: 317 },
        { name: 'prl-fakedb-20261207T080000Z.dump.enc.partial', bytes: 64 },
      ];
      for (const stray of strays) await writeFile(join(box.dir, stray.name), Buffer.alloc(stray.bytes, 1));
      // Unreadable, so not good, so in prune's delete set: prune has something to delete beside the strays.
      await writeFile(join(box.dir, 'prl-fakedb-20261101T000000Z.manifest.json'), '{ not json');

      const listed = box.backup(['list']);
      assert.equal(listed.status, 0, listed.output);
      for (const stray of strays) assert.match(listed.output, new RegExp(`${stray.name}  ${stray.bytes} B`));
      assert.match(listed.output, /unnamed {5}2 file\(s\), 381 B/);
      assert.match(listed.output, /WARN inventory read; 2 file\(s\) no manifest names/);
      const json = JSON.parse(box.backup(['list', '--quiet', '--json']).output);
      assert.deepEqual(json.strays, strays);
      // 987 B when measured; formatted as list does, so a longer header crossing into KiB does not fail.
      const total = goodBytes + 381;
      const human = total < 1024 ? `${total} B` : `${(total / 1024).toFixed(1)} KiB`;
      assert.match(listed.output, new RegExp(`on disk {5}${human.replace('.', '\\.')}\\n`));

      const retain = ['--daily', '0', '--weekly', '0', '--monthly', '0'];
      const planned = JSON.parse(box.backup(['prune', '--quiet', '--json', ...retain]).output);
      assert.equal(planned.applied, false);
      assert.deepEqual(planned.strays, strays);
      const pruned = box.backup(['prune', '--apply', ...retain]);
      assert.equal(pruned.status, 0, pruned.output);
      assert.match(pruned.output, /deleted prl-fakedb-20261101T000000Z/);
      for (const stray of strays) assert.match(pruned.output, new RegExp(`left {4}${stray.name}`));
      assert.deepEqual((await readdir(box.dir)).sort(), [...good, ...strays.map((s) => s.name)].sort());
    } finally {
      await box.cleanup();
    }
  });

  it('NEGATIVE CONTROL: a tool that exits 0 with no output fails the create and leaves nothing', async () => {
    const box = await sandbox();
    try {
      const created = box.backup(['create'], { FAKE_DUMPALL_EMPTY: '1' });
      assert.equal(created.status, 1, created.output);
      assert.match(created.stderr, /pg_dumpall produced no output at all/);
      assert.match(created.stdout, /removed the 1 file\(s\) this run wrote/);
      assert.deepEqual(await leftAfter(box), []);
    } finally {
      await box.cleanup();
    }
  });

  it('NEGATIVE CONTROL: a payload that cannot be placed leaves no file of its own behind', async () => {
    const box = await sandbox();
    try {
      // A directory at the destination, made while the tool runs, so the name was free when the run began.
      const created = box.backup(['create'], { FAKE_DUMPALL_BLOCK: '1' });
      assert.equal(created.status, 1, created.output);
      const [blocker] = await leftAfter(box);
      assert.match(blocker, /^prl-fakedb-\d{8}T\d{6}Z\.globals\.sql\.enc$/);
      assert.match(created.stderr, new RegExp(`${blocker} already exists`));
      assert.deepEqual(await leftAfter(box), [blocker]);
      assert.deepEqual(await readdir(join(box.dir, blocker)), ['blocker']);
    } finally {
      await box.cleanup();
    }
  });

  for (const [label, mode] of MODES)
    for (const [what, env, suffix, removed] of [
      ['dump', { FAKE_FOREIGN_DUMP: '1' }, '.dump.enc', 0],
      ['manifest', { FAKE_FOREIGN_MANIFEST: '1' }, '.manifest.json', 2],
    ]) {
      it(`NEGATIVE CONTROL: ${label}, a file at the ${what}'s name is neither replaced nor removed`, async () => {
        const box = await sandbox();
        try {
          const created = box.backup(['create'], { ...env, ...mode });
          assert.equal(created.status, 1, created.output);
          const left = await leftAfter(box);
          assert.equal(left.length, 1, left.join(', '));
          assert.ok(left[0].endsWith(suffix), left[0]);
          assert.equal(await readFile(join(box.dir, left[0]), 'utf8'), 'foreign');
          assert.match(created.stderr, new RegExp(`${left[0]} already exists`));
          if (removed > 0) assert.match(created.stdout, new RegExp(`removed the ${removed} file\\(s\\)`));
          await assertFallback(box, mode, removed + 1);
        } finally {
          await box.cleanup();
        }
      });
    }

  it('NEGATIVE CONTROL: a leftover .partial of the same name is refused, not truncated', async () => {
    const box = await sandbox();
    try {
      await mkdir(box.dir);
      // Every id the run can take in the next ten seconds, since the id is the second it starts in.
      const now = Date.now();
      const partials = Array.from({ length: 10 }, (_, s) => {
        const stamp = archiveStamp(new Date(now + s * 1000));
        return `prl-fakedb-${stamp}.dump.enc.partial`;
      });
      for (const name of partials) await writeFile(join(box.dir, name), 'foreign');
      const created = box.backup(['create']);
      assert.equal(created.status, 1, created.output);
      assert.match(created.stderr, /\.dump\.enc\.partial already exists/);
      assert.deepEqual(await leftAfter(box), [...partials].sort());
      for (const name of partials) assert.equal(await readFile(join(box.dir, name), 'utf8'), 'foreign');
    } finally {
      await box.cleanup();
    }
  });

  for (const flags of [['--quiet'], []]) {
    it(`NEGATIVE CONTROL: a file cleanup cannot remove is named on stderr and not counted (${
      flags.join(' ') || 'no flags'
    })`, { skip: asRoot && ROOT_SKIP }, async () => {
      const box = await sandbox();
      try {
        const created = box.backup(['create', ...flags], { FAKE_DUMPALL_READONLY: '1' });
        await chmod(box.dir, 0o700);
        assert.equal(created.status, 1, created.output);
        const left = await leftAfter(box);
        // Both are still there, so the removal really failed rather than the test reading a void.
        assert.equal(left.length, 2, left.join(', '));
        for (const name of left) assert.match(created.stderr, new RegExp(`could not remove .*${name}\\n`));
        assert.ok(left.some((name) => name.endsWith('.dump.enc')));
        assert.ok(left.some((name) => name.endsWith('.globals.sql.enc.partial')));
        // The cause stays the error, not the cleanup's.
        assert.match(created.stderr, /pg_dumpall/);
        if (flags.includes('--quiet')) assert.equal(created.stdout, '');
        else {
          assert.match(created.stdout, /backup create/);
          assert.doesNotMatch(created.stdout, /removed the/);
        }
      } finally {
        await chmod(box.dir, 0o700).catch(() => undefined);
        await box.cleanup();
      }
    });
  }

  for (const [label, mode] of MODES)
    it(`NEGATIVE CONTROL: ${label}, a failing create of the same second never removes a passing one`, async () => {
      const box = await sandbox();
      try {
        const passing = box.start(['create', '--no-globals'], { ...mode, FAKE_BARRIER: 'pass' });
        // Takes its id once the passing run's dump is placed, dumps once that run is done, then fails:
        // with rename() it replaced that dump and its cleanup deleted it.
        const failing = box.start(['create'], {
          ...mode,
          FAKE_BARRIER: 'fail',
          FAKE_START_AFTER_DUMP: '1',
          FAKE_AFTER_MANIFEST: '1',
          FAKE_DUMPALL_FAIL: '1',
        });
        for (const who of ['pass', 'fail']) {
          for (let i = 0; i < 1000; i += 1) {
            if ((await readdir(box.root)).includes(`ready-${who}`)) break;
            await new Promise((wait) => setTimeout(wait, 10));
          }
        }
        // Released just after a second turns, so both take the same id.
        await new Promise((wait) => setTimeout(wait, 1020 - (Date.now() % 1000)));
        await writeFile(join(box.root, 'go'), '');
        const [pass, fail] = await Promise.all([passing, failing]);
        assert.equal(pass.status, 0, pass.output);
        assert.match(pass.output, /PASS backup created/);
        assert.equal(fail.status, 1, fail.output);
        const left = await leftAfter(box);
        const id = left.find((name) => name.endsWith('.manifest.json'))?.replace('.manifest.json', '');
        assert.deepEqual(left, [`${id}.dump.enc`, `${id}.manifest.json`]);
        // Both runs reached for one name, or this proved nothing about the race.
        assert.match(fail.output, new RegExp(`${id}\\.dump\\.enc(\\.partial)? already exists`));
        const listed = box.backup(['list']);
        assert.match(listed.output, /good {8}1/);
        assert.match(listed.output, /PASS inventory read/);
        // The passing run's dump and manifest; the failing run may be refused at its .partial before link().
        await assertFallback(box, mode, 2);
      } finally {
        await box.cleanup();
      }
    });
});
