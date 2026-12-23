/**
 * Erasure and the stored hand result. The engine writes each seat's user id into `result.awards` and
 * `result.showdowns`, so the hands are played through the real `RoomRegistry` and `postgresArchive`
 * rather than built by hand, and a fixture cannot leave out the field that leaks.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ACCOUNT_DELETE_CONFIRMATION, API_PATHS } from '@prl/contracts';
import { createSecureRandom } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { type AppConfig, loadConfig } from '../src/config.ts';
import {
  closeDatabase,
  configureDatabase,
  createDatabaseClient,
  type Sql,
  type TransactionSql,
} from '../src/db.ts';
import { AppError } from '../src/errors.ts';
import { newHandId, newRoomMemberId, newUserId } from '../src/repositories/ids.ts';
import * as users from '../src/repositories/users.ts';
import { type HandArchive, postgresArchive, postgresRoomStore, RoomRegistry } from '../src/rooms/registry.ts';
import type { LiveTable } from '../src/rooms/table.ts';
import { createManualClock } from '../src/rooms/timers.ts';
import { registerApiRoutes } from '../src/routes/index.ts';
import { closeSharedPool } from '../src/workers/pool.ts';
import { databaseSkip, TEST_DATABASE_URL, withAdminSql } from './helpers/database.ts';
import { persistHand } from './helpers/hand-rows.ts';
import { insertGuest, insertHand } from './helpers/hands-app.ts';

const TEST_SECRET = 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA';
const ALLOWED_ORIGIN = 'http://localhost:3000';

function testConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL ?? 'postgresql://unused:unused@127.0.0.1:5432/unused',
    PUBLIC_WEB_ORIGIN: ALLOWED_ORIGIN,
    SESSION_COOKIE_SECRET: TEST_SECRET,
    RATE_LIMIT_MAX: '5000',
    RATE_LIMIT_EXPENSIVE_MAX: '1000',
    DATABASE_POOL_MAX: '2',
    // A hand is many statements in one transaction, and the driver derives the idle-in-transaction
    // timeout from this.
    DATABASE_STATEMENT_TIMEOUT_MS: '30000',
  });
}

let client: Sql | null = null;
let skipReason: string | false = databaseSkip('erasure of the stored hand result');

if (TEST_DATABASE_URL !== undefined) {
  try {
    const probe = createDatabaseClient(testConfig());
    await probe`select 1 from prl.users limit 1`;
    client = probe;
  } catch (error) {
    skipReason = `prl schema is not reachable (${error instanceof Error ? error.name : 'error'}): run pnpm db:migrate`;
  }
}

if (skipReason !== false) {
  console.info(`[account-deletion-hand-results.test.ts] skipping database-backed tests: ${skipReason}`);
}

const dbOptions = { skip: skipReason };

const ROLLBACK = new Error('rollback: this transaction was only ever a test');

async function inRollback(fn: (tx: TransactionSql) => Promise<void>): Promise<void> {
  const handle = client;
  if (handle === null) throw new Error('inRollback called without a database');
  try {
    await handle.begin(async (tx) => {
      await fn(tx);
      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }
}

/**
 * Waits on archive writes rather than a sleep. The room's status write is the last in a hand's
 * chain, so a hand counts as written once its result and a later `open` have both landed.
 */
function archiveTap(inner: HandArchive) {
  const completed = new Set<string>();
  let opened = 0;
  const listeners = new Set<() => void>();
  const problems: string[] = [];
  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  const archive: HandArchive = {
    ...inner,
    handCompleted: async (result) => {
      await inner.handCompleted(result);
      completed.add(result.handId);
      notify();
    },
    roomStatusChanged: async (roomId, status) => {
      await inner.roomStatusChanged(roomId, status);
      if (status === 'open') opened += 1;
      notify();
    },
  };
  const until = (what: string, ready: () => boolean): Promise<void> =>
    new Promise((resolve, reject) => {
      const check = (): void => {
        if (!ready()) return;
        listeners.delete(check);
        clearTimeout(watchdog);
        resolve();
      };
      const watchdog = setTimeout(() => {
        listeners.delete(check);
        reject(new Error(`the archive never wrote ${what} (20s); problems: ${problems.join('; ')}`));
      }, 20_000);
      watchdog.unref();
      listeners.add(check);
      check();
    });
  return { archive, problems, completed, openCount: () => opened, until };
}

interface Learner {
  readonly userId: string;
  readonly displayName: string;
}

interface Table {
  readonly roomId: string;
  readonly table: LiveTable;
  readonly tap: ReturnType<typeof archiveTap>;
}

async function seatTwo(sql: Sql | TransactionSql, alice: Learner, bob: Learner): Promise<Table> {
  const tap = archiveTap(postgresArchive(() => sql));
  const registry = new RoomRegistry({
    // Never advanced, so no turn timer acts for anybody.
    clock: createManualClock(),
    random: createSecureRandom(),
    archive: tap.archive,
    store: postgresRoomStore(() => sql),
    onProblem: (message, detail) => tap.problems.push(`${message} ${JSON.stringify(detail ?? {})}`),
  });
  const created = await registry.createRoom(alice, {
    name: 'Erasure table',
    maxSeats: 6,
    smallBlind: 1,
    bigBlind: 2,
    startingStack: 200,
    actionTimeoutSeconds: 300,
  });
  const roomId = created.room.record.id;
  await registry.joinByInviteCode(bob, created.inviteCode);
  await registry.sitAtTable(roomId, alice, 0);
  await registry.sitAtTable(roomId, bob, 1);
  return { roomId, table: created.room.table, tap };
}

/**
 * `folder` folds at the first decision, so the other seat takes the pot without a showdown. With no
 * folder, everybody checks or calls to the river, which is a showdown.
 */
async function playHand(fixture: Table, viewer: string, folder: string | null): Promise<string> {
  const openedBefore = fixture.tap.openCount();
  const started = await fixture.table.startHand();
  for (let guard = 0; guard < 40; guard += 1) {
    const view = fixture.table.viewFor(viewer);
    assert.ok(view !== null, 'the viewer has no view of the table');
    if (view.street === 'complete' || view.toAct === null) break;
    const seat = view.seats.find((entry) => entry.seat === view.toAct);
    assert.ok(seat !== undefined);
    const actor = fixture.table.viewFor(seat.playerId);
    assert.ok(actor !== null);
    const legal = actor.legalActions.map((entry) => entry.type);
    const order = seat.playerId === folder ? (['fold'] as const) : (['check', 'call'] as const);
    const choice = order.find((type) => legal.includes(type));
    assert.ok(choice !== undefined, `no ${order.join('/')} in ${JSON.stringify(legal)}`);
    await fixture.table.submitAction(seat.playerId, {
      action: { type: choice },
      actionId: `act-${started.handId.slice(-8)}-${guard}`,
      expectedSequence: view.actionSequence,
    });
  }
  await fixture.tap.until(
    `the result and the reopening of ${started.handId}`,
    () => fixture.tap.completed.has(started.handId) && fixture.tap.openCount() > openedBefore,
  );
  assert.deepEqual(fixture.tap.problems, [], 'no archive write may fail');
  return started.handId;
}

interface Entry {
  readonly [key: string]: unknown;
}

interface StoredResult {
  readonly awards: readonly Entry[];
  readonly showdowns: readonly Entry[];
  readonly [key: string]: unknown;
}

async function storedResults(sql: Sql | TransactionSql, handIds: readonly string[]) {
  const rows = await sql<{ id: string; result: StoredResult }[]>`
    select id, result from prl.hands where id = any(${[...handIds]}::text[]) order by hand_number
  `;
  return new Map(rows.map((row) => [row.id, row.result]));
}

/** Every hand row, in any jsonb or text column, that still holds the id. */
async function handsNaming(sql: Sql | TransactionSql, userId: string): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    select count(*)::int as n from prl.hands h where position(${userId} in h::text) > 0
  `;
  return rows[0]?.n ?? -1;
}

function entriesNaming(result: StoredResult, userId: string): number {
  return [...result.awards, ...result.showdowns].filter((entry) => entry['playerId'] === userId).length;
}

/** What scrubbing must produce: the same result, with exactly this learner's `playerId` nulled. */
function detached(result: StoredResult, userId: string): StoredResult {
  const scrub = (entry: Entry): Entry =>
    entry['playerId'] === userId ? { ...entry, playerId: null } : entry;
  return { ...result, awards: result.awards.map(scrub), showdowns: result.showdowns.map(scrub) };
}

async function guest(sql: Sql | TransactionSql, displayName: string): Promise<Learner> {
  const row = await users.createGuest(sql, { displayName });
  return { userId: row.id, displayName: row.display_name };
}

describe('erasure detaches the learner from the stored hand result', dbOptions, () => {
  it('nulls their playerId in awards and showdowns, and changes nothing else in the result', async () => {
    await inRollback(async (tx) => {
      // The request path's role, so a missing grant fails here and not in production.
      await tx`set local role prl_app`;
      const alice = await guest(tx, 'Alice');
      const bob = await guest(tx, 'Bob');
      const fixture = await seatTwo(tx, alice, bob);
      const bobWinsUncontested = await playHand(fixture, alice.userId, alice.userId);
      const showdown = await playHand(fixture, alice.userId, null);
      const handIds = [bobWinsUncontested, showdown];

      const before = await storedResults(tx, handIds);
      const won = before.get(bobWinsUncontested);
      const shown = before.get(showdown);
      assert.ok(won !== undefined && shown !== undefined);
      // Non-zero before, so the zero after is a change.
      assert.ok(
        won.awards.some((entry) => entry['playerId'] === bob.userId),
        'the fold hand must award Bob',
      );
      assert.ok(
        shown.showdowns.some((entry) => entry['playerId'] === bob.userId),
        'the showdown hand must show Bob down',
      );
      assert.ok(
        entriesNaming(shown, alice.userId) > 0,
        'Alice must be named too, or keeping her proves nothing',
      );

      const summary = await users.deleteAccount(tx, bob.userId);
      assert.ok(summary !== null);

      assert.equal(await handsNaming(tx, bob.userId), 0, 'a hand row still names the erased learner');
      const after = await storedResults(tx, handIds);
      for (const handId of handIds) {
        const was = before.get(handId);
        assert.ok(was !== undefined);
        assert.deepEqual(
          after.get(handId),
          detached(was, bob.userId),
          `hand ${handId} changed beyond the id`,
        );
      }
      const shownAfter = after.get(showdown);
      assert.ok(shownAfter !== undefined);
      assert.equal(
        entriesNaming(shownAfter, alice.userId),
        entriesNaming(shown, alice.userId),
        'the other player must keep every entry that names them',
      );
    });
  });

  // Each column alone, so dropping any one of them from the check fails a test. A future writer that
  // copies the id somewhere new is what these stand in for.
  for (const column of ['result', 'reveal', 'config'] as const) {
    it(`refuses the erasure when a hand still names the learner in ${column}`, async () => {
      await inRollback(async (tx) => {
        await tx`set local role prl_app`;
        const alice = await guest(tx, 'Alice');
        const bob = await guest(tx, 'Bob');
        const fixture = await seatTwo(tx, alice, bob);
        const handId = await playHand(fixture, alice.userId, null);
        const planted = await tx`
          update prl.hands
             set ${tx(column)} = ${tx(column)} || jsonb_build_object('copiedBy', ${bob.userId}::text)
           where id = ${handId}
             and ${tx(column)} is not null
          returning id
        `;
        assert.equal(planted.length, 1, `the showdown hand has no ${column} to plant the id in`);

        await assert.rejects(
          users.deleteAccount(tx, bob.userId),
          (error: unknown) => {
            assert.ok(error instanceof AppError, String(error));
            assert.equal(error.code, 'internal_error');
            assert.match(String(error.logDetail), /hand_records=1\b/);
            return true;
          },
          `the self-check must see the id in ${column} and roll the erasure back`,
        );
      });
    });
  }

  // `hands_result_shape` types neither key's value, so each guard meets a row with a scalar there.
  for (const [scalar, listed] of [
    ['awards', 'showdowns'],
    ['showdowns', 'awards'],
  ] as const) {
    it(`erases past a non-array ${scalar}, and leaves it as it was`, async () => {
      await inRollback(async (tx) => {
        await tx`set local role prl_app`;
        const alice = await guest(tx, 'Alice');
        const bob = await guest(tx, 'Bob');
        const fixture = await seatTwo(tx, alice, bob);
        const handId = await playHand(fixture, alice.userId, null);
        await tx`
          update prl.hands
             set result = result || jsonb_build_object(
                   ${scalar}::text, 'not an array'::text,
                   ${listed}::text,
                   jsonb_build_array(jsonb_build_object('seat', 1, 'playerId', ${bob.userId}::text))
                 )
           where id = ${handId}
        `;

        assert.ok((await users.deleteAccount(tx, bob.userId)) !== null);

        const rows = await tx<{ result: Record<string, unknown> }[]>`
          select result from prl.hands where id = ${handId}
        `;
        assert.equal(rows[0]?.result[scalar], 'not an array');
        assert.deepEqual(rows[0]?.result[listed], [{ seat: 1, playerId: null }]);
        assert.equal(await handsNaming(tx, bob.userId), 0);
      });
    });
  }

  it('refuses the erasure when the id sits inside a non-array awards the rewrite skips', async () => {
    await inRollback(async (tx) => {
      await tx`set local role prl_app`;
      const alice = await guest(tx, 'Alice');
      const bob = await guest(tx, 'Bob');
      const fixture = await seatTwo(tx, alice, bob);
      const handId = await playHand(fixture, alice.userId, null);
      await tx`
        update prl.hands
           set result = result || jsonb_build_object(
                 'awards', jsonb_build_object('seat', 1, 'playerId', ${bob.userId}::text)
               )
         where id = ${handId}
      `;

      await assert.rejects(users.deleteAccount(tx, bob.userId), (error: unknown) => {
        assert.ok(error instanceof AppError, String(error));
        assert.match(String(error.logDetail), /hand_records=1\b/);
        return true;
      });
    });
  });

  it('cannot store the id in board, which is why the self-check does not read it', async () => {
    await inRollback(async (tx) => {
      await tx`set local role prl_app`;
      const alice = await guest(tx, 'Alice');
      const bob = await guest(tx, 'Bob');
      const fixture = await seatTwo(tx, alice, bob);
      const handId = await playHand(fixture, alice.userId, null);
      // The role can write the column, so the refusal below is the constraint and not a grant.
      const rewritten = await tx`
        update prl.hands set board = board where id = ${handId} returning id
      `;
      assert.equal(rewritten.length, 1);

      await assert.rejects(
        tx`update prl.hands set board = jsonb_build_array(${bob.userId}::text) where id = ${handId}`,
        (error: unknown) => {
          assert.equal((error as { constraint_name?: string }).constraint_name, 'hands_board_is_cards');
          return true;
        },
      );
    });
  });
});

let app: FastifyInstance | null = null;

before(async () => {
  if (skipReason !== false) return;
  configureDatabase(testConfig());
  app = await buildApp({ config: testConfig() });
  await registerApiRoutes(app);
  await app.ready();
});

after(async () => {
  await app?.close();
  await closeSharedPool();
  await closeDatabase(1_000);
  if (client !== null) await client.end({ timeout: 5 });
});

interface Caller {
  readonly userId: string;
  readonly session: string;
  readonly csrfToken: string;
  readonly csrfCookie: string;
}

function cookiePair(response: { cookies: { name: string; value: string }[] }, name: string): string | null {
  const found = response.cookies.find((entry) => entry.name === name);
  return found === undefined ? null : `${name}=${found.value}`;
}

async function signUp(instance: FastifyInstance): Promise<Caller> {
  const minted = await instance.inject({ method: 'GET', url: API_PATHS.session() });
  assert.equal(minted.statusCode, 200, minted.body);
  const seedToken = String((minted.json() as { csrfToken: string }).csrfToken);
  const seedCookie = cookiePair(minted, 'prl_csrf');
  assert.ok(seedCookie !== null);
  const created = await instance.inject({
    method: 'POST',
    url: API_PATHS.guest(),
    headers: {
      origin: ALLOWED_ORIGIN,
      'content-type': 'application/json',
      'x-csrf-token': seedToken,
      cookie: seedCookie,
    },
    payload: {},
  });
  assert.equal(created.statusCode, 201, created.body);
  const body = created.json() as { user: { id: string } | null; csrfToken: string };
  assert.ok(body.user !== null);
  const session = cookiePair(created, 'prl_session');
  assert.ok(session !== null);
  return {
    userId: body.user.id,
    session,
    csrfToken: String(body.csrfToken),
    csrfCookie: cookiePair(created, 'prl_csrf') ?? seedCookie,
  };
}

/** `requestId` differs on every response, so it is dropped before comparing. */
function withoutRequestId(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutRequestId);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'requestId')
      .map(([key, item]) => [key, withoutRequestId(item)]),
  );
}

async function read(instance: FastifyInstance, caller: Caller, url: string) {
  const response = await instance.inject({ method: 'GET', url, headers: { cookie: caller.session } });
  return { status: response.statusCode, body: withoutRequestId(response.json()) };
}

/**
 * Every read a surviving player has of the shared hands. The comparison refuses a hand with no legend
 * seat, but only after `wasInterrupted`, its one read of `result`, so the refusal still covers it.
 */
async function everyRead(instance: FastifyInstance, caller: Caller, handIds: readonly string[]) {
  const reads: Record<string, { status: number; body: unknown }> = {
    list: await read(instance, caller, API_PATHS.hands()),
  };
  for (const handId of handIds) {
    reads[`review:${handId}`] = await read(instance, caller, API_PATHS.hand(handId));
    reads[`comparison:${handId}`] = await read(instance, caller, API_PATHS.legendHandComparison(handId));
  }
  return reads;
}

/**
 * The detachment `hand_seats.user_id` already causes, applied to the earlier reads, so a difference
 * left over can only come from the stored result. Bob sits in seat 1, which the review labels from one.
 * The Coach's analysis names opponents too, in sentences and as an equity `label`, which is lower case.
 */
function withSeatDetached(value: unknown, userId: string, displayName: string): unknown {
  if (value === userId) return 'seat-1';
  if (value === displayName) return 'Seat 2';
  if (typeof value === 'string') {
    if (value.startsWith(displayName)) return `Seat 2${value.slice(displayName.length)}`;
    return value.replaceAll(displayName, 'seat 2');
  }
  if (Array.isArray(value)) return value.map((item) => withSeatDetached(item, userId, displayName));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === 'label' && item === displayName ? 'seat 2' : withSeatDetached(item, userId, displayName),
      ]),
    );
  }
  return value;
}

describe('a scrubbed hand still reads', dbOptions, () => {
  it('serves the other player the same list, reviews and comparisons, less the detached seat', async () => {
    assert.ok(app !== null && client !== null);
    const instance = app;
    const pool = client;
    const alice = await signUp(instance);
    const bob = await signUp(instance);
    const botId = newUserId();
    let roomId: string | null = null;
    try {
      const bobName = 'Bob the erased';
      const fixture = await seatTwo(
        pool,
        { userId: alice.userId, displayName: 'Alice' },
        { userId: bob.userId, displayName: bobName },
      );
      roomId = fixture.roomId;
      await pool`update prl.users set display_name = ${bobName} where id = ${bob.userId}`;
      const handIds = [
        await playHand(fixture, alice.userId, alice.userId),
        await playHand(fixture, alice.userId, null),
      ];

      // The registry seats no Legend without a bot runner, so this hand is built by the engine from
      // a script, as `z4-legend-hand-comparison.test.ts` builds its own. Bob wins it at showdown.
      await insertGuest(pool, botId, 'The Exploiter');
      await pool`
        insert into prl.room_members
               (id, room_id, user_id, seat, stack, is_bot, bot_profile, bot_difficulty, bot_seed)
        values (${newRoomMemberId()}, ${fixture.roomId}, ${botId}, 2, 200, true, 'adaptive-exploiter',
                'realistic', 4242)
      `;
      const legendHand = newHandId();
      const everyoneChecks = (['flop', 'turn', 'river'] as const).flatMap(() =>
        [1, 2, 0].map((seat) => ({ seat, action: { type: 'check' as const } })),
      );
      await insertHand(
        pool,
        persistHand({
          handId: legendHand,
          roomId: fixture.roomId,
          handNumber: 3,
          seats: [
            { seat: 0, userId: alice.userId, displayName: 'Alice', stack: 200 },
            { seat: 1, userId: bob.userId, displayName: bobName, stack: 200 },
            { seat: 2, userId: botId, displayName: 'The Exploiter', stack: 200, isBot: true },
          ],
          holeCards: { 0: 'KdKc', 1: 'AhAs', 2: '7c2d' },
          board: 'Qh 8h 3c 4d 9s',
          steps: [
            { seat: 0, action: { type: 'call' } },
            { seat: 1, action: { type: 'call' } },
            { seat: 2, action: { type: 'check' } },
            ...everyoneChecks,
          ],
        }),
      );
      handIds.push(legendHand);

      const before = await everyRead(instance, alice, handIds);
      for (const [name, value] of Object.entries(before)) {
        const expected = name.startsWith('comparison:') && name !== `comparison:${legendHand}` ? 409 : 200;
        assert.equal(value.status, expected, `${name} before the erasure: ${JSON.stringify(value.body)}`);
      }
      const legendResult = (await storedResults(pool, [legendHand])).get(legendHand);
      assert.ok(legendResult !== undefined && entriesNaming(legendResult, bob.userId) > 0);

      const erased = await instance.inject({
        method: 'POST',
        url: API_PATHS.accountDelete(),
        headers: {
          origin: ALLOWED_ORIGIN,
          'content-type': 'application/json',
          'x-csrf-token': bob.csrfToken,
          cookie: `${bob.session}; ${bob.csrfCookie}`,
        },
        payload: { confirm: ACCOUNT_DELETE_CONFIRMATION },
      });
      assert.equal(erased.statusCode, 200, erased.body);
      assert.equal(await handsNaming(pool, bob.userId), 0, 'a committed erasure left the id in a hand');

      const afterwards = await everyRead(instance, alice, handIds);
      assert.ok(!JSON.stringify(afterwards).includes(bobName), 'an erased name is still in a review');
      assert.deepEqual(afterwards, withSeatDetached(before, bob.userId, bobName));
    } finally {
      const room = roomId;
      await withAdminSql(async (admin) => {
        if (room !== null) await admin`delete from prl.rooms where id = ${room}`;
        await admin`delete from prl.users where id in (${alice.userId}, ${bob.userId}, ${botId})`;
      });
    }
  });
});
