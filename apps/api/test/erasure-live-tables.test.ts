/**
 * An erased learner must leave every live table. The rows go in one transaction, but a hand lives in
 * process memory, so without an eviction the next deal seats a ghost whose `hand_seats` row breaks its
 * foreign key, and a room the erasure closed keeps dealing. Real routes, registry and archive against
 * PostgreSQL, committed, because `POST /me/delete` runs on the process pool.
 */

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { ACCOUNT_DELETE_CONFIRMATION, API_PATHS, WS_CLOSE } from '@prl/contracts';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { buildApp } from '../src/app.ts';
import { type AppConfig, loadConfig } from '../src/config.ts';
import { closeDatabase, configureDatabase, createDatabaseClient, type Sql } from '../src/db.ts';
import { AppError } from '../src/errors.ts';
import type { RoomMemberRow, RoomRow } from '../src/repositories/rooms.ts';
import {
  type HandArchive,
  type LiveRoom,
  noopArchive,
  RoomRegistry,
  type RoomStore,
  recordFromRow,
  resetRoomRegistryForTests,
  roomRegistry,
} from '../src/rooms/registry.ts';
import type { ArchivedResult } from '../src/rooms/table.ts';
import { createAuthRoutes } from '../src/routes/auth.ts';
import { registerApiRoutes } from '../src/routes/index.ts';
import { closeSharedPool } from '../src/workers/pool.ts';
import { databaseSkip, TEST_DATABASE_URL } from './helpers/database.ts';
import { deleteFixtures } from './helpers/hands-app.ts';
import { accountFor, fixedSessionStore, seatingOnlyStore } from './helpers/live-room.ts';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const WAIT_MS = 10_000;

function testConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL ?? 'postgresql://unused:unused@127.0.0.1:5432/unused',
    PUBLIC_WEB_ORIGIN: ALLOWED_ORIGIN,
    SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
    RATE_LIMIT_MAX: '5000',
    RATE_LIMIT_EXPENSIVE_MAX: '5000',
    // Every test signs guests up from one address, past the default limit of ten.
    RATE_LIMIT_GUEST_MAX: '100',
    DATABASE_POOL_MAX: '4',
  });
}

let client: Sql | null = null;
let skipReason: string | false = databaseSkip('evicting an erased learner from live tables');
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
  console.info(`[erasure-live-tables.test.ts] skipping database-backed tests: ${skipReason}`);
}
const dbOptions = { skip: skipReason };

let app: FastifyInstance | null = null;
let wsUrl = '';
/** Fixtures this run committed, removed at the end as `deleteFixtures` removes the hand-route ones. */
const survivors = new Set<string>();
const roomsMade = new Set<string>();
const sockets: WebSocket[] = [];

before(async () => {
  if (skipReason !== false) return;
  configureDatabase(testConfig());
  app = await buildApp({ config: testConfig() });
  await registerApiRoutes(app);
  await app.listen({ port: 0, host: '127.0.0.1' });
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}${API_PATHS.ws()}`;
});

after(async () => {
  for (const socket of sockets) socket.terminate();
  if (app !== null) {
    await roomRegistry().shutdown();
    resetRoomRegistryForTests();
    await app.close();
  }
  if (client !== null && roomsMade.size > 0) {
    // Read before the rooms go, as the memberships cascade with them.
    const bots = await client<{ user_id: string }[]>`
      select user_id from prl.room_members where room_id = any(${[...roomsMade]}::text[]) and is_bot
    `;
    await deleteFixtures(client, [...roomsMade], [...survivors, ...bots.map((row) => row.user_id)]);
  }
  await closeSharedPool();
  await closeDatabase(1_000);
  if (client !== null) await client.end({ timeout: 5 });
});

interface Learner {
  readonly userId: string;
  readonly cookie: string;
  readonly csrfToken: string;
}

function cookiePair(response: { cookies: { name: string; value: string }[] }, name: string): string {
  const found = response.cookies.find((entry) => entry.name === name);
  assert.ok(found !== undefined, `no ${name} cookie`);
  return `${name}=${found.value}`;
}

async function signUp(instance: FastifyInstance): Promise<Learner> {
  const minted = await instance.inject({ method: 'GET', url: API_PATHS.session() });
  const seed = cookiePair(minted, 'prl_csrf');
  const created = await instance.inject({
    method: 'POST',
    url: API_PATHS.guest(),
    headers: {
      origin: ALLOWED_ORIGIN,
      'content-type': 'application/json',
      'x-csrf-token': String((minted.json() as { csrfToken: string }).csrfToken),
      cookie: seed,
    },
    payload: {},
  });
  assert.equal(created.statusCode, 201, created.body);
  const body = created.json() as { user: { id: string }; csrfToken: string };
  const csrf = created.cookies.some((entry) => entry.name === 'prl_csrf')
    ? cookiePair(created, 'prl_csrf')
    : seed;
  survivors.add(body.user.id);
  return {
    userId: body.user.id,
    cookie: `${cookiePair(created, 'prl_session')}; ${csrf}`,
    csrfToken: String(body.csrfToken),
  };
}

async function post(
  learner: Learner,
  url: string,
  payload: object,
): Promise<{ status: number; body: unknown }> {
  assert.ok(app !== null);
  const response = await app.inject({
    method: 'POST',
    url,
    headers: {
      origin: ALLOWED_ORIGIN,
      'content-type': 'application/json',
      'x-csrf-token': learner.csrfToken,
      cookie: learner.cookie,
    },
    payload,
  });
  return { status: response.statusCode, body: response.json() };
}

async function erase(learner: Learner): Promise<void> {
  const erased = await post(learner, API_PATHS.accountDelete(), { confirm: ACCOUNT_DELETE_CONFIRMATION });
  assert.equal(erased.status, 200, JSON.stringify(erased.body));
  survivors.delete(learner.userId);
}

/** The first learner owns a table with a chair each, the others join, and each but `standing` sits in order. */
async function sharedTable(seated: readonly Learner[], standing: readonly Learner[] = []): Promise<string> {
  const [owner, ...guests] = seated;
  assert.ok(owner !== undefined);
  const created = await post(owner, '/api/v1/rooms', {
    name: 'Erasure table',
    maxSeats: seated.length,
    smallBlind: 5,
    bigBlind: 10,
    startingStack: 1_000,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const roomId = String(Reflect.get(Reflect.get(created.body as object, 'room') as object, 'id'));
  roomsMade.add(roomId);
  const inviteCode = String(Reflect.get(created.body as object, 'inviteCode'));
  for (const guest of guests) {
    assert.equal((await post(guest, '/api/v1/rooms/join', { inviteCode })).status, 200);
  }
  for (const [seat, learner] of seated.entries()) {
    if (standing.includes(learner)) continue;
    const sat = await post(learner, `/api/v1/rooms/${roomId}/sit`, { seat });
    assert.equal(sat.status, 200, JSON.stringify(sat.body));
  }
  return roomId;
}

function live(roomId: string): LiveRoom {
  const room = roomRegistry().get(roomId);
  assert.ok(room !== null, `room ${roomId} is not live`);
  return room;
}

/** The user whose turn it is, read from the table as a seated player would see it. */
function toAct(room: LiveRoom, anyone: string): string | null {
  const view = room.table.viewFor(anyone);
  if (view === null || view.toAct === null) return null;
  return room.table.snapshot().seats.find((seat) => seat.seat === view.toAct)?.userId ?? null;
}

let actionCounter = 0;

/** A call, or a check when there is nothing to call. */
async function callOrCheck(room: LiveRoom, userId: string): Promise<void> {
  for (const action of [{ type: 'call' }, { type: 'check' }] as const) {
    const view = room.table.viewFor(userId);
    assert.ok(view !== null);
    actionCounter += 1;
    try {
      await room.table.submitAction(userId, {
        action,
        actionId: `act-erasure-${String(actionCounter).padStart(4, '0')}`,
        expectedSequence: view.actionSequence,
      });
      return;
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'illegal_action')) throw error;
    }
  }
  assert.fail(`${userId} could neither call nor check`);
}

async function fold(room: LiveRoom, userId: string): Promise<void> {
  const view = room.table.viewFor(userId);
  assert.ok(view !== null);
  actionCounter += 1;
  await room.table.submitAction(userId, {
    action: { type: 'fold' },
    actionId: `act-erasure-${String(actionCounter).padStart(4, '0')}`,
    expectedSequence: view.actionSequence,
  });
}

async function shove(room: LiveRoom, userId: string): Promise<void> {
  const view = room.table.viewFor(userId);
  assert.ok(view !== null);
  const mine = view.seats.find((seat) => seat.seat === room.table.seatOf(userId));
  assert.ok(mine !== undefined);
  actionCounter += 1;
  await room.table.submitAction(userId, {
    action: { type: 'raise', to: mine.stack + mine.committedThisStreet },
    actionId: `act-erasure-${String(actionCounter).padStart(4, '0')}`,
    expectedSequence: view.actionSequence,
  });
}

/** Plays the hand out with everyone but `ghost` calling. The ghost's turn arriving means nobody folded it. */
async function playOut(room: LiveRoom, observer: string, ghost: string): Promise<void> {
  for (let guard = 0; guard < 40 && room.table.handInProgress; guard += 1) {
    const actor = toAct(room, observer);
    if (actor === null) break;
    assert.notEqual(actor, ghost, 'the erased learner was left to act: nothing folded their seat');
    await callOrCheck(room, actor);
  }
  assert.equal(room.table.handInProgress, false, 'the hand never settled');
  await room.archiveSettled();
  await room.settleSeatReleases();
}

function openSocket(learner: Learner, roomId: string): Promise<{ readonly closed: Promise<number> }> {
  const socket = new WebSocket(wsUrl, { headers: { cookie: learner.cookie, origin: ALLOWED_ORIGIN } });
  sockets.push(socket);
  const closed = new Promise<number>((resolve) => socket.on('close', (code: number) => resolve(code)));
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.on('message', (data: Buffer) => {
      if (Reflect.get(JSON.parse(data.toString('utf8')) as object, 'type') === 'welcome') resolve({ closed });
    });
    socket.once('open', () =>
      socket.send(
        JSON.stringify({ type: 'hello', protocolVersion: 1, roomId, clientNonce: 'nonce-erasure01' }),
      ),
    );
  });
}

function within<T>(promise: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), WAIT_MS);
      timer.unref();
    }),
  ]);
}

/** Every column of the hand, its seats and its actions, as text, for an allowlist-free search of the id. */
async function handText(handId: string): Promise<string> {
  assert.ok(client !== null);
  const rows = await client<{ text: string }[]>`
    select concat(
             (select row_to_json(h)::text from prl.hands h where h.id = ${handId}),
             (select coalesce(json_agg(s)::text, '') from prl.hand_seats s where s.hand_id = ${handId}),
             (select coalesce(json_agg(a)::text, '') from prl.hand_actions a where a.hand_id = ${handId})
           ) as text
  `;
  return rows[0]?.text ?? '';
}

interface StoredResult {
  readonly showdowns: { playerId: unknown }[];
  readonly awards: { playerId: unknown }[];
}

async function completedResult(handId: string): Promise<StoredResult> {
  assert.ok(client !== null);
  const rows = await client<{ result: StoredResult | null; done: boolean }[]>`
    select result, completed_at is not null as done from prl.hands where id = ${handId}
  `;
  assert.equal(rows[0]?.done, true, `hand ${handId} was never settled in the archive`);
  assert.ok(rows[0]?.result !== null && rows[0]?.result !== undefined);
  return rows[0].result;
}

async function seatedUsers(handId: string): Promise<(string | null)[]> {
  assert.ok(client !== null);
  const rows = await client<{ user_id: string | null }[]>`
    select user_id from prl.hand_seats where hand_id = ${handId} order by seat
  `;
  return rows.map((row) => row.user_id);
}

function archiveFailures(): number {
  assert.ok(app !== null);
  return app.appMetrics.archiveFailures.get();
}

describe('an erased learner leaves every live table', dbOptions, () => {
  it('erased all-in: the hand settles without their id, the next deal has no ghost, the socket closes', async () => {
    assert.ok(app !== null);
    const alice = await signUp(app);
    const bob = await signUp(app);
    const carol = await signUp(app);
    const dave = await signUp(app);
    const roomId = await sharedTable([alice, bob, carol, dave]);
    const room = live(roomId);
    const socket = await openSocket(bob, roomId);
    const failuresBefore = archiveFailures();

    await room.table.startHand();
    const handId = room.table.archivedDeal()?.handId;
    assert.ok(handId !== undefined);
    // Bob all-in with somebody still to act, so the erasure lands in a hand he cannot be folded out of.
    while (toAct(room, alice.userId) !== bob.userId)
      await callOrCheck(room, String(toAct(room, alice.userId)));
    await shove(room, bob.userId);
    assert.ok(room.table.handInProgress, 'the shove must leave the hand open');

    // The deal's seat rows are written first: an erasure racing that insert fails it at the foreign key.
    await room.archiveSettled();
    await erase(bob);
    assert.equal(
      await within(socket.closed, 'the erased learner’s socket to close'),
      WS_CLOSE.unauthenticated,
    );

    // One caller and two folders, so two players keep chips whoever wins and a next deal is possible.
    const caller = toAct(room, alice.userId);
    assert.ok(caller !== null && caller !== bob.userId);
    await callOrCheck(room, caller);
    for (let folds = 0; folds < 2; folds += 1) {
      const folder = toAct(room, alice.userId);
      assert.ok(folder !== null && folder !== bob.userId && folder !== caller);
      await fold(room, folder);
    }
    await playOut(room, alice.userId, bob.userId);
    const result = await completedResult(handId);
    // Positive control: he reached the showdown, so the scrub, not a fold, kept his id out.
    assert.equal(result.showdowns.length, 2, JSON.stringify(result.showdowns));
    assert.equal(
      result.showdowns.filter((entry) => entry.playerId === null).length,
      1,
      'the erased learner’s showdown entry still carries an id',
    );
    assert.deepEqual(
      result.showdowns.filter((entry) => entry.playerId !== null).map((entry) => entry.playerId),
      [caller],
      'the caller’s showdown entry lost its id',
    );
    assert.equal((await handText(handId)).includes(bob.userId), false, 'the settled hand still names Bob');

    assert.equal(room.table.seatOf(bob.userId), null, 'the erased learner still holds a chair');
    assert.equal(room.member(bob.userId), null, 'the erased learner is still a live member');

    await room.table.startHand();
    const next = room.table.archivedDeal();
    assert.ok(next !== null && next.handId !== handId);
    const dealt = next.seats.map((seat) => seat.userId).sort();
    assert.equal(dealt.includes(bob.userId), false, 'the next deal seated the erased learner');
    assert.ok(dealt.length >= 2, JSON.stringify(dealt));
    await room.archiveSettled();
    assert.deepEqual((await seatedUsers(next.handId)).sort(), dealt, 'the next hand is missing a seat row');
    assert.equal(archiveFailures(), failuresBefore, 'an archive write failed');
  });

  it('erased before their turn: the seat is folded when it comes and the next deal has no ghost', async () => {
    assert.ok(app !== null);
    const alice = await signUp(app);
    const bob = await signUp(app);
    const carol = await signUp(app);
    const roomId = await sharedTable([alice, bob, carol]);
    const room = live(roomId);
    const failuresBefore = archiveFailures();

    await room.table.startHand();
    const handId = room.table.archivedDeal()?.handId;
    assert.ok(handId !== undefined);
    // The deal's seat rows are written first: an erasure racing that insert fails it at the foreign key.
    await room.archiveSettled();
    await erase(bob);

    await playOut(room, alice.userId, bob.userId);
    const result = await completedResult(handId);
    // He folded, so every entry belongs to somebody who still exists and must keep its id.
    const survivors = [alice.userId, carol.userId];
    assert.ok(result.awards.length > 0, JSON.stringify(result));
    for (const entry of [...result.awards, ...result.showdowns]) {
      assert.ok(
        survivors.includes(String(entry.playerId)),
        `a survivor lost their id: ${JSON.stringify(result)}`,
      );
    }
    assert.equal((await handText(handId)).includes(bob.userId), false, 'the settled hand still names Bob');
    assert.equal(room.table.seatOf(bob.userId), null, 'the erased learner still holds a chair');

    await room.table.startHand();
    const next = room.table.archivedDeal();
    assert.ok(next !== null && next.handId !== handId);
    assert.deepEqual(next.seats.map((seat) => seat.userId).sort(), [alice.userId, carol.userId].sort());
    await room.archiveSettled();
    assert.deepEqual((await seatedUsers(next.handId)).sort(), [alice.userId, carol.userId].sort());
    assert.equal(archiveFailures(), failuresBefore, 'an archive write failed');
  });

  it('erased all-in and folded to: the uncontested award does not carry their id', async () => {
    assert.ok(app !== null);
    const alice = await signUp(app);
    const bob = await signUp(app);
    const carol = await signUp(app);
    const roomId = await sharedTable([alice, bob, carol]);
    const room = live(roomId);

    await room.table.startHand();
    const handId = room.table.archivedDeal()?.handId;
    assert.ok(handId !== undefined);
    while (toAct(room, alice.userId) !== bob.userId)
      await callOrCheck(room, String(toAct(room, alice.userId)));
    await shove(room, bob.userId);
    await room.archiveSettled();
    await erase(bob);

    // Everybody else folds, so he wins without a showdown and is named only in `awards`.
    for (let guard = 0; guard < 4 && room.table.handInProgress; guard += 1) {
      const actor = toAct(room, alice.userId);
      assert.ok(actor !== null && actor !== bob.userId);
      await fold(room, actor);
    }
    await playOut(room, alice.userId, bob.userId);
    const result = await completedResult(handId);
    assert.ok(result.awards.length > 0, JSON.stringify(result));
    assert.ok(
      result.awards.every((award) => award.playerId === null),
      `an award still carries an id: ${JSON.stringify(result.awards)}`,
    );
    assert.equal((await handText(handId)).includes(bob.userId), false, 'the settled hand still names Bob');
  });

  it('erased between hands: the next deal has no ghost and every dealt seat is archived', async () => {
    assert.ok(app !== null);
    const alice = await signUp(app);
    const bob = await signUp(app);
    const carol = await signUp(app);
    const roomId = await sharedTable([alice, bob, carol]);
    const room = live(roomId);
    const failuresBefore = archiveFailures();

    await erase(bob);
    await room.table.startHand();
    const next = room.table.archivedDeal();
    assert.ok(next !== null);
    const dealt = next.seats.map((seat) => seat.userId).sort();
    assert.deepEqual(dealt, [alice.userId, carol.userId].sort(), 'the deal seated the erased learner');
    await room.archiveSettled();
    assert.deepEqual((await seatedUsers(next.handId)).sort(), dealt, 'the hand is missing a seat row');
    assert.equal(archiveFailures(), failuresBefore, 'an archive write failed');
  });

  it('the owner of a shared table erased all-in: the hand settles without their id and the room closes', async () => {
    assert.ok(app !== null);
    const alice = await signUp(app);
    const bob = await signUp(app);
    const carol = await signUp(app);
    const dave = await signUp(app);
    const roomId = await sharedTable([alice, bob, carol, dave]);
    const room = live(roomId);

    await room.table.startHand();
    const handId = room.table.archivedDeal()?.handId;
    assert.ok(handId !== undefined);
    while (toAct(room, bob.userId) !== alice.userId) await callOrCheck(room, String(toAct(room, bob.userId)));
    await shove(room, alice.userId);
    assert.ok(room.table.handInProgress, 'the shove must leave the hand open');
    await room.archiveSettled();
    await erase(alice);

    const caller = toAct(room, bob.userId);
    assert.ok(caller !== null && caller !== alice.userId);
    await callOrCheck(room, caller);
    for (let folds = 0; folds < 2; folds += 1) {
      const folder = toAct(room, bob.userId);
      assert.ok(folder !== null && folder !== alice.userId && folder !== caller);
      await fold(room, folder);
    }
    await playOut(room, bob.userId, alice.userId);
    const result = await completedResult(handId);
    // Positive control: she reached the showdown, so the scrub, not a fold, kept her id out.
    assert.equal(result.showdowns.length, 2, JSON.stringify(result.showdowns));
    assert.deepEqual(
      result.showdowns.filter((entry) => entry.playerId !== null).map((entry) => entry.playerId),
      [caller],
    );
    assert.equal(
      (await handText(handId)).includes(alice.userId),
      false,
      'the settled hand still names Alice',
    );
    assert.equal(roomRegistry().get(roomId), null, 'the room the erasure closed is still live');
  });

  it('a member who joined but never sat is no longer a live member', async () => {
    assert.ok(app !== null);
    const alice = await signUp(app);
    const bob = await signUp(app);
    const carol = await signUp(app);
    const roomId = await sharedTable([alice, bob, carol], [bob]);
    const room = live(roomId);
    // Positive control: he is a member without a chair, the case the eviction must still reach.
    assert.ok(room.member(bob.userId) !== null);
    assert.equal(room.table.seatOf(bob.userId), null);

    await erase(bob);
    assert.equal(room.member(bob.userId), null, 'the erased learner is still a live member');
    assert.equal(
      room.memberList().some((member) => member.userId === bob.userId),
      false,
      'the room summary still lists the erased learner',
    );
  });

  it('a practice table the erased learner owned closes, its hand folding them at their turn', async () => {
    assert.ok(app !== null);
    assert.ok(client !== null);
    const dana = await signUp(app);
    const created = await post(dana, API_PATHS.legendMatches(), {
      profileIds: ['calling-station'],
      difficulty: 'educational',
      startingStack: 1_000,
      smallBlind: 5,
      bigBlind: 10,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const roomId = String(Reflect.get(created.body as object, 'roomId'));
    roomsMade.add(roomId);
    const registry = roomRegistry();
    const room = live(roomId);
    if (room.table.seatOf(dana.userId) === null) {
      assert.equal((await post(dana, `/api/v1/rooms/${roomId}/sit`, { seat: 0 })).status, 200);
    }
    await room.table.startHand();
    const handId = room.table.archivedDeal()?.handId;
    assert.ok(handId !== undefined);

    // The deal's seat rows are written first: an erasure racing that insert fails it at the foreign key.
    await room.archiveSettled();
    await erase(dana);

    const deadline = Date.now() + WAIT_MS;
    while (registry.get(roomId) !== null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(registry.get(roomId), null, 'the room the erasure closed is still live');
    await room.archiveSettled();
    const status = await client<{ status: string }[]>`select status from prl.rooms where id = ${roomId}`;
    assert.equal(status[0]?.status, 'closed');
    await completedResult(handId);
    assert.equal((await handText(handId)).includes(dana.userId), false, 'the settled hand still names Dana');
  });

  it('a practice table owner erased all-in: the room closes and the hand settles without their id', async () => {
    assert.ok(app !== null);
    assert.ok(client !== null);
    const dana = await signUp(app);
    const created = await post(dana, API_PATHS.legendMatches(), {
      profileIds: ['calling-station'],
      difficulty: 'educational',
      startingStack: 1_000,
      smallBlind: 5,
      bigBlind: 10,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const roomId = String(Reflect.get(created.body as object, 'roomId'));
    roomsMade.add(roomId);
    const registry = roomRegistry();
    const room = live(roomId);
    if (room.table.seatOf(dana.userId) === null) {
      assert.equal((await post(dana, `/api/v1/rooms/${roomId}/sit`, { seat: 0 })).status, 200);
    }
    // The bot is played by hand, so it calls her all-in only after the erasure.
    room.bots.stop();
    const bot = room.table.snapshot().seats.find((seat) => seat.userId !== dana.userId)?.userId;
    assert.ok(bot !== undefined);
    await room.table.startHand();
    const handId = room.table.archivedDeal()?.handId;
    assert.ok(handId !== undefined);
    while (toAct(room, dana.userId) !== dana.userId) await callOrCheck(room, bot);
    await shove(room, dana.userId);
    assert.ok(room.table.handInProgress, 'the shove must leave the hand open');

    // The deal's seat rows are written first: an erasure racing that insert fails it at the foreign key.
    await room.archiveSettled();
    await erase(dana);
    await callOrCheck(room, bot);

    const deadline = Date.now() + WAIT_MS;
    while (registry.get(roomId) !== null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(registry.get(roomId), null, 'the room the erasure closed is still live');
    await room.archiveSettled();
    const status = await client<{ status: string }[]>`select status from prl.rooms where id = ${roomId}`;
    assert.equal(status[0]?.status, 'closed');
    const result = await completedResult(handId);
    // Positive control: she reached the showdown, so the scrub, not a fold, kept her id out.
    assert.deepEqual(result.showdowns.map((entry) => entry.playerId).sort(), [bot, null].sort());
    assert.equal((await handText(handId)).includes(dana.userId), false, 'the settled hand still names Dana');
  });
});

/** A room row for the in-memory registry tests. */
function roomRow(id: string, ownerUserId = 'usr_owner', maxSeats = 4): RoomRow {
  return {
    id,
    name: id,
    owner_user_id: ownerUserId,
    max_seats: maxSeats,
    small_blind: 5,
    big_blind: 10,
    ante: 0,
    starting_stack: 1_000,
    action_timeout_seconds: 30,
    visibility: 'invite_only',
    status: 'open',
    closed_at: null,
    created_at: new Date('2026-08-17T12:00:00.000Z'),
  };
}

function gate(): { readonly opened: Promise<void>; readonly release: () => void } {
  let release: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release };
}

/** A registry whose `room_other` re-open is held at its first read, an unrelated build in flight. */
function registryWithSlowBuild(archive: HandArchive = noopArchive): {
  readonly registry: RoomRegistry;
  readonly release: () => void;
} {
  const slow = gate();
  const store: RoomStore = {
    ...seatingOnlyStore(),
    byId: async (roomId: string) => {
      await slow.opened;
      return roomId === 'room_other' ? roomRow('room_other') : null;
    },
  };
  return {
    registry: new RoomRegistry({ store, archive, onProblem: () => undefined }),
    release: slow.release,
  };
}

async function liveRoomOf(
  registry: RoomRegistry,
  roomId: string,
  userIds: readonly string[],
): Promise<LiveRoom> {
  const room = await registry.open({
    record: recordFromRow(roomRow(roomId)),
  });
  for (const userId of userIds)
    room.addMember({ userId, displayName: userId, isBot: false, botProfile: null });
  for (const [seat, userId] of userIds.entries()) {
    await room.table.sit({ userId, displayName: userId, seat, stack: 1_000 });
  }
  return room;
}

/** Heads-up, the ghost all-in and the other learner still to call. */
async function ghostAllIn(room: LiveRoom): Promise<void> {
  await room.table.startHand();
  while (toAct(room, 'usr_stays') !== 'usr_ghost') await callOrCheck(room, 'usr_stays');
  await shove(room, 'usr_ghost');
  assert.equal(room.table.handInProgress, true);
}

function recordingArchive(completed: ArchivedResult[], overrides: Partial<HandArchive> = {}): HandArchive {
  return {
    ...noopArchive,
    handCompleted: (result) => {
      completed.push(result);
      return Promise.resolve();
    },
    ...overrides,
  };
}

describe('an erasure racing other work in the process', () => {
  it('a hand that settles while the eviction waits on an unrelated build does not store the id', async () => {
    const completed: ArchivedResult[] = [];
    const { registry, release } = registryWithSlowBuild(recordingArchive(completed));
    const room = await liveRoomOf(registry, 'room_settles', ['usr_ghost', 'usr_stays']);
    await ghostAllIn(room);

    const unrelated = registry.ensureOpen('room_other');
    const evicting = registry.evictErasedUser('usr_ghost');
    await callOrCheck(room, 'usr_stays');
    assert.equal(room.table.handInProgress, false);
    await room.archiveSettled();
    release();
    await evicting;
    await unrelated;

    assert.equal(completed.length, 1);
    const ids = completed[0]?.result.showdowns.map((entry) => entry.playerId);
    assert.deepEqual(ids?.sort(), [null, 'usr_stays'].sort(), 'the stored result names the erased learner');
    registry.closeAll();
  });

  it('a hand they left all-in, its settlement still queued at the eviction, does not store the id', async () => {
    const completed: ArchivedResult[] = [];
    const slowWrite = gate();
    const archive = recordingArchive(completed, {
      actionsApplied: async () => {
        await slowWrite.opened;
      },
    });
    const registry = new RoomRegistry({ store: seatingOnlyStore(), archive, onProblem: () => undefined });
    const room = await liveRoomOf(registry, 'room_left', ['usr_ghost', 'usr_stays']);
    await ghostAllIn(room);
    // They leave the room all-in, as `leaveRoom` does, so the eviction finds them nowhere.
    room.beginRoomExit('usr_ghost');
    await room.table.stand('usr_ghost');
    await callOrCheck(room, 'usr_stays');
    assert.equal(room.table.handInProgress, false);
    assert.equal(room.member('usr_ghost'), null);

    await registry.evictErasedUser('usr_ghost');
    slowWrite.release();
    await room.archiveSettled();

    assert.equal(completed.length, 1);
    const ids = completed[0]?.result.showdowns.map((entry) => entry.playerId);
    assert.deepEqual(ids?.sort(), [null, 'usr_stays'].sort(), 'the stored result names the erased learner');
    registry.closeAll();
  });

  it('a deal while the eviction waits on an unrelated build does not seat the erased learner', async () => {
    const { registry, release } = registryWithSlowBuild();
    const room = await liveRoomOf(registry, 'room_deals', ['usr_ghost', 'usr_stays', 'usr_third']);

    const unrelated = registry.ensureOpen('room_other');
    const evicting = registry.evictErasedUser('usr_ghost');
    await room.table.startHand();
    const dealt = room.table.archivedDeal()?.seats.map((seat) => seat.userId);
    release();
    await evicting;
    await unrelated;

    assert.deepEqual(dealt?.sort(), ['usr_stays', 'usr_third'], 'the deal seated the erased learner');
    registry.closeAll();
  });

  it('looks again at every room after the wait, for a join that lands in a room it already passed', async () => {
    const { registry, release } = registryWithSlowBuild();
    const room = await liveRoomOf(registry, 'room_joined', ['usr_stays']);

    const unrelated = registry.ensureOpen('room_other');
    const evicting = registry.evictErasedUser('usr_ghost');
    // A join whose durable row was written before the erasure reaches the live room only now.
    room.addMember({ userId: 'usr_ghost', displayName: 'g', isBot: false, botProfile: null });
    release();
    await evicting;
    await unrelated;

    assert.equal(room.member('usr_ghost'), null, 'the erased learner is still a live member');
    registry.closeAll();
  });

  it('waits for a room the erased learner was creating, and closes it', async () => {
    const building = gate();
    const entered = gate();
    const archive: HandArchive = {
      ...noopArchive,
      abandonInterruptedHands: async () => {
        entered.release();
        await building.opened;
        return [];
      },
    };
    const store: RoomStore = {
      ...seatingOnlyStore(),
      create: () => Promise.resolve({ room: roomRow('room_built', 'usr_ghost'), inviteCode: 'unused' }),
      // The user row is gone by the time the creation writes its membership.
      addMember: () => Promise.reject(new AppError('internal_error', { logDetail: 'no such user' })),
    };
    const registry = new RoomRegistry({ store, archive, onProblem: () => undefined });
    const creating = registry
      .createRoom(
        { userId: 'usr_ghost', displayName: 'g' },
        { name: 'Built', maxSeats: 2, smallBlind: 5, bigBlind: 10, startingStack: 1_000 },
      )
      .catch(() => undefined);
    await entered.opened;

    const evicting = registry.evictErasedUser('usr_ghost');
    building.release();
    await evicting;
    await creating;
    assert.equal(registry.get('room_built'), null, 'the room the erasure closed is still live');
    registry.closeAll();
  });
});

describe('an erasure racing a re-open of a table', () => {
  const ROOM = 'room_erasure_reopen';
  const row: RoomRow = {
    id: ROOM,
    name: 'Re-opened table',
    owner_user_id: 'usr_owner',
    max_seats: 4,
    small_blind: 5,
    big_blind: 10,
    ante: 0,
    starting_stack: 1_000,
    action_timeout_seconds: 30,
    visibility: 'invite_only',
    status: 'open',
    closed_at: null,
    created_at: new Date('2026-08-17T12:00:00.000Z'),
  };
  const member = (userId: string, seat: number): RoomMemberRow => ({
    id: `mem_${userId}`,
    room_id: ROOM,
    user_id: userId,
    display_name: userId,
    seat,
    stack: 1_000,
    is_bot: false,
    bot_profile: null,
    bot_difficulty: null,
    bot_seed: null,
    joined_at: new Date('2026-08-17T12:00:00.000Z'),
    left_at: null,
  });

  it('waits for the re-open, so a roster read before the erasure cannot seat the ghost after it', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store: RoomStore = {
      ...seatingOnlyStore(),
      byId: async (roomId: string) => {
        await gate;
        return roomId === ROOM ? row : null;
      },
      membersOfRooms: () => Promise.resolve([member('usr_ghost', 0), member('usr_stays', 1)]),
    };
    const registry = new RoomRegistry({ store, onProblem: () => undefined });
    const reopening = registry.ensureOpen(ROOM);
    const evicted = registry.evictErasedUser('usr_ghost');
    release();
    await evicted;
    const room = await reopening;
    assert.ok(room !== null);
    assert.equal(
      room.table.seatOf('usr_ghost'),
      null,
      'the re-open seated the erased learner after the eviction',
    );
    assert.equal(room.member('usr_ghost'), null);
    // Positive control: the re-open did restore the roster, so the ghost was removed, not never seated.
    assert.equal(room.table.seatOf('usr_stays'), 1);
    registry.closeAll();
  });
});

const ERASED_SUMMARY = {
  deleted: { sessions: 1, lessonsCompleted: 0, quizAttempts: 0, scenarioAttempts: 0, roomMemberships: 0 },
  anonymised: { handSeats: 0, auditEvents: 0, roomsCreated: 0 },
};

/** `POST /me/delete` on stub stores, answering with `deleteAccount`, and the ids the registry was asked to evict. */
async function deleteThroughRoute(
  deleteAccount: () => Promise<typeof ERASED_SUMMARY | null>,
): Promise<{ readonly status: number; readonly body: unknown; readonly evicted: readonly string[] }> {
  const token = 'tok_erasure_evict';
  const user = accountFor('usr_evict_fails', 'Erin');
  const sessions = {
    ...fixedSessionStore(new Map([[token, { sessionId: 'ses_evict_fails', user }]])),
    revoke: () => Promise.resolve(true),
  };
  const refuse = (name: string): never => {
    throw new AppError('internal_error', { logDetail: `this harness has no ${name}` });
  };
  const evicted: string[] = [];
  const instance = await buildApp({
    config: testConfig(),
    database: { ping: async () => ({ ok: true }), close: async () => undefined },
  });
  instance.get('/api/v1/test-csrf-evict', async (_request, reply) => ({ token: reply.generateCsrf() }));
  await instance.register(
    createAuthRoutes({
      store: {
        sessions,
        users: {
          createGuest: () => refuse('createGuest'),
          findOrCreateOidc: () => refuse('findOrCreateOidc'),
          readUnits: () => refuse('readUnits'),
          resetUnits: () => refuse('resetUnits'),
          deleteAccount,
        },
        oidcAttempts: { create: () => refuse('oidc create'), consume: () => refuse('oidc consume') },
      },
      tables: {
        restackForUnitsReset: () => refuse('restackForUnitsReset'),
        evictErasedUser: (userId: string) => {
          evicted.push(userId);
          return Promise.reject(new Error('the registry failed'));
        },
      },
    }),
    { prefix: '/api/v1' },
  );
  try {
    const seed = await instance.inject({ method: 'GET', url: '/api/v1/test-csrf-evict' });
    const csrf = seed.cookies.find((entry) => entry.name === 'prl_csrf');
    assert.ok(csrf !== undefined);
    const response = await instance.inject({
      method: 'POST',
      url: API_PATHS.accountDelete(),
      headers: {
        origin: ALLOWED_ORIGIN,
        'x-csrf-token': String(Reflect.get(seed.json() as object, 'token')),
      },
      cookies: { prl_session: instance.signCookie(token), prl_csrf: csrf.value },
      payload: { confirm: ACCOUNT_DELETE_CONFIRMATION },
    });
    return { status: response.statusCode, body: response.json(), evicted };
  } finally {
    await instance.close();
  }
}

describe('POST /me/delete and the eviction', () => {
  it('still answers the erasure when the eviction fails, as the erasure has already committed', async () => {
    const answered = await deleteThroughRoute(() => Promise.resolve(ERASED_SUMMARY));
    assert.deepEqual(answered.evicted, ['usr_evict_fails'], 'the route never asked the registry');
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    assert.deepEqual(answered.body, ERASED_SUMMARY);
  });

  it('evicts nobody when the erasure found no account', async () => {
    const answered = await deleteThroughRoute(() => Promise.resolve(null));
    assert.equal(answered.status, 401, JSON.stringify(answered.body));
    assert.deepEqual(answered.evicted, [], 'a learner was evicted although nothing was erased');
  });

  it('evicts nobody when the erasure fails', async () => {
    const answered = await deleteThroughRoute(() =>
      Promise.reject(new AppError('account_deletion_blocked', { logDetail: 'a test refusal' })),
    );
    assert.notEqual(answered.status, 200, JSON.stringify(answered.body));
    assert.deepEqual(answered.evicted, [], 'a learner was evicted although the erasure rolled back');
  });
});
