/**
 * `db:verify` is run by hand against a restored backup, with a hand-typed DATABASE_URL. An unencoded `/`
 * in the password makes the URL unparseable, and that error must not print the password.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const VERIFY = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'verify-schema.mjs');
const PASSWORD = 'pa/ssFAKE';

describe('verify-schema.mjs — an unparseable DATABASE_URL', () => {
  it('exits non-zero without printing the password', () => {
    const result = spawnSync(process.execPath, [VERIFY], {
      encoding: 'utf8',
      env: { PATH: process.env['PATH'], DATABASE_URL: `postgres://probeuser:${PASSWORD}@127.0.0.1:1/db` },
      timeout: 30_000,
    });
    assert.notEqual(result.status, 0, `the script must fail:\n${result.stdout}${result.stderr}`);
    assert.equal(result.stdout.includes('pa/ss'), false, `stdout leaked the password:\n${result.stdout}`);
    assert.equal(result.stderr.includes('pa/ss'), false, `stderr leaked the password:\n${result.stderr}`);
    assert.match(result.stderr, /DATABASE_URL was refused: ERR_INVALID_URL/);
  });
});

describe('redact', () => {
  it('removes a connection string and a password= setting from an error message', async () => {
    const module = new URL('../scripts/redact.mjs', import.meta.url).href;
    const { redact } = (await import(module)) as { redact: (value: unknown) => string };
    const said = redact(
      'connect postgres://u:pw-SECRET@h:5432/db failed, and password=pw-SECRET2 was refused',
    );
    assert.equal(said.includes('pw-SECRET'), false, said);
    assert.match(said, /postgres:\/\/\[redacted\]/);
    assert.match(said, /password=\[redacted\]/);
  });
});
