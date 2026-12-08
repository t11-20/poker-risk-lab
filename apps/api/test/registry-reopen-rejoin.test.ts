/**
 * The live roster must match the durable rows. Two concurrent re-opens after a restart re-seat each
 * recorded chair once, and a learner who leaves mid-hand and rejoins by invite code before the hand
 * settles is still a member afterwards, holding the new membership's own stack.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSecureRandom } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { DatabaseHandle } from '../src/db.ts';
import { AppError } from '../src/errors.ts';
import { AppMetrics } from '../src/observability/metrics.ts';
import { recordProblem } from '../src/observability/telemetry.ts';
import type { RoomMemberRow, RoomRow } from '../src/repositories/rooms.ts';
import type { RoomOwnership } from '../src/rooms/ownership.ts';
import { type HandArchive, noopArchive, RoomRegistry, type RoomStore } from '../src/rooms/registry.ts';
import { createManualClock, type ManualClock } from '../src/rooms/timers.ts';
import { compileFrameValidator } from '../src/ws/hub.ts';
import { WsRouter } from '../src/ws/router.ts';

const ROOM_ID = 'room_reopen1';
const INVITE = 'INVITE-REOPEN';
const OWNER = 'usr_a';
const PLAYERS = [OWNER, 'usr_b', 'usr_c', 'usr_d'] as const;
const STARTING_STACK = 1_000;

const stubDatabase: DatabaseHandle = {
  ping: () => Promise.resolve({ ok: true }),
  close: () => Promise.resolve(),
};

const ROOM_ROW: RoomRow = {
  id: ROOM_ID,
  name: 'Re-opened table',
  owner_user_id: OWNER,
  max_seats: 4,
  small_blind: 5,
  big_blind: 10,
  ante: 0,
  starting_stack: STARTING_STACK,
  action_timeout_seconds: 30,
  visibility: 'invite_only',
  status: 'open',
  closed_at: null,
  created_at: new Date('2026-08-17T12:00:00.000Z'),
};

/**
 * Rows keyed by membership id, with `left_at`, as `room_members` is: a rejoin inserts a new row and
 * every by-user write touches only the live one, so the old and the new membership stay apart.
 */
function fakeStore(): {
  readonly store: RoomStore;
  readonly rows: RoomMemberRow[];
  readonly live: (userId: string) => RoomMemberRow | null;
  readonly unseated: string[];
  /** Set to hold `removeMember` until it settles, as a slow `left_at` write would. */
  readonly hold: { removal: Promise<void> | null };
} {
  const rows: RoomMemberRow[] = [];
  const unseated: string[] = [];
  const hold: { removal: Promise<void> | null } = { removal: null };
  const refuse = (name: string): never => {
    throw new AppError('internal_error', { logDetail: `the fake store has no ${name}` });
  };
  const live = (userId: string): RoomMemberRow | null =>
    rows.find((row) => row.user_id === userId && row.left_at === null) ?? null;
  const update = (userId: string, change: Partial<RoomMemberRow>): void => {
    const index = rows.findIndex((row) => row.user_id === userId && row.left_at === null);
    const row = rows[index];
    if (row !== undefined) rows[index] = { ...row, ...change };
  };
  const add = (userId: string): RoomMemberRow => {
    const row: RoomMemberRow = {
      id: `mem_${rows.length + 1}`,
      room_id: ROOM_ID,
      user_id: userId,
      display_name: userId,
      seat: null,
      stack: STARTING_STACK,
      is_bot: false,
      bot_profile: null,
      bot_difficulty: null,
      bot_seed: null,
      joined_at: new Date('2026-08-17T12:00:00.000Z'),
      left_at: null,
    };
    rows.push(row);
    return row;
  };
  for (const userId of PLAYERS) add(userId);
  const store: RoomStore = {
    create: () => refuse('create'),
    byId: (roomId) => Promise.resolve(roomId === ROOM_ID ? ROOM_ROW : null),
    byInviteCode: (code) => Promise.resolve(code === INVITE ? ROOM_ROW : null),
    listForUser: () => Promise.resolve([ROOM_ROW]),
    membersOfRooms: () => Promise.resolve(rows.filter((row) => row.left_at === null)),
    memberOf: (_roomId, userId) => Promise.resolve(live(userId)),
    addMember: ({ userId }) => Promise.resolve(add(userId)),
    seatMember: (_roomId, userId, seat) => {
      // `room_members_live_seat_key`.
      if (rows.some((row) => row.left_at === null && row.seat === seat && row.user_id !== userId)) {
        return Promise.reject(new AppError('seat_taken', { logDetail: `seat ${seat} is held` }));
      }
      update(userId, { seat });
      return Promise.resolve(live(userId)?.id ?? refuse('a live row to seat'));
    },
    recordFirstSit: () => Promise.resolve(true),
    unseatMember: (_roomId, userId) => {
      unseated.push(userId);
      update(userId, { seat: null });
      return Promise.resolve();
    },
    removeMember: async (_roomId, userId) => {
      await hold.removal;
      update(userId, { left_at: new Date('2026-08-17T12:30:00.000Z') });
    },
    close: () => refuse('close'),
    closePracticeTable: () => refuse('closePracticeTable'),
    createBotUser: () => refuse('createBotUser'),
    readUnits: () => Promise.resolve(10_000),
  };
  return { store, rows, live, unseated, hold };
}

/** `postgresArchive.stacksSettled`: `updateMemberStack` writes the row `where ... left_at is null`. */
function settlingArchive(fake: ReturnType<typeof fakeStore>): HandArchive {
  return {
    ...noopArchive,
    stacksSettled: (stacks) => {
      for (const entry of stacks.stacks) {
        const index = fake.rows.findIndex((row) => row.user_id === entry.userId && row.left_at === null);
        const row = fake.rows[index];
        if (row !== undefined) fake.rows[index] = { ...row, stack: entry.stack };
      }
      return Promise.resolve();
    },
  };
}

interface Harness {
  readonly fake: ReturnType<typeof fakeStore>;
  readonly registry: RoomRegistry;
  readonly metrics: AppMetrics;
  readonly clock: ManualClock;
  readonly problems: { readonly event: string; readonly seat?: unknown }[];
}

function harness(
  options: {
    readonly entitled?: (userId: string) => boolean | Promise<boolean>;
    readonly ownership?: RoomOwnership;
    /** Throws after the room is published: `restoreSeats` catches a seat's failure, not its own hook's. */
    readonly throwOnProblem?: string;
  } = {},
): Harness {
  const fake = fakeStore();
  const metrics = new AppMetrics();
  const clock = createManualClock();
  const problems: { event: string; seat?: unknown }[] = [];
  const entitled = options.entitled;
  const registry = new RoomRegistry({
    clock,
    random: createSecureRandom(),
    store: fake.store,
    archive: settlingArchive(fake),
    metrics,
    ...(options.ownership === undefined ? {} : { ownership: options.ownership }),
    ...(entitled === undefined
      ? {}
      : { entitlement: { entitledToSit: async (userId: string) => await entitled(userId) } }),
    // As `routes/index.ts` wires it, so the actor-failure counter moves exactly as in production.
    onProblem: (_message, detail) => {
      problems.push({ event: detail.event, seat: (detail as { seat?: unknown }).seat });
      recordProblem(detail.event, metrics);
      if (detail.event === options.throwOnProblem) throw new Error(`onProblem threw on ${detail.event}`);
    },
  });
  return { fake, registry, metrics, clock, problems };
}

/** A restart: the registry is empty and the durable rows hold three seated learners. */
function seatDurably(fake: ReturnType<typeof fakeStore>, seats: Readonly<Record<string, number>>): void {
  for (const [userId, seat] of Object.entries(seats)) {
    const index = fake.rows.findIndex((row) => row.user_id === userId && row.left_at === null);
    const row = fake.rows[index];
    assert.ok(row !== undefined, `no live row for ${userId}`);
    fake.rows[index] = { ...row, seat };
  }
}

function actorFailureSeries(metrics: AppMetrics): string[] {
  return metrics
    .render()
    .split('\n')
    .filter((line) => line.startsWith('prl_table_actor_failures_total{'));
}

function seating(registry: RoomRegistry): string {
  const room = registry.get(ROOM_ID);
  assert.ok(room !== null, 'the room is not live');
  return room.table
    .snapshot()
    .seats.map((seat) => `${seat.seat}:${seat.userId}`)
    .join(' ');
}

async function turns(count = 12): Promise<void> {
  for (let turn = 0; turn < count; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function appWithValidator(): Promise<FastifyInstance> {
  const app = await buildApp({
    config: loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:5432/unused',
      PUBLIC_WEB_ORIGIN: 'http://localhost:3000',
      SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
    }),
    database: stubDatabase,
  });
  // A schema-carrying route, so Fastify builds the Ajv instance `compileFrameValidator` borrows.
  app.get(
    '/api/v1/test-frame-schema-reopen',
    { schema: { querystring: { type: 'object', additionalProperties: false, properties: {} } } },
    async () => ({ ok: true }),
  );
  await app.ready();
  return app;
}

interface Socket {
  readonly frames: { type: string; [key: string]: unknown }[];
  readonly closes: { code: number; reason: string }[];
  readonly hello: () => void;
}

function socket(router: WsRouter, userId: string): Socket {
  const frames: { type: string; [key: string]: unknown }[] = [];
  const closes: { code: number; reason: string }[] = [];
  const connection = router.open(
    { send: (text) => frames.push(JSON.parse(text)), close: (code, reason) => closes.push({ code, reason }) },
    { userId, displayName: userId, sessionId: `ses_${userId}` },
  );
  return {
    frames,
    closes,
    hello: () =>
      router.handleFrame(
        connection,
        JSON.stringify({
          type: 'hello',
          protocolVersion: 1,
          roomId: ROOM_ID,
          clientNonce: `nonce-${userId}`,
        }),
      ),
  };
}

const ALL_SEATED = { usr_a: 0, usr_b: 1, usr_c: 2 } as const;

describe('a room re-opened by two callers at once re-seats each recorded chair once', () => {
  it('two concurrent openForMember calls report no seat-retake and move no actor-failure series', async () => {
    const test = harness();
    seatDurably(test.fake, ALL_SEATED);
    const [first, second] = await Promise.all([
      test.registry.openForMember(ROOM_ID, 'usr_a'),
      test.registry.openForMember(ROOM_ID, 'usr_b'),
    ]);
    assert.equal(first, second, 'both callers were given the one live room');
    assert.deepEqual(test.problems, []);
    assert.deepEqual(actorFailureSeries(test.metrics), []);
    assert.equal(seating(test.registry), '0:usr_a 1:usr_b 2:usr_c');
  });

  it('two hellos through the router in one turn report no seat-retake', async () => {
    const test = harness();
    seatDurably(test.fake, ALL_SEATED);
    const app = await appWithValidator();
    try {
      const router = new WsRouter({
        registry: test.registry,
        clock: test.clock,
        validate: compileFrameValidator(app),
        config: app.appConfig,
        metrics: test.metrics,
      });
      const a = socket(router, 'usr_a');
      const b = socket(router, 'usr_b');
      a.hello();
      b.hello();
      await turns();
      for (const [name, sock] of [
        ['usr_a', a],
        ['usr_b', b],
      ] as const) {
        assert.ok(
          sock.frames.some((frame) => frame.type === 'welcome'),
          `${name} was not welcomed: ${JSON.stringify(sock.frames.map((frame) => frame.type))}`,
        );
        assert.deepEqual(sock.closes, [], `${name}'s socket was closed`);
      }
      assert.deepEqual(test.problems, []);
      assert.deepEqual(actorFailureSeries(test.metrics), []);
      assert.equal(seating(test.registry), '0:usr_a 1:usr_b 2:usr_c');
    } finally {
      await app.close();
    }
  });

  it('a seat that genuinely cannot be re-taken is still reported, once, however many callers open', async () => {
    const test = harness();
    // Two durable rows naming one chair: the second sit is a real retake failure.
    seatDurably(test.fake, { usr_a: 0, usr_b: 1, usr_c: 1 });
    await Promise.all([
      test.registry.openForMember(ROOM_ID, 'usr_a'),
      test.registry.openForMember(ROOM_ID, 'usr_b'),
      test.registry.openForMember(ROOM_ID, 'usr_c'),
    ]);
    assert.deepEqual(test.problems, [{ event: 'seat-retake', seat: 1 }]);
    assert.deepEqual(actorFailureSeries(test.metrics), [
      'prl_table_actor_failures_total{reason="seat-retake"} 1',
    ]);
  });

  it('a re-open that fails leaves the room openable by the next caller', async () => {
    const test = harness();
    seatDurably(test.fake, ALL_SEATED);
    const byId = test.fake.store.byId;
    let failures = 1;
    (test.fake.store as { byId: RoomStore['byId'] }).byId = (roomId) => {
      failures -= 1;
      return failures >= 0 ? Promise.reject(new Error('transient')) : byId(roomId);
    };
    await assert.rejects(test.registry.ensureOpen(ROOM_ID), /transient/u);
    assert.ok((await test.registry.ensureOpen(ROOM_ID)) !== null, 'the room stayed unopenable');
    assert.equal(seating(test.registry), '0:usr_a 1:usr_b 2:usr_c');
  });

  it('a re-open that throws after the room is live closes it and releases its lease', async () => {
    const released: string[] = [];
    const ownership: RoomOwnership = {
      ownerId: 'api_test_1_aaaaaaaa',
      acquire: (roomId) => Promise.resolve({ roomId, fence: 1, acquiredAt: new Date() }),
      heartbeat: (roomIds) => Promise.resolve(roomIds),
      release: (roomId) => {
        released.push(roomId);
        return Promise.resolve(true);
      },
      holderOf: () => Promise.resolve(null),
    };
    const test = harness({ ownership, throwOnProblem: 'seat-retake' });
    seatDurably(test.fake, { usr_a: 0, usr_b: 1, usr_c: 1 });
    await assert.rejects(test.registry.ensureOpen(ROOM_ID), /onProblem threw on seat-retake/u);
    await turns();
    // A live room whose lease is gone is the next process's to open too, and two tables deal one room.
    assert.equal(test.registry.get(ROOM_ID), null, 'room left live after failed build');
    assert.equal(test.registry.size, 0);
    assert.deepEqual(released, [ROOM_ID]);
  });

  it('a caller arriving while the seats are being re-taken waits for them', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const test = harness({
      entitled: async () => {
        await gate;
        return true;
      },
    });
    seatDurably(test.fake, ALL_SEATED);
    const first = test.registry.openForMember(ROOM_ID, 'usr_a');
    await turns();
    assert.ok(test.registry.get(ROOM_ID) !== null, 'the room was not live before its seats were back');
    let seatsOnArrival: string | null = null;
    const second = test.registry.openForMember(ROOM_ID, 'usr_b').then(() => {
      seatsOnArrival = seating(test.registry);
    });
    await turns();
    release();
    await Promise.all([first, second]);
    assert.equal(seatsOnArrival, '0:usr_a 1:usr_b 2:usr_c');
    assert.deepEqual(test.problems, []);
  });

  it('a learner no longer entitled is refused and unseated once, not once per caller', async () => {
    const test = harness({ entitled: (userId) => userId !== 'usr_b' });
    seatDurably(test.fake, ALL_SEATED);
    await Promise.all([
      test.registry.openForMember(ROOM_ID, 'usr_a'),
      test.registry.openForMember(ROOM_ID, 'usr_c'),
    ]);
    assert.deepEqual(test.fake.unseated, ['usr_b']);
    assert.deepEqual(test.problems, [{ event: 'seat-entitlement', seat: 1 }]);
    assert.match(
      test.metrics.render(),
      /prl_seat_entitlement_refusals_total\{reason="seat_not_restored"\} 1\n/,
    );
    assert.equal(seating(test.registry), '0:usr_a 2:usr_c');
  });
});

interface Departure {
  readonly test: Harness;
  readonly socketOfB: Socket;
  readonly settledC: number;
  readonly tableSettled: { readonly userId: string; readonly stack: number }[];
}

/**
 * Four seated, a hand dealt with the button on seat 1, the small blind `usr_b` leaves the room and the
 * big blind `usr_c` only stands, both mid-hand, and the hand is played out by the turn clock. Both have
 * chips in the pot, so a settled stack written to a row, or not, shows.
 */
async function leaveMidHand(rejoin: 'after-leave' | 'during-leave' | null): Promise<Departure> {
  const test = harness();
  const app = await appWithValidator();
  try {
    const router = new WsRouter({
      registry: test.registry,
      clock: test.clock,
      validate: compileFrameValidator(app),
      config: app.appConfig,
      metrics: test.metrics,
    });
    const room = await test.registry.openForMember(ROOM_ID, OWNER);
    // From the table, not the archive, which is what the fix filters.
    const tableSettled: { readonly userId: string; readonly stack: number }[] = [];
    room.table.subscribe((notice) => tableSettled.push(...(notice.settledStacks ?? [])));
    for (const [userId, seat] of Object.entries({ usr_a: 0, usr_d: 1, usr_b: 2, usr_c: 3 })) {
      await test.registry.sitAtTable(ROOM_ID, { userId, displayName: userId }, seat);
    }
    const socketOfB = socket(router, 'usr_b');
    socketOfB.hello();
    await turns();
    assert.ok(
      socketOfB.frames.some((frame) => frame.type === 'welcome'),
      'usr_b was not welcomed',
    );

    await room.table.startHand();
    const principalB = { userId: 'usr_b', displayName: 'usr_b' };
    if (rejoin === 'during-leave') {
      // A retried join lands while the leave's `left_at` write is still in flight, so it finds the row live.
      let release = (): void => undefined;
      test.fake.hold.removal = new Promise<void>((resolve) => {
        release = resolve;
      });
      const leaving = test.registry.leaveRoom(ROOM_ID, 'usr_b');
      await turns();
      await test.registry.joinByInviteCode(principalB, INVITE);
      release();
      await leaving;
    } else {
      await test.registry.leaveRoom(ROOM_ID, 'usr_b');
      if (rejoin === 'after-leave') await test.registry.joinByInviteCode(principalB, INVITE);
    }
    await test.registry.standFromTable(ROOM_ID, 'usr_c');
    assert.ok(room.table.handInProgress, 'the hand settled before the departures, so nothing was deferred');

    for (let step = 0; step < 20 && room.table.handInProgress; step += 1) {
      test.clock.advance(31_000);
      await turns();
    }
    assert.equal(room.table.handInProgress, false, 'the hand never settled');
    await room.drained();

    const settledB = tableSettled.find((entry) => entry.userId === 'usr_b')?.stack;
    const settledC = tableSettled.find((entry) => entry.userId === 'usr_c')?.stack;
    assert.ok(settledB !== undefined && settledC !== undefined, 'settlement reported no stack for a leaver');
    assert.notEqual(
      settledB,
      STARTING_STACK,
      'usr_b put nothing in the pot, so a stack write would not show',
    );
    assert.notEqual(
      settledC,
      STARTING_STACK,
      'usr_c put nothing in the pot, so a stack write would not show',
    );
    return { test, socketOfB, settledC, tableSettled };
  } finally {
    await app.close();
  }
}

describe('a learner who leaves mid-hand and rejoins before it settles', () => {
  it('is still a member when the hand settles, and can open the room again', async () => {
    const { test, socketOfB } = await leaveMidHand('after-leave');
    const room = test.registry.get(ROOM_ID);
    assert.ok(room !== null);
    assert.ok(room.member('usr_b') !== null, 'the rejoined learner was dropped from the live roster');
    assert.ok(test.fake.live('usr_b') !== null, 'the durable rejoin is missing');
    assert.deepEqual(socketOfB.closes, [], 'the rejoined learner was disconnected');
    assert.equal(await test.registry.openForMember(ROOM_ID, 'usr_b'), room);
    // The chair the old membership held is still released.
    assert.equal(room.table.seatOf('usr_b'), null);
    assert.equal(test.fake.live('usr_b')?.seat, null);
  });

  it("keeps the new membership's starting stack, and still writes a stander's settled stack", async () => {
    const { test, settledC } = await leaveMidHand('after-leave');
    const rowsOfB = test.fake.rows.filter((row) => row.user_id === 'usr_b');
    assert.equal(rowsOfB.length, 2, 'the rejoin made a second membership');
    assert.equal(
      test.fake.live('usr_b')?.stack,
      STARTING_STACK,
      "the old hand's chips landed on the new membership",
    );
    assert.equal(test.fake.live('usr_c')?.stack, settledC, "a stander's settled stack was not written");
  });

  it('has the next hand it plays settled onto the new membership', async () => {
    const { test, tableSettled } = await leaveMidHand('after-leave');
    const room = test.registry.get(ROOM_ID);
    assert.ok(room !== null);
    await test.registry.sitAtTable(ROOM_ID, { userId: 'usr_b', displayName: 'usr_b' }, 2);
    // A newcomer waits for the big blind, so hands are played until one moves their chips.
    let settledB: number | undefined;
    for (let hand = 0; hand < 4 && (settledB === undefined || settledB === STARTING_STACK); hand += 1) {
      tableSettled.length = 0;
      await room.table.startHand();
      for (let step = 0; step < 20 && room.table.handInProgress; step += 1) {
        test.clock.advance(31_000);
        await turns();
      }
      assert.equal(room.table.handInProgress, false, 'a later hand never settled');
      await room.drained();
      settledB = tableSettled.find((entry) => entry.userId === 'usr_b')?.stack;
    }
    assert.ok(settledB !== undefined && settledB !== STARTING_STACK, 'usr_b was never dealt in');
    assert.equal(
      test.fake.live('usr_b')?.stack,
      settledB,
      'the new membership never received a settled stack',
    );
  });

  it('without a rejoin, the leaver is off the roster and refused, as before', async () => {
    const { test, socketOfB } = await leaveMidHand(null);
    const room = test.registry.get(ROOM_ID);
    assert.ok(room !== null);
    assert.equal(room.member('usr_b'), null);
    assert.equal(test.fake.live('usr_b'), null);
    assert.deepEqual(
      socketOfB.closes.map((close) => close.code),
      [4403],
    );
    await assert.rejects(test.registry.openForMember(ROOM_ID, 'usr_b'), {
      code: 'room_not_found_or_not_permitted',
    });
  });

  it('a join that finds the membership still live does not cancel the leave in flight', async () => {
    const { test, socketOfB } = await leaveMidHand('during-leave');
    const room = test.registry.get(ROOM_ID);
    assert.ok(room !== null);
    assert.equal(test.fake.live('usr_b'), null, 'the fixture expected the leave to win durably');
    assert.equal(room.member('usr_b'), null, 'the live roster kept a member the database says has left');
    assert.deepEqual(
      socketOfB.closes.map((close) => close.code),
      [4403],
    );
  });
});
