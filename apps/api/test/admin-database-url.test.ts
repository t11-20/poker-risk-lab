import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveAdminUrl } from './helpers/database.ts';

const RUNTIME = 'postgresql://prl_api:x@127.0.0.1:5432/poker_risk_lab';
const OWNER = 'postgresql://poker:x@127.0.0.1:5432/poker_risk_lab';
const CI_OWNER = 'postgres://postgres:x@127.0.0.1:5432/poker_risk_lab';

describe('the teardown identity', () => {
  it('is the migrating owner on a fresh clone, never the runtime role', () => {
    // `.env.example` sets these two and nothing else, and prl_api cannot delete a room.
    assert.equal(resolveAdminUrl({ DATABASE_URL: RUNTIME, DATABASE_MIGRATION_URL: OWNER }), OWNER);
  });

  it('prefers DATABASE_URL_ADMIN, which is how CI names it', () => {
    const env = { DATABASE_URL: RUNTIME, DATABASE_MIGRATION_URL: OWNER, DATABASE_URL_ADMIN: CI_OWNER };
    assert.equal(resolveAdminUrl(env), CI_OWNER);
  });

  it('treats a blank value as absent', () => {
    const env = { DATABASE_URL: RUNTIME, DATABASE_MIGRATION_URL: OWNER, DATABASE_URL_ADMIN: ' ' };
    assert.equal(resolveAdminUrl(env), OWNER);
  });

  it('falls back to DATABASE_URL when it is the only identity there is', () => {
    assert.equal(resolveAdminUrl({ DATABASE_URL: OWNER }), OWNER);
    assert.equal(resolveAdminUrl({}), undefined);
  });

  it('refuses an owner URL for a different database than the tests write to', () => {
    const elsewhere = 'postgresql://poker:x@127.0.0.1:5432/poker_risk_lab_other';
    assert.throws(
      () => resolveAdminUrl({ DATABASE_URL: RUNTIME, DATABASE_MIGRATION_URL: elsewhere }),
      /database poker_risk_lab_other, but DATABASE_URL names port 5432, database poker_risk_lab\./u,
    );
    assert.throws(
      () => resolveAdminUrl({ DATABASE_URL: RUNTIME, DATABASE_URL_ADMIN: OWNER.replace('5432', '55491') }),
      /port 55491/u,
    );
  });
});
