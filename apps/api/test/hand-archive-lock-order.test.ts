/**
 * The hand archive holds every seated learner's `prl.users` row until it commits, so it must take them in
 * the order the enrolment CLI and erasure do. On the default statement timeout, so `deadlock_timeout` (1s)
 * detects a deadlock before anything is cancelled.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { COMMITMENT_VERSION, type HandResult, parseCard } from '@prl/poker-engine';
import { closeDatabase, configureDatabase, getSql, type Sql } from '../src/db.ts';
import { createCohort } from '../src/repositories/enrolments.ts';
import { abandonInterruptedHands, complete } from '../src/repositories/hands.ts';
import { newHandId, newRoomId, newUserId } from '../src/repositories/ids.ts';
import type { Db } from '../src/repositories/sql.ts';
import { deleteAccount } from '../src/repositories/users.ts';
import { type HandArchive, postgresArchive } from '../src/rooms/registry.ts';
import type { ArchivedDeal } from '../src/rooms/table.ts';
import { adminDatabaseUrl, testClientFor, withAdminSql } from './helpers/database.ts';
import {
  announceSkipUnlessDatabase,
  DB_SKIP_REASON,
  deleteFixtures,
  insertGuest,
  insertRoom,
  TEST_DATABASE_URL,
  testConfig,
} from './helpers/hands-app.ts';

announceSkipUnlessDatabase('the hand archive against concurrent lockers of prl.users');

const CLI = fileURLToPath(new URL('../scripts/enrolments.mjs', import.meta.url));
const ROOT = 'd'.repeat(64);

let archive: HandArchive | null = null;
let holderClient: Sql | null = null;
const created: { readonly roomIds: string[]; readonly userIds: string[]; readonly cohortKeys: string[] } = {
  roomIds: [],
  userIds: [],
  cohortKeys: [],
};

before(() => {
  if (TEST_DATABASE_URL === undefined) return;
  configureDatabase(testConfig());
  archive = postgresArchive(getSql);
  holderClient = testClientFor(TEST_DATABASE_URL);
});

after(async () => {
  if (holderClient !== null) await deleteFixtures(holderClient, created.roomIds, created.userIds);
  if (created.cohortKeys.length > 0) {
    await withAdminSql(async (admin) => {
      const keys = created.cohortKeys;
      await admin`
        delete from prl.audit_log
         where detail->>'cohortKey' in ${admin(keys)}
            or detail->>'cohortId' in (select id from prl.cohorts where key in ${admin(keys)})
      `;
      await admin`delete from prl.cohorts where key in ${admin(keys)}`;
    });
  }
  await holderClient?.end({ timeout: 5 });
  await closeDatabase(5_000);
});

/** `holder` is one pool of two: a lock is held on a reserved connection, and the other reads. */
function ready(): { archive: HandArchive; holder: Sql } {
  assert.ok(archive !== null && holderClient !== null, 'before() configured the database');
  return { archive, holder: holderClient };
}

/** Two learners, named by the order `userLockOrder` puts them in. */
async function learners(holder: Sql): Promise<{ lo: string; hi: string }> {
  const [lo, hi] = [newUserId(), newUserId()].sort();
  assert.ok(lo !== undefined && hi !== undefined && lo < hi);
  created.userIds.push(lo, hi);
  await insertGuest(holder, lo, 'Lo');
  await insertGuest(holder, hi, 'Hi');
  return { lo, hi };
}

async function room(holder: Sql, ownerId: string): Promise<string> {
  const roomId = newRoomId();
  created.roomIds.push(roomId);
  await insertRoom(holder, roomId, ownerId);
  return roomId;
}

function deal(roomId: string, handNumber: number, seat0: string, seat1: string): ArchivedDeal {
  const handId = newHandId();
  return {
    handId,
    roomId,
    handNumber,
    buttonSeat: 0,
    config: { smallBlind: 1, bigBlind: 2, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
    commitmentRoot: ROOT,
    commitmentContext: `prl-deck-v2|${handId}`,
    randomSourceKind: 'csprng',
    seats: [
      {
        seat: 0,
        userId: seat0,
        isBot: false,
        startingStack: 200,
        holeCards: [parseCard('Ah'), parseCard('Kh')],
        status: 'active',
      },
      {
        seat: 1,
        userId: seat1,
        isBot: false,
        startingStack: 200,
        holeCards: [parseCard('7c'), parseCard('2d')],
        status: 'active',
      },
    ],
  };
}

/** Seat 1 wins the blinds, so `result.awards` names its learner. */
function wonBySeatOne(handId: string, winner: string): HandResult {
  return {
    showdowns: [],
    pots: [{ amount: 3, eligibleSeats: [1], capPerSeat: 1, index: 0 }],
    awards: [{ potIndex: 0, amount: 3, seat: 1, playerId: winner, wasSplit: false, oddChips: 0 }],
    netBySeat: { 0: -1, 1: 1 },
    endedByFold: true,
    reveal: {
      commitment: {
        algorithm: 'sha256',
        version: COMMITMENT_VERSION,
        root: ROOT,
        context: `prl-deck-v2|${handId}`,
      },
      cards: [],
      complete: false,
    },
  };
}

function settled(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'resolved',
    (error: unknown) => `rejected ${String((error as { code?: unknown }).code ?? error)}`,
  );
}

/** Waits until some backend is queued behind `pid`, so the next step runs against a blocked writer. */
async function untilBlockedBy(holder: Sql, pid: number): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const rows = await holder<{ n: number }[]>`
      select count(*)::int as n from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))
    `;
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`nothing queued behind backend ${pid} within 5s`);
}

/** The backend queued behind `pid`, once there is one. */
async function blockedBehind(holder: Sql, pid: number): Promise<number> {
  await untilBlockedBy(holder, pid);
  const rows = await holder<{ pid: number }[]>`
    select pid from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))
  `;
  const [row] = rows;
  assert.ok(row !== undefined && rows.length === 1, `one backend queued behind ${pid}`);
  return row.pid;
}

/** Whether a writer's lock is already held: `free`, or the SQLSTATE `nowait` refused with. */
async function tryLock(holder: Sql, lock: (tx: Sql) => Promise<unknown>): Promise<string> {
  const reserved = await holder.reserve();
  try {
    await reserved`begin`;
    return await lock(reserved as unknown as Sql).then(
      () => 'free',
      (error: unknown) => `held ${String((error as { code?: unknown }).code ?? error)}`,
    );
  } finally {
    await reserved`rollback`;
    reserved.release();
  }
}

interface StoredHand {
  readonly completed: boolean;
  readonly seats: number;
  readonly unsettled: number;
}

async function stored(holder: Sql, handId: string): Promise<StoredHand | null> {
  const rows = await holder<StoredHand[]>`
    select h.completed_at is not null as completed,
           (select count(*)::int from prl.hand_seats s where s.hand_id = h.id) as seats,
           (select count(*)::int from prl.hand_seats s where s.hand_id = h.id and s.net_result is null)
             as unsettled
      from prl.hands h
     where h.id = ${handId}
  `;
  return rows[0] ?? null;
}

describe('the hand archive against concurrent lockers of prl.users', { skip: DB_SKIP_REASON }, () => {
  it('handStarted retries a deal Postgres aborted to break a deadlock, so the hand is kept', async () => {
    const { archive, holder } = ready();
    const { lo, hi } = await learners(holder);
    const dealt = deal(await room(holder, lo), 1, lo, hi);

    // Held in the opposite order to the archive's, which no ordering can avoid.
    const locker = await holder.reserve();
    let lockerOutcome = 'committed';
    let archived: Promise<string>;
    try {
      await locker`begin`;
      const [{ pid } = { pid: 0 }] = await locker<{ pid: number }[]>`select pg_backend_pid() as pid`;
      await locker`select id from prl.users where id = ${hi} for update`;
      archived = settled(archive.handStarted(dealt));
      await untilBlockedBy(holder, pid);
      try {
        await locker`select id from prl.users where id = ${lo} for update`;
        await locker`commit`;
      } catch (error) {
        lockerOutcome = `rejected ${String((error as { code?: unknown }).code ?? error)}`;
        await locker`rollback`;
      }
    } finally {
      locker.release();
    }

    // Postgres picks the victim by whose deadlock_timeout fires first, which is timing; either way the
    // hand must be kept, and when the archive was aborted the retry is what kept it.
    assert.ok(['committed', 'rejected 40P01'].includes(lockerOutcome), lockerOutcome);
    assert.equal(await archived, 'resolved', 'the deal was lost to the deadlock');
    assert.deepEqual(await stored(holder, dealt.handId), { completed: false, seats: 2, unsettled: 2 });
  });

  it('handStarted takes seated learners in userLockOrder, not seat order', async () => {
    const { archive, holder } = ready();
    const { lo, hi } = await learners(holder);
    const dealt = deal(await room(holder, lo), 1, hi, lo);

    const locker = await holder.reserve();
    let archived: Promise<string> | null = null;
    let hiWhileBlocked: string;
    try {
      await locker`begin`;
      const [{ pid } = { pid: 0 }] = await locker<{ pid: number }[]>`select pg_backend_pid() as pid`;
      await locker`select id from prl.users where id = ${lo} for update`;
      archived = settled(archive.handStarted(dealt));
      await untilBlockedBy(holder, pid);
      hiWhileBlocked = await tryLock(
        holder,
        (tx) => tx`select id from prl.users where id = ${hi} for update nowait`,
      );
    } finally {
      await locker`rollback`;
      locker.release();
    }

    assert.equal(hiWhileBlocked, 'free', 'blocked on the lower id, the deal holds no lock on the higher one');
    assert.equal(await archived, 'resolved');
    assert.deepEqual(await stored(holder, dealt.handId), { completed: false, seats: 2, unsettled: 2 });
  });

  it('abandonInterruptedHands holds learners before seats, so an erasure does not deadlock it', async () => {
    const { archive, holder } = ready();
    const { lo, hi } = await learners(holder);
    const roomId = await room(holder, lo);
    const first = deal(roomId, 1, lo, hi);
    const second = deal(roomId, 2, lo, hi);
    await archive.handStarted(first);
    await archive.handStarted(second);

    let swept: Promise<string> | null = null;
    let seatWhileBlocked = '';
    await holder.begin(async (tx) => {
      const [{ pid } = { pid: 0 }] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
      // `deleteAccount` locks the learner first; its cascade could meet the later hand's seat first.
      await tx`select id from prl.users where id = ${hi} for update`;
      await tx`select id from prl.hand_seats where hand_id = ${second.handId} and user_id = ${hi} for update`;
      swept = settled(archive.abandonInterruptedHands(roomId));
      await untilBlockedBy(holder, pid);
      seatWhileBlocked = await tryLock(
        holder,
        (lock) => lock`
          select id from prl.hand_seats where hand_id = ${first.handId} and user_id = ${hi} for update nowait
        `,
      );
      assert.notEqual(await deleteAccount(tx, hi), null, 'the learner was erased');
    });

    assert.equal(seatWhileBlocked, 'free', 'the sweep waits on the learner before it holds any seat');
    assert.equal(await swept, 'resolved');
    for (const hand of [first, second]) {
      assert.deepEqual(await stored(holder, hand.handId), { completed: true, seats: 2, unsettled: 0 });
    }
  });

  it('abandonInterruptedHands takes seated learners in userLockOrder, not seat order', async () => {
    const { archive, holder } = ready();
    const { lo, hi } = await learners(holder);
    const roomId = await room(holder, lo);
    const dealt = deal(roomId, 1, hi, lo);
    await archive.handStarted(dealt);

    const locker = await holder.reserve();
    let swept: Promise<string> | null = null;
    let hiWhileBlocked: string;
    try {
      await locker`begin`;
      const [{ pid } = { pid: 0 }] = await locker<{ pid: number }[]>`select pg_backend_pid() as pid`;
      // How the enrolment CLI holds a class list it has started on.
      await locker`select id from prl.users where id = ${lo} for update`;
      swept = settled(archive.abandonInterruptedHands(roomId));
      await untilBlockedBy(holder, pid);
      hiWhileBlocked = await tryLock(
        holder,
        (tx) => tx`select id from prl.users where id = ${hi} for update nowait`,
      );
    } finally {
      await locker`rollback`;
      locker.release();
    }

    assert.equal(
      hiWhileBlocked,
      'free',
      'blocked on the lower id, the sweep holds no lock on the higher one',
    );
    assert.equal(await swept, 'resolved');
    assert.deepEqual(await stored(holder, dealt.handId), { completed: true, seats: 2, unsettled: 0 });
  });

  it('handCompleted takes seated learners in userLockOrder, not seat order', async () => {
    const { archive, holder } = ready();
    const { lo, hi } = await learners(holder);
    const dealt = deal(await room(holder, lo), 1, lo, hi);
    await archive.handStarted(dealt);

    const locker = await holder.reserve();
    let completed: Promise<string> | null = null;
    let hiWhileBlocked: string;
    let handWhileBlocked: string;
    try {
      await locker`begin`;
      const [{ pid } = { pid: 0 }] = await locker<{ pid: number }[]>`select pg_backend_pid() as pid`;
      await locker`select id from prl.users where id = ${lo} for update`;
      completed = settled(
        archive.handCompleted({
          handId: dealt.handId,
          board: [],
          result: wonBySeatOne(dealt.handId, hi),
          seats: [
            { seat: 0, netResult: -1, status: 'folded', showedDown: false },
            { seat: 1, netResult: 1, status: 'active', showedDown: false },
          ],
        }),
      );
      await untilBlockedBy(holder, pid);
      hiWhileBlocked = await tryLock(
        holder,
        (tx) => tx`select id from prl.users where id = ${hi} for update nowait`,
      );
      // Learners before the hand row: no writer may hold a hand and then ask for a learner.
      handWhileBlocked = await tryLock(
        holder,
        (tx) => tx`select id from prl.hands where id = ${dealt.handId} for update nowait`,
      );
    } finally {
      await locker`rollback`;
      locker.release();
    }

    assert.equal(
      hiWhileBlocked,
      'free',
      'blocked on the lower id, the settlement holds no lock on the higher one',
    );
    assert.equal(handWhileBlocked, 'free', 'blocked on a learner, the settlement holds no hand row');
    assert.equal(await completed, 'resolved');
    assert.deepEqual(await stored(holder, dealt.handId), { completed: true, seats: 2, unsettled: 0 });
  });

  // A learner's sign-in writes last_seen_at (FOR NO KEY UPDATE), which a share lock must not block.
  it('handCompleted holds its learners with a lock a sign-in does not wait behind', async () => {
    const { archive, holder } = ready();
    const { lo, hi } = await learners(holder);
    const dealt = deal(await room(holder, lo), 1, lo, hi);
    await archive.handStarted(dealt);

    const seatHolder = await holder.reserve();
    let completed: Promise<string> | null = null;
    let signIn: string;
    try {
      await seatHolder`begin`;
      const [{ pid } = { pid: 0 }] = await seatHolder<{ pid: number }[]>`select pg_backend_pid() as pid`;
      await seatHolder`select seat from prl.hand_seats where hand_id = ${dealt.handId} and seat = 0 for update`;
      completed = settled(
        archive.handCompleted({
          handId: dealt.handId,
          board: [],
          result: wonBySeatOne(dealt.handId, hi),
          seats: [
            { seat: 0, netResult: -1, status: 'folded', showedDown: false },
            { seat: 1, netResult: 1, status: 'active', showedDown: false },
          ],
        }),
      );
      await untilBlockedBy(holder, pid);
      signIn = await tryLock(
        holder,
        (tx) => tx`select id from prl.users where id = ${hi} for no key update nowait`,
      );
    } finally {
      await seatHolder`rollback`;
      seatHolder.release();
    }

    assert.equal(signIn, 'free', 'a settlement in progress blocked a learner sign-in');
    assert.equal(await completed, 'resolved');
  });

  it('handCompleted holds its learners, so an erasure waits and then scrubs the result', async () => {
    const { archive, holder } = ready();
    const { lo, hi } = await learners(holder);
    const [owner, erased] = [lo, hi];
    const dealt = deal(await room(holder, owner), 1, owner, erased);
    await archive.handStarted(dealt);

    const locker = await holder.reserve();
    let completed: Promise<string> | null = null;
    let erasure: Promise<string> | null = null;
    let erasureWhileSettling: string;
    try {
      await locker`begin`;
      const [{ pid } = { pid: 0 }] = await locker<{ pid: number }[]>`select pg_backend_pid() as pid`;
      // Stops the settlement between its hands update and its seats, while its result is not yet visible.
      await locker`select id from prl.hand_seats where hand_id = ${dealt.handId} and seat = 0 for update`;
      completed = settled(
        archive.handCompleted({
          handId: dealt.handId,
          board: [],
          result: wonBySeatOne(dealt.handId, erased),
          seats: [
            { seat: 0, netResult: -1, status: 'folded', showedDown: false },
            { seat: 1, netResult: 1, status: 'active', showedDown: false },
          ],
        }),
      );
      const settling = await blockedBehind(holder, pid);
      const erasing = settled(getSql().begin((tx) => deleteAccount(tx, erased)));
      erasure = erasing;
      erasureWhileSettling = await Promise.race([
        erasing.then((outcome) => `finished first, ${outcome}`),
        untilBlockedBy(holder, settling).then(() => 'waiting'),
      ]);
    } finally {
      await locker`rollback`;
      locker.release();
    }

    assert.equal(await completed, 'resolved');
    assert.equal(await erasure, 'resolved');
    const rows = await holder<{ names: boolean }[]>`
      select position(${JSON.stringify(erased)} in result::text) > 0 as names
        from prl.hands where id = ${dealt.handId}
    `;
    assert.deepEqual(
      rows.map((row) => row.names),
      [false],
      'the stored result no longer names the erased learner',
    );
    assert.equal(erasureWhileSettling, 'waiting', 'the erasure queued behind the settlement');
  });

  const commands = [
    {
      command: 'revoke',
      args: ['--reason', 'lock order probe'],
      outcome: /0 revoked, 2 had nothing to revoke/u,
    },
    { command: 'grant', args: ['--reference', 'PO-lock-order'], outcome: /2 granted, 0 already enrolled/u },
  ] as const;
  for (const { command, args, outcome } of commands) {
    it(`the enrolment CLI's ${command} locks a class list in userLockOrder, not list order`, async () => {
      const { holder } = ready();
      const { lo, hi } = await learners(holder);
      const adminUrl = adminDatabaseUrl();
      assert.ok(adminUrl !== undefined, 'the CLI writes as the migrating identity');
      const cohortKey = `lock-order-${newRoomId().slice(-8).toLowerCase()}`;
      created.cohortKeys.push(cohortKey);
      await withAdminSql((admin) =>
        admin.begin((tx) =>
          createCohort(tx, { key: cohortKey, name: 'Lock order probe', startsAt: new Date('2099-03-01') }),
        ),
      );

      const locker = await holder.reserve();
      let cli: Promise<{ code: number | null; output: string }> | null = null;
      let hiWhileBlocked: string;
      try {
        await locker`begin`;
        const [{ pid } = { pid: 0 }] = await locker<{ pid: number }[]>`select pg_backend_pid() as pid`;
        await locker`select id from prl.users where id = ${lo} for update`;
        // The class list names the higher id first.
        cli = run(
          [command, '--cohort', cohortKey, '--by', 'Lock order probe', ...args, '--user', hi, '--user', lo],
          adminUrl,
        );
        await untilBlockedBy(holder, pid);
        hiWhileBlocked = await tryLock(
          holder,
          (tx) => tx`select id from prl.users where id = ${hi} for update nowait`,
        );
      } finally {
        await locker`rollback`;
        locker.release();
      }

      assert.equal(
        hiWhileBlocked,
        'free',
        'blocked on the lower id, the CLI holds no lock on the higher one',
      );
      const done = await cli;
      assert.equal(done?.code, 0, done?.output);
      assert.match(done?.output ?? '', outcome);
    });
  }
});

function run(args: readonly string[], url: string): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { PATH: process.env['PATH'] ?? '', NO_COLOR: '1', DATABASE_MIGRATION_URL: url },
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

/** A pool whose every transaction fails with `code`, counting how many were begun. */
function failingPool(code: string): { handle: Db; begun: () => number } {
  let begun = 0;
  const handle = {
    begin: () => {
      begun += 1;
      return Promise.reject(Object.assign(new Error(`stub ${code}`), { code }));
    },
  };
  return { handle: handle as unknown as Db, begun: () => begun };
}

/** A caller's transaction whose every statement fails with `code`. */
function failingTransaction(code: string): { handle: Db; statements: () => number } {
  let statements = 0;
  const tag = (): Promise<never> => {
    statements += 1;
    return Promise.reject(Object.assign(new Error(`stub ${code}`), { code }));
  };
  const handle = Object.assign(tag, { savepoint: () => Promise.resolve(), begin: tag });
  return { handle: handle as unknown as Db, statements: () => statements };
}

/** A caller's transaction that reads `seated` as the hand's learners and records the order it locks. */
function recordingTransaction(seated: readonly string[]): { handle: Db; locked: string[] } {
  const locked: string[] = [];
  const tag = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const text = strings.join('$');
    if (text.includes('select distinct')) return Promise.resolve(seated.map((id) => ({ user_id: id })));
    if (text.includes('for key share')) locked.push(String(values[0]));
    return Promise.resolve([]);
  };
  const handle = Object.assign(tag, { savepoint: () => Promise.resolve() });
  return { handle: handle as unknown as Db, locked };
}

describe('the archive sorts the learners it locks itself, whatever order the database returns', () => {
  it('in abandonInterruptedHands', async () => {
    const { handle, locked } = recordingTransaction(['user_b', 'user_a']);
    await abandonInterruptedHands(handle, 'room_stub');
    assert.deepEqual(locked, ['user_a', 'user_b']);
  });

  it('in complete', async () => {
    const { handle, locked } = recordingTransaction(['user_b', 'user_a']);
    const input = { handId: 'hand_stub', board: [], result: wonBySeatOne('hand_stub', 'user_a'), seats: [] };
    await assert.rejects(complete(handle, input), { code: 'hand_not_active' });
    assert.deepEqual(locked, ['user_a', 'user_b']);
  });
});

describe('the archive retries a deadlock victim, and nothing else', () => {
  it('begins a deadlocked transaction three times, then gives up', async () => {
    const { handle, begun } = failingPool('40P01');
    await assert.rejects(abandonInterruptedHands(handle, 'room_stub'), { code: '40P01' });
    assert.equal(begun(), 3);
  });

  it('settles a deadlocked hand three times, then gives up', async () => {
    const { handle, begun } = failingPool('40P01');
    const input = {
      handId: 'hand_stub',
      board: [],
      result: wonBySeatOne('hand_stub', 'user_stub'),
      seats: [],
    };
    await assert.rejects(complete(handle, input), { code: '40P01' });
    assert.equal(begun(), 3);
  });

  it('does not retry a statement timeout', async () => {
    const { handle, begun } = failingPool('57014');
    await assert.rejects(abandonInterruptedHands(handle, 'room_stub'), { code: '57014' });
    assert.equal(begun(), 1);
  });

  it("does not retry inside a caller's transaction, which a deadlock has already aborted", async () => {
    const { handle, statements } = failingTransaction('40P01');
    await assert.rejects(abandonInterruptedHands(handle, 'room_stub'), { code: '40P01' });
    assert.equal(statements(), 1);
  });
});
