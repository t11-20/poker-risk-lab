import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Postgres stores a SCRAM verifier. The password stays in demo.env and never reaches the server log.
const ROUNDS = 4096;
const ROLES = [
  ['prl_api', 'PRL_STAGING_API_DB_PASSWORD', 'prl_app'],
  ['prl_deployer', 'DEPLOYER_PASSWORD', 'prl_migrator'],
];

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function readValues(text) {
  const values = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    values[trimmed.slice(0, eq)] = unquote(trimmed.slice(eq + 1));
  }
  return values;
}

function verifier(password) {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, ROUNDS, 32, 'sha256');
  const client = createHmac('sha256', salted).update('Client Key').digest();
  const server = createHmac('sha256', salted).update('Server Key').digest();
  const stored = createHash('sha256').update(client).digest();
  const b64 = (raw) => raw.toString('base64');
  // Postgres splits this secret on dollar signs. A template would swallow the
  // separator that has to sit in front of StoredKey.
  return ['SCRAM-SHA-256', `${ROUNDS}:${b64(salt)}`, `${b64(stored)}:${b64(server)}`].join('$');
}

function die(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const values = readValues(readFileSync(0, 'utf8'));
const statements = ['BEGIN;'];
for (const [role, key, group] of ROLES) {
  const password = values[key] ?? '';
  if (!/^[0-9a-f]{64}$/.test(password)) die(`demo.env ${key} is not 64 hex characters`);
  const stored = verifier(password);
  if (stored.includes("'")) die(`refusing a verifier with a quote for ${role}`);
  statements.push(
    `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}') THEN ` +
      `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; ` +
      'END IF; END $$;',
    `ALTER ROLE ${role} LOGIN PASSWORD '${stored}';`,
    `GRANT ${group} TO ${role};`,
  );
}
statements.push('COMMIT;');
process.stdout.write(`${statements.join('\n')}\n`);
