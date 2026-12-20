import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./scram-roles.mjs', import.meta.url));

function verifierMatches(verifier, password) {
  const parts = verifier.split('$');
  if (parts.length !== 3 || parts[0] !== 'SCRAM-SHA-256') return false;
  const colon = parts[1].indexOf(':');
  const iter = Number(parts[1].slice(0, colon));
  const salt = Buffer.from(parts[1].slice(colon + 1), 'base64');
  const rest = parts[2];
  const split = rest.indexOf(':');
  if (!Number.isInteger(iter) || salt.length === 0 || split < 0) return false;
  const salted = pbkdf2Sync(password, salt, iter, 32, 'sha256');
  const client = createHmac('sha256', salted).update('Client Key').digest();
  const server = createHmac('sha256', salted).update('Server Key').digest('base64');
  const stored = createHash('sha256').update(client).digest('base64');
  return stored === rest.slice(0, split) && server === rest.slice(split + 1);
}

test('the SCRAM verifier is the password Postgres will accept', () => {
  const password = 'a'.repeat(64);
  const env = `PRL_STAGING_API_DB_PASSWORD=${password}\nDEPLOYER_PASSWORD=${'b'.repeat(64)}\n`;
  const result = spawnSync(process.execPath, [script], { input: env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const passwords = {
    prl_api: password,
    prl_deployer: 'b'.repeat(64),
  };
  for (const [role, secret] of Object.entries(passwords)) {
    const match = result.stdout.match(new RegExp(`ALTER ROLE ${role} LOGIN PASSWORD '([^']+)'`));
    assert.ok(match, role);
    assert.equal(match[1].split('$').length, 3);
    assert.equal(verifierMatches(match[1], secret), true);
  }
});
