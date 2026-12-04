/**
 * Property P14: erasing an account ends every place in a course it held, on the record. For seeded sets
 * of learners, cohorts, grants and revocations, the audit log gains exactly one detached
 * `enrolment.ended_by_erasure` entry per enrolment the leaver held, carrying what the test granted, and
 * nobody else's place changes. Everything runs as the owner in one transaction that is rolled back; the
 * deletion itself runs as `prl_app`, the role `/me/delete` uses.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TransactionSql } from '../../src/db.ts';
import * as enrolments from '../../src/repositories/enrolments.ts';
import * as users from '../../src/repositories/users.ts';
import { adminDatabaseUrl, databaseSkip, testClientFor } from '../helpers/database.ts';

const CASES = 40;
const SEED_FIRST = 81001;

const missing = databaseSkip('the erasure record of enrolments');
const reason =
  missing !== false ? missing : adminDatabaseUrl() === undefined ? 'no owner database URL' : false;
if (reason !== false) console.info(`[erasure-enrolments] skipping: ${reason}`);

const ROLLBACK = new Error('rollback: this transaction was only ever a test');

async function rolledBack(
  run: (
    tx: TransactionSql,
    savepoint: (fn: (sp: TransactionSql) => Promise<void>) => Promise<void>,
  ) => Promise<void>,
): Promise<void> {
  const url = adminDatabaseUrl();
  assert.ok(url !== undefined);
  const owner = testClientFor(url);
  try {
    await owner.begin(async (tx) => {
      const savepoint = async (fn: (sp: TransactionSql) => Promise<void>): Promise<void> => {
        try {
          await tx.savepoint(async (sp) => {
            await fn(sp);
            throw ROLLBACK;
          });
        } catch (error) {
          if (error !== ROLLBACK) throw error;
        }
      };
      await run(tx, savepoint);
      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  } finally {
    await owner.end({ timeout: 5 }).catch(() => undefined);
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

interface Place {
  readonly userId: string;
  readonly cohortKey: string;
  readonly reference: string;
  readonly grantedBy: string;
  readonly live: boolean;
}

describe('property P14: erasing an account ends its places on the record', { skip: reason }, () => {
  it(`one detached entry per enrolment the leaver held, as granted, and no other place touched (property-tested, ${CASES} seeded cases, seeds ${SEED_FIRST}..)`, async () => {
    const reach = { cases: 0, severalPlaces: 0, withdrawnPlace: 0, noPlace: 0, othersKept: 0 };
    await rolledBack(async (_tx, savepoint) => {
      for (let seed = SEED_FIRST; seed < SEED_FIRST + CASES; seed += 1) {
        await savepoint(async (sp) => {
          const next = mulberry32(seed);
          const learners: string[] = [];
          for (let index = 0; index < 2 + Math.floor(next() * 3); index += 1) {
            learners.push((await users.createGuest(sp, { displayName: `Learner ${index}` })).id);
          }
          const cohorts: { id: string; key: string }[] = [];
          for (let index = 0; index < 1 + Math.floor(next() * 4); index += 1) {
            const key = `erasure-prop-${seed}-${index}`;
            const cohort = await enrolments.createCohort(sp, {
              key,
              name: `Erasure property ${seed} ${index}`,
              startsAt: new Date(Date.now() - 86_400_000),
            });
            cohorts.push({ id: cohort.id, key });
          }
          const places: Place[] = [];
          for (const userId of learners) {
            for (const cohort of cohorts) {
              if (next() < 0.45) continue;
              const reference = `ref-${seed}-${places.length}`;
              const grantedBy = next() < 0.5 ? 'registrar' : 'scholarship-office';
              const granted = await enrolments.grant(sp, {
                cohortId: cohort.id,
                userId,
                grantedBy,
                reference,
              });
              assert.equal(granted.outcome, 'granted', `seed ${seed}`);
              const withdrawn = next() < 0.3;
              if (withdrawn) {
                await enrolments.revoke(sp, {
                  cohortId: cohort.id,
                  userId,
                  revokedBy: 'registrar',
                  reason: 'withdrew',
                });
              }
              places.push({ userId, cohortKey: cohort.key, reference, grantedBy, live: !withdrawn });
            }
          }
          const leaver = learners[Math.floor(next() * learners.length)] as string;
          const expected = places
            .filter((place) => place.userId === leaver)
            .map((place) => [place.reference, place.cohortKey, place.grantedBy, place.live])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

          await sp`set local role prl_app`;
          const summary = await users.deleteAccount(sp, leaver);
          await sp`reset role`;
          assert.ok(summary !== null, `seed ${seed}: the leaver was deleted`);

          const written = await sp<
            {
              user_id: string | null;
              reference: string;
              cohort_key: string;
              granted_by: string;
              was_live: boolean;
            }[]
          >`
            select user_id, detail->>'reference' as reference, detail->>'cohortKey' as cohort_key,
                   detail->>'grantedBy' as granted_by, (detail->>'wasLive')::boolean as was_live
              from prl.audit_log
             where event = 'enrolment.ended_by_erasure' and detail->>'reference' like ${`ref-${seed}-%`}
             order by detail->>'reference'`;
          assert.deepEqual(
            written.map((entry) => [entry.reference, entry.cohort_key, entry.granted_by, entry.was_live]),
            expected,
            `seed ${seed}: the erasure record`,
          );
          for (const entry of written) assert.equal(entry.user_id, null, `seed ${seed}: names the erased`);

          const kept = await sp<{ reference: string; live: boolean }[]>`
            select e.reference, (e.revoked_at is null) as live from prl.enrolments e
             where e.reference like ${`ref-${seed}-%`} order by e.reference`;
          const others = places
            .filter((place) => place.userId !== leaver)
            .map((place) => ({ reference: place.reference, live: place.live }))
            .sort((a, b) => a.reference.localeCompare(b.reference));
          assert.deepEqual(
            kept.map((row) => ({ reference: row.reference, live: row.live })),
            others,
            `seed ${seed}: the other learners' places`,
          );

          reach.cases += 1;
          if (expected.length >= 2) reach.severalPlaces += 1;
          if (expected.some((place) => place[3] === false)) reach.withdrawnPlace += 1;
          if (expected.length === 0) reach.noPlace += 1;
          if (others.length > 0) reach.othersKept += 1;
        });
      }
    });
    assert.equal(reach.cases, CASES);
    assert.ok(reach.severalPlaces >= 6, `leavers with several places: ${JSON.stringify(reach)}`);
    assert.ok(reach.withdrawnPlace >= 6, `leavers with a withdrawn place: ${JSON.stringify(reach)}`);
    assert.ok(reach.noPlace >= 5, `leavers with no place: ${JSON.stringify(reach)}`);
    assert.ok(reach.othersKept >= 25, `cases with other learners' places: ${JSON.stringify(reach)}`);
  });
});
