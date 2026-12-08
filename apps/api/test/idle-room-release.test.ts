/**
 * A live room nobody is attached to is released, as a restart would release it, and re-opened from the
 * durable roster on the next hello. Real registry and router on a manual clock; the store, the archive
 * and the lease are in-memory fakes that record every write, so "the database was not touched" is checked.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createSecureRandom } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { DatabaseHandle } from '../src/db.ts';
import { AppMetrics } from '../src/observability/metrics.ts';
import type { RoomMemberRow, RoomRow } from '../src/repositories/rooms.ts';
import { LEASE_HEARTBEAT_INTERVAL_MS, type RoomLease, type RoomOwnership } from '../src/rooms/ownership.ts';
import {
  type HandArchive,
  IDLE_ROOM_RELEASE_MS,
  IDLE_ROOM_SWEEP_MS,
  noopArchive,
  RoomRegistry,
  type RoomStore,
  recordFromRow,
} from '../src/rooms/registry.ts';
import { createManualClock, type ManualClock } from '../src/rooms/timers.ts';
import { compileFrameValidator } from '../src/ws/hub.ts';
import { type SocketSink, type WsConnection, WsRouter } from '../src/ws/router.ts';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const OWNER = 'usr_owner';
const MEMBER = 'usr_member';
const NOW = new Date('2026-12-07T12:00:00.000Z');

let app: FastifyInstance;

before(async () => {
  const database: DatabaseHandle = {
    ping: () => Promise.resolve({ ok: true }),
    close: () => Promise.resolve(),
  };
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://poker:poker@127.0.0.1:5432/poker_risk_lab',
    PUBLIC_WEB_ORIGIN: ALLOWED_ORIGIN,
    SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
  });
  app = await buildApp({ config, database });
  app.get(
    '/api/v1/test-frame-schema',
    { schema: { querystring: { type: 'object', additionalProperties: false, properties: {} } } },
    async () => ({ ok: true }),
  );
  await app.ready();
});

after(async () => {
  await app.close();
});

async function flush(turns = 8): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

function roomRow(id: string, actionTimeoutSeconds = 30): RoomRow {
  return {
    id,
    name: 'Idle probe',
    owner_user_id: OWNER,
    max_seats: 2,
    small_blind: 5,
    big_blind: 10,
    ante: 0,
    starting_stack: 1_000,
    action_timeout_seconds: actionTimeoutSeconds,
    visibility: 'invite_only',
    status: 'open',
    closed_at: null,
    created_at: NOW,
  };
}

function memberRow(roomId: string, userId: string, seat: number | null, stack: number): RoomMemberRow {
  return {
    id: `mem_${roomId}_${userId}`,
    room_id: roomId,
    user_id: userId,
    display_name: userId,
    seat,
    stack,
    is_bot: false,
    bot_profile: null,
    bot_difficulty: null,
    bot_seed: null,
    joined_at: NOW,
    left_at: null,
  };
}

interface Fakes {
  readonly store: RoomStore;
  readonly writes: string[];
  readonly members: Map<string, RoomMemberRow>;
  readonly rows: Map<string, RoomRow>;
  holdRoomRead: { readonly roomId: string; readonly promise: Promise<void> } | null;
  holdMemberOf: { promise: Promise<void>; release: () => void } | null;
  holdRoster: { promise: Promise<void>; release: () => void } | null;
  holdUnseat: { promise: Promise<void>; release: () => void } | null;
  failUnseat: boolean;
}

function fakeStore(): Fakes {
  const rows = new Map<string, RoomRow>();
  const members = new Map<string, RoomMemberRow>();
  const writes: string[] = [];
  const fakes: Fakes = {
    writes,
    members,
    rows,
    holdRoomRead: null,
    holdMemberOf: null,
    holdRoster: null,
    holdUnseat: null,
    failUnseat: false,
    store: {
      create: () => Promise.reject(new Error('not used')),
      byId: async (roomId) => {
        if (fakes.holdRoomRead?.roomId === roomId) await fakes.holdRoomRead.promise;
        return rows.get(roomId) ?? null;
      },
      byInviteCode: () => Promise.resolve(null),
      listForUser: () => Promise.resolve([]),
      membersOfRooms: async (roomIds) => {
        const roster = [...members.values()].filter((member) => roomIds.includes(member.room_id));
        if (fakes.holdRoster !== null) await fakes.holdRoster.promise;
        return roster;
      },
      memberOf: async (roomId, userId) => {
        if (fakes.holdMemberOf !== null) await fakes.holdMemberOf.promise;
        return members.get(`${roomId}|${userId}`) ?? null;
      },
      addMember: () => Promise.reject(new Error('not used')),
      seatMember: (roomId, userId, seat) => {
        writes.push(`seat ${roomId} ${userId} ${seat}`);
        const key = `${roomId}|${userId}`;
        const row = members.get(key);
        assert.ok(row !== undefined);
        members.set(key, { ...row, seat });
        return Promise.resolve(row.id);
      },
      recordFirstSit: () => Promise.resolve(true),
      unseatMember: async (roomId, userId) => {
        writes.push(`unseat ${roomId} ${userId}`);
        const key = `${roomId}|${userId}`;
        const row = members.get(key);
        if (row !== undefined) members.set(key, { ...row, seat: null });
        if (fakes.holdUnseat !== null) await fakes.holdUnseat.promise;
        if (fakes.failUnseat) {
          if (row !== undefined) members.set(key, row);
          throw new Error('the database is gone');
        }
      },
      removeMember: (roomId, userId) => {
        writes.push(`remove ${roomId} ${userId}`);
        return Promise.resolve();
      },
      close: (roomId) => {
        writes.push(`close ${roomId}`);
        return Promise.resolve(true);
      },
      closePracticeTable: (roomId) => {
        writes.push(`closePracticeTable ${roomId}`);
        return Promise.resolve(true);
      },
      createBotUser: () => Promise.reject(new Error('not used')),
      readUnits: () => Promise.resolve(10_000),
    },
  };
  return fakes;
}

function persistRoom(
  fakes: Fakes,
  roomId: string,
  options: { readonly actionTimeoutSeconds?: number; readonly memberSeat?: number | null } = {},
): void {
  fakes.rows.set(roomId, roomRow(roomId, options.actionTimeoutSeconds));
  fakes.members.set(`${roomId}|${OWNER}`, memberRow(roomId, OWNER, 0, 1_000));
  const memberSeat = options.memberSeat === undefined ? 1 : options.memberSeat;
  fakes.members.set(`${roomId}|${MEMBER}`, memberRow(roomId, MEMBER, memberSeat, 1_000));
}

interface FakeLease extends RoomOwnership {
  readonly acquired: { roomId: string; fence: number }[];
  readonly released: { roomId: string; fence: number }[];
  readonly beats: (readonly string[])[];
  /** Set to hold the next beat until the case answers it with the rooms it renewed. */
  holdBeat: boolean;
  answerBeat: ((renewed: readonly string[]) => void) | null;
}

/** As `room_ownership`: a kept row's fence counts up, and a released row's next acquire starts at 1. */
function fakeLease(): FakeLease {
  const fences = new Map<string, number>();
  const lease: FakeLease = {
    ownerId: 'api_idle_1_aaaaaaaa',
    acquired: [],
    released: [],
    beats: [],
    holdBeat: false,
    answerBeat: null,
    acquire: (roomId): Promise<RoomLease> => {
      const fence = (fences.get(roomId) ?? 0) + 1;
      fences.set(roomId, fence);
      lease.acquired.push({ roomId, fence });
      return Promise.resolve({ roomId, fence, acquiredAt: new Date() });
    },
    heartbeat: (roomIds) => {
      lease.beats.push([...roomIds]);
      if (!lease.holdBeat) return Promise.resolve(roomIds.filter((roomId) => fences.has(roomId)));
      lease.holdBeat = false;
      return new Promise((resolve) => {
        lease.answerBeat = resolve;
      });
    },
    release: (roomId, fence) => {
      lease.released.push({ roomId, fence });
      if (fences.get(roomId) !== fence) return Promise.resolve(false);
      fences.delete(roomId);
      return Promise.resolve(true);
    },
    holderOf: () => Promise.resolve(null),
  };
  return lease;
}

interface ArchiveProbe {
  readonly archive: HandArchive;
  /** Hands started and not completed, which a re-open abandons as interrupted. */
  readonly open: Set<string>;
  holdCompletion: { promise: Promise<void>; release: () => void } | null;
  failCompletion: boolean;
}

/** Settled stacks are written onto the fake store's rows, so a re-open reads what a settlement left. */
function archiveProbe(fakes: Fakes): ArchiveProbe {
  const probe: ArchiveProbe = {
    open: new Set<string>(),
    holdCompletion: null,
    failCompletion: false,
    archive: {
      ...noopArchive,
      abandonInterruptedHands: (roomId) => {
        const abandoned = [...probe.open].filter((handId) => handId.startsWith(roomId));
        for (const handId of abandoned) probe.open.delete(handId);
        return Promise.resolve(abandoned.map((handId) => ({ handId, roomId, handNumber: 0 })));
      },
      handStarted: (deal) => {
        probe.open.add(`${deal.roomId}:${deal.handId}`);
        return Promise.resolve();
      },
      handCompleted: async (result) => {
        if (probe.holdCompletion !== null) await probe.holdCompletion.promise;
        if (probe.failCompletion) throw new Error('the database is gone');
        for (const handId of probe.open) if (handId.endsWith(`:${result.handId}`)) probe.open.delete(handId);
      },
      stacksSettled: ({ roomId, stacks }) => {
        for (const { userId, stack } of stacks) {
          const row = fakes.members.get(`${roomId}|${userId}`);
          if (row !== undefined) fakes.members.set(`${roomId}|${userId}`, { ...row, stack });
        }
        return Promise.resolve();
      },
    },
  };
  return probe;
}

function held(): { promise: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface Harness {
  readonly registry: RoomRegistry;
  readonly router: WsRouter;
  readonly clock: ManualClock;
  readonly fakes: Fakes;
  readonly lease: FakeLease;
  readonly archive: ArchiveProbe;
  readonly metrics: AppMetrics;
}

function harness(options: { readonly idleReleaseMs?: number } = {}): Harness {
  const clock = createManualClock();
  const fakes = fakeStore();
  const lease = fakeLease();
  const archive = archiveProbe(fakes);
  const metrics = new AppMetrics();
  let handSeq = 0;
  const registry = new RoomRegistry({
    clock,
    metrics,
    random: createSecureRandom(),
    store: fakes.store,
    archive: archive.archive,
    ownership: lease,
    nextHandId: () => {
      handSeq += 1;
      return `hand_idle${String(handSeq).padStart(6, '0')}`;
    },
    ...(options.idleReleaseMs === undefined ? {} : { idleReleaseMs: options.idleReleaseMs }),
  });
  const router = new WsRouter({
    registry,
    clock,
    validate: compileFrameValidator(app),
    config: app.appConfig,
    nextRequestId: () => 'req-fixed',
  });
  return { registry, router, clock, fakes, lease, archive, metrics };
}

interface Socket {
  readonly connection: WsConnection;
  readonly frames: { type: string; [key: string]: unknown }[];
  readonly closes: { code: number; reason: string }[];
}

async function hello(test: Harness, userId: string, roomId: string): Promise<Socket> {
  const frames: Socket['frames'] = [];
  const closes: Socket['closes'] = [];
  const sink: SocketSink = {
    send: (text) => frames.push(JSON.parse(text) as Socket['frames'][number]),
    close: (code, reason) => closes.push({ code, reason }),
  };
  const connection = test.router.open(sink, { userId, displayName: userId, sessionId: `ses_${userId}` });
  test.router.handleFrame(
    connection,
    JSON.stringify({ type: 'hello', protocolVersion: 1, roomId, clientNonce: `nonce-${userId}` }),
  );
  await flush();
  return { connection, frames, closes };
}

function welcomed(socket: Socket): { seat: unknown } {
  assert.deepEqual(socket.closes, [], `the socket was closed: ${JSON.stringify(socket.closes)}`);
  const welcome = socket.frames.find((frame) => frame.type === 'welcome');
  assert.ok(welcome !== undefined, `no welcome: ${JSON.stringify(socket.frames)}`);
  return { seat: welcome['seat'] };
}

/** Moves the clock in heartbeat-sized steps, letting each beat's promise settle, as real time would. */
async function pass(test: Harness, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= LEASE_HEARTBEAT_INTERVAL_MS) {
    test.clock.advance(Math.min(LEASE_HEARTBEAT_INTERVAL_MS, left));
    await flush(2);
  }
}

function gauge(metrics: AppMetrics): string | undefined {
  return metrics.registry.render().match(/^prl_rooms_live (\d+)/m)?.[1];
}

function seatsOf(test: Harness, roomId: string): { userId: string; seat: number; stack: number }[] {
  const room = test.registry.get(roomId);
  assert.ok(room !== null, `${roomId} is not live`);
  return room.table
    .snapshot()
    .seats.map((seat) => ({ userId: seat.userId, seat: seat.seat, stack: seat.stack }))
    .sort((left, right) => left.seat - right.seat);
}

/** Deals a hand and folds the first seat to act, so it settles at once and moves the blinds. */
async function foldOneHand(test: Harness, roomId: string): Promise<void> {
  const room = test.registry.get(roomId);
  assert.ok(room !== null);
  await room.table.startHand();
  const view = room.table.viewFor(MEMBER);
  assert.ok(view !== null);
  const actor = view.seats.find((seat) => seat.seat === view.toAct)?.playerId ?? '';
  await room.table.submitAction(actor, {
    action: { type: 'fold' },
    actionId: `fold-${roomId}`,
    expectedSequence: view.actionSequence,
  });
  await flush();
  assert.equal(room.table.handInProgress, false, 'the hand did not settle');
}

const GRACE_AND_SWEEP = IDLE_ROOM_RELEASE_MS + IDLE_ROOM_SWEEP_MS;

describe('a room nobody is attached to', () => {
  it('is released after the grace period, and its lease and heartbeat stop', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0001');
    const socket = await hello(test, MEMBER, 'room_idle0001');
    welcomed(socket);
    test.router.handleClose(socket.connection);
    const writesBefore = [...test.fakes.writes];

    await pass(test, IDLE_ROOM_RELEASE_MS - IDLE_ROOM_SWEEP_MS);
    assert.equal(test.registry.size, 1, 'released before the grace period was up');
    assert.deepEqual(test.lease.beats.at(-1), ['room_idle0001'], 'the lease is renewed while it is live');

    await pass(test, 2 * IDLE_ROOM_SWEEP_MS);
    assert.equal(test.registry.size, 0, 'an idle room outlived the grace period');
    assert.equal(gauge(test.metrics), '0', 'prl_rooms_live still counts the released room');
    assert.equal(test.registry.leaseFor('room_idle0001'), null, 'the lease entry outlived the room');
    await flush();
    assert.deepEqual(test.lease.released, [{ roomId: 'room_idle0001', fence: 1 }], 'the lease was kept');

    const beats = test.lease.beats.length;
    await pass(test, 4 * LEASE_HEARTBEAT_INTERVAL_MS);
    assert.equal(test.lease.beats.length, beats, 'the heartbeat kept running with no lease to renew');
    assert.equal(test.clock.pending, 0, 'a timer outlived the last room');
    assert.deepEqual(test.fakes.writes, writesBefore, 'releasing wrote to the durable room');
    assert.equal(test.fakes.rows.get('room_idle0001')?.status, 'open');
  });

  it('is kept while a socket is attached, and released only a full grace period after it goes', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0002');
    const socket = await hello(test, MEMBER, 'room_idle0002');
    welcomed(socket);

    await pass(test, 3 * GRACE_AND_SWEEP);
    assert.equal(test.registry.size, 1, 'a room with a socket attached was released');
    assert.ok(test.registry.leaseFor('room_idle0002') !== null);

    test.router.handleClose(socket.connection);
    await pass(test, IDLE_ROOM_RELEASE_MS - IDLE_ROOM_SWEEP_MS);
    assert.equal(test.registry.size, 1, 'the grace period did not start when the socket went');
    await pass(test, 2 * IDLE_ROOM_SWEEP_MS);
    assert.equal(test.registry.size, 0);
  });

  /** As `createRoom` opens one: no seat, so no table notice, and its creator's socket still to come. */
  it('outlives its first sweep before any socket has arrived', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0003');
    const row = test.fakes.rows.get('room_idle0003');
    assert.ok(row !== undefined);
    await test.registry.open({ record: recordFromRow(row) });
    await pass(test, IDLE_ROOM_SWEEP_MS);
    assert.equal(test.registry.size, 1, 'a room was released before its first socket could arrive');
  });

  it('counts the sockets of an owner who is no longer on the roster', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0004');
    test.fakes.members.delete(`room_idle0004|${OWNER}`);
    const socket = await hello(test, OWNER, 'room_idle0004');
    welcomed(socket);
    assert.equal(test.registry.get('room_idle0004')?.member(OWNER), null, 'the owner must be off the roster');

    await pass(test, 2 * GRACE_AND_SWEEP);
    assert.equal(test.registry.size, 1, "a room was released under its owner's open socket");
  });
});

describe('a room a request or a failed write holds', () => {
  it('keeps a rebuy until the starting stack is recorded by a settled hand', async () => {
    const test = harness();
    const roomId = 'room_idle0017';
    const key = `${roomId}|${MEMBER}`;
    persistRoom(test.fakes, roomId, { memberSeat: null });
    test.fakes.members.set(key, memberRow(roomId, MEMBER, null, 0));
    const room = await test.registry.ensureOpen(roomId);
    await test.registry.sitAtTable(roomId, { userId: MEMBER, displayName: MEMBER }, 1);
    assert.equal(test.fakes.members.get(key)?.stack, 0);
    assert.equal(seatsOf(test, roomId).find(({ userId }) => userId === MEMBER)?.stack, 1_000);

    await pass(test, 2 * GRACE_AND_SWEEP);
    assert.equal(test.registry.get(roomId), room, 'release would lose the rebought stack');
    await foldOneHand(test, roomId);
    const seats = seatsOf(test, roomId);
    await pass(test, GRACE_AND_SWEEP);
    assert.equal(test.registry.get(roomId), null);
    welcomed(await hello(test, MEMBER, roomId));
    assert.deepEqual(seatsOf(test, roomId), seats);
  });

  it('waits for a seat release to finish and re-opens without the freed seat', async () => {
    const test = harness();
    const roomId = 'room_idle0018';
    persistRoom(test.fakes, roomId);
    const room = await test.registry.ensureOpen(roomId);
    const write = held();
    test.fakes.holdUnseat = write;
    const standing = test.registry.standFromTable(roomId, MEMBER);
    try {
      await flush();
      // The matching roster alone cannot tell whether the write promise has settled.
      assert.equal(test.fakes.members.get(`${roomId}|${MEMBER}`)?.seat, null);
      assert.equal(room?.table.seatOf(MEMBER), null);
      await pass(test, 2 * GRACE_AND_SWEEP);
      assert.equal(test.registry.get(roomId), room, 'released before the seat write finished');
    } finally {
      write.release();
      await standing;
    }
    await pass(test, GRACE_AND_SWEEP);
    assert.equal(test.registry.size, 0, 'kept after the seat write finished');
    assert.equal(welcomed(await hello(test, MEMBER, roomId)).seat, null);
  });

  it('is not released under a sit that is waiting on the database', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0011', { memberSeat: null });
    const builtAt = test.clock.now();
    assert.ok((await test.registry.ensureOpen('room_idle0011')) !== null);
    const releasingTick = builtAt + Math.ceil(IDLE_ROOM_RELEASE_MS / IDLE_ROOM_SWEEP_MS) * IDLE_ROOM_SWEEP_MS;
    await pass(test, releasingTick - test.clock.now() - 1);
    assert.equal(test.registry.size, 1, 'released before its tick');

    const read = held();
    test.fakes.holdMemberOf = read;
    const sitting = test.registry.sitAtTable('room_idle0011', { userId: MEMBER, displayName: MEMBER }, 1);
    await pass(test, 2 * IDLE_ROOM_SWEEP_MS);
    test.fakes.holdMemberOf = null;
    read.release();
    await sitting;
    assert.equal(test.registry.get('room_idle0011')?.table.seatOf(MEMBER), 1);
  });

  it('is kept after a hand result failed to be written, so no re-open abandons it', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0012');
    const socket = await hello(test, MEMBER, 'room_idle0012');
    welcomed(socket);
    test.archive.failCompletion = true;
    await foldOneHand(test, 'room_idle0012');
    test.router.handleClose(socket.connection);
    const room = test.registry.get('room_idle0012');

    await pass(test, 2 * GRACE_AND_SWEEP);
    assert.equal(test.registry.get('room_idle0012'), room, 'released with its hand row still open');
    welcomed(await hello(test, MEMBER, 'room_idle0012'));
    const failed = test.metrics.registry
      .render()
      .match(/^prl_hands_failed_total\{reason="interrupted_by_restart"\} (\d+)/m);
    assert.equal(failed?.[1] ?? '0', '0', 'a hand was abandoned as interrupted with no restart');
  });

  it('is kept after a freed seat failed to be written, as a restart is what frees it', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0013');
    const socket = await hello(test, MEMBER, 'room_idle0013');
    welcomed(socket);
    test.fakes.failUnseat = true;
    await test.registry.standFromTable('room_idle0013', MEMBER);
    assert.ok(test.fakes.writes.includes(`unseat room_idle0013 ${MEMBER}`));
    test.router.handleClose(socket.connection);
    const room = test.registry.get('room_idle0013');

    await pass(test, 2 * GRACE_AND_SWEEP);
    assert.equal(test.registry.get('room_idle0013'), room, 'released with a stuck seat a re-open re-takes');
  });
});

describe('a released room', () => {
  it('restores stacks written by the previous holder before giving up its lease', async () => {
    const test = harness();
    const roomId = 'room_idle0024';
    persistRoom(test.fakes, roomId);
    const requested = held();
    const released = held();
    const registry = new RoomRegistry({
      clock: test.clock,
      store: test.fakes.store,
      archive: test.archive.archive,
      ownership: {
        ...test.lease,
        acquire: async (id) => {
          requested.release();
          await released.promise;
          return test.lease.acquire(id);
        },
      },
    });
    try {
      const pending = registry.ensureOpen(roomId);
      await requested.promise;
      // The hand settles after the new holder starts opening the room, before it gets the lease.
      test.fakes.members.set(`${roomId}|${MEMBER}`, memberRow(roomId, MEMBER, 1, 1_125));
      test.fakes.members.set(`${roomId}|${OWNER}`, memberRow(roomId, OWNER, 0, 875));
      released.release();
      const room = await pending;
      assert.ok(room !== null);
      const stacks = new Map(room.table.snapshot().seats.map((seat) => [seat.userId, seat.stack]));
      assert.equal(stacks.get(MEMBER), 1_125);
      assert.equal(stacks.get(OWNER), 875);
    } finally {
      released.release();
      await registry.shutdown();
    }
  });

  it('does not open for erasure, and evicts a learner from the same room after it re-opens', async () => {
    const test = harness();
    const roomId = 'room_idle0019';
    persistRoom(test.fakes, roomId);
    const previous = await test.registry.ensureOpen(roomId);
    await pass(test, GRACE_AND_SWEEP);
    assert.equal(test.registry.size, 0);

    await test.registry.evictErasedUser('usr_observer');
    assert.equal(test.registry.size, 0);
    assert.equal(test.lease.acquired.length, 1);
    welcomed(await hello(test, OWNER, roomId));
    const current = test.registry.get(roomId);
    assert.ok(current !== null && current !== previous);
    assert.equal(current.table.seatOf(MEMBER), 1);

    // Account deletion commits before eviction, so this learner is already off the durable roster.
    test.fakes.members.delete(`${roomId}|${MEMBER}`);
    await test.registry.evictErasedUser(MEMBER);
    assert.equal(current.member(MEMBER), null);
    assert.equal(current.table.seatOf(MEMBER), null);

    test.fakes.rows.set(roomId, { ...roomRow(roomId), status: 'closed', closed_at: NOW });
    test.fakes.members.delete(`${roomId}|${OWNER}`);
    await test.registry.evictErasedUser(OWNER);
    assert.equal(test.registry.get(roomId), null);
    assert.equal(await test.registry.ensureOpen(roomId), null);
  });

  it('keeps the same room when a hello arrives during the roster read', async () => {
    const test = harness();
    const roomId = 'room_idle0020';
    persistRoom(test.fakes, roomId);
    const room = await test.registry.ensureOpen(roomId);
    const read = held();
    test.fakes.holdRoster = read;
    await pass(test, GRACE_AND_SWEEP);
    assert.equal(test.registry.get(roomId), room);
    const socket = await hello(test, MEMBER, roomId);
    assert.equal(welcomed(socket).seat, 1);
    test.fakes.holdRoster = null;
    read.release();
    await flush();
    assert.equal(test.registry.get(roomId), room);
    assert.deepEqual(test.lease.released, []);
  });

  it('does not treat a closed table as an idle candidate', async () => {
    const test = harness();
    const roomId = 'room_idle0021';
    persistRoom(test.fakes, roomId);
    const room = await test.registry.ensureOpen(roomId);
    assert.ok(room !== null);
    room.close();
    await pass(test, GRACE_AND_SWEEP);
    assert.equal(room.idleFor(IDLE_ROOM_RELEASE_MS), false);
    assert.deepEqual(test.lease.released, []);
    await test.registry.shutdown();
    assert.equal(test.lease.released.length, 1);
  });

  it('leaves lease release to shutdown if a roster read finishes during the drain', async () => {
    const test = harness();
    const roomId = 'room_idle0022';
    persistRoom(test.fakes, roomId);
    const room = await test.registry.ensureOpen(roomId);
    const rosterRead = held();
    test.fakes.holdRoster = rosterRead;
    await pass(test, GRACE_AND_SWEEP);

    const other = roomRow('room_idle0023');
    const buildingRead = held();
    test.fakes.holdRoomRead = { roomId: other.id, promise: buildingRead.promise };
    const building = test.registry.open({ record: recordFromRow(other), recheckClosed: true });
    const shutdown = test.registry.shutdown();
    try {
      rosterRead.release();
      await flush();
      assert.equal(test.registry.get(roomId), room, 'the sweep closed the room before shutdown finished');
      assert.deepEqual(test.lease.released, []);
    } finally {
      buildingRead.release();
      await Promise.all([building, shutdown]);
    }
    assert.equal(test.registry.size, 0);
    assert.equal(test.lease.released.length, 2);
    assert.equal(test.clock.pending, 0);
  });

  it('re-opens on the next hello with the seats and stacks a settled hand left', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0005');
    const first = await hello(test, MEMBER, 'room_idle0005');
    assert.equal(welcomed(first).seat, 1);
    await foldOneHand(test, 'room_idle0005');
    const seatsBefore = seatsOf(test, 'room_idle0005');
    assert.ok(
      seatsBefore.some((seat) => seat.stack !== 1_000),
      'the hand moved no chips, so the stacks prove nothing',
    );
    test.router.handleClose(first.connection);
    await pass(test, GRACE_AND_SWEEP);
    assert.equal(test.registry.size, 0);

    const second = await hello(test, MEMBER, 'room_idle0005');
    assert.equal(welcomed(second).seat, 1, 'the recorded seat was not re-taken');
    assert.deepEqual(seatsOf(test, 'room_idle0005'), seatsBefore);
    assert.deepEqual(test.lease.acquired, [
      { roomId: 'room_idle0005', fence: 1 },
      { roomId: 'room_idle0005', fence: 1 },
    ]);
    await pass(test, LEASE_HEARTBEAT_INTERVAL_MS);
    assert.deepEqual(test.lease.beats.at(-1), ['room_idle0005'], 'the heartbeat did not resume');

    test.router.handleClose(second.connection);
    await pass(test, GRACE_AND_SWEEP);
    await flush();
    assert.equal(test.registry.size, 0);
    assert.equal(test.lease.released.length, 2, 'the second lease was kept');
  });

  /** A released row's fence restarts at 1, so the re-opened lease repeats the fence the beat asked about. */
  it('is not fenced by a heartbeat that was in flight across its release and re-open', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0010');
    const builtAt = test.clock.now();
    const first = await hello(test, MEMBER, 'room_idle0010');
    welcomed(first);
    test.router.handleClose(first.connection);
    const releasingTick = builtAt + Math.ceil(IDLE_ROOM_RELEASE_MS / IDLE_ROOM_SWEEP_MS) * IDLE_ROOM_SWEEP_MS;

    // Beats run every 5 s from the build too: hold the one 5 s before the releasing tick.
    await pass(test, releasingTick - test.clock.now() - 2 * LEASE_HEARTBEAT_INTERVAL_MS);
    test.lease.holdBeat = true;
    await pass(test, LEASE_HEARTBEAT_INTERVAL_MS);
    assert.equal(test.registry.size, 1, 'released before its tick');
    await pass(test, LEASE_HEARTBEAT_INTERVAL_MS);
    assert.ok(test.lease.answerBeat !== null, 'no beat is in flight');
    assert.equal(test.registry.size, 0, 'the releasing tick was not where the case put it');
    assert.equal(test.lease.released.length, 1);

    const second = await hello(test, MEMBER, 'room_idle0010');
    welcomed(second);
    assert.deepEqual(test.lease.acquired.at(-1), { roomId: 'room_idle0010', fence: 1 });
    // The beat's UPDATE ran after the release deleted the row, so it renewed nothing.
    test.lease.answerBeat([]);
    await flush();
    const live = test.registry.get('room_idle0010');
    assert.ok(live !== null && !live.record.closed, 'the re-opened room was evicted by a stale beat');
    assert.deepEqual(second.closes, [], 'the socket that re-opened the room was closed');
    const fenced = test.metrics.registry.render().match(/^prl_room_fencings_total\{reason="fenced"\} (\d+)/m);
    assert.equal(fenced?.[1] ?? '0', '0');
  });

  /** The sweep runs every `IDLE_ROOM_SWEEP_MS` from the build, so this room's releasing tick is known. */
  for (const order of ['hello first', 'sweep first'] as const) {
    it(`gives a hello in the instant of the releasing sweep a live room (${order})`, async () => {
      const test = harness();
      const roomId = order === 'hello first' ? 'room_idle0006' : 'room_idle0016';
      persistRoom(test.fakes, roomId);
      const builtAt = test.clock.now();
      const first = await hello(test, MEMBER, roomId);
      welcomed(first);
      test.router.handleClose(first.connection);
      const releasingTick =
        builtAt + Math.ceil(IDLE_ROOM_RELEASE_MS / IDLE_ROOM_SWEEP_MS) * IDLE_ROOM_SWEEP_MS;

      await pass(test, releasingTick - test.clock.now() - 1);
      const before = test.registry.get(roomId);
      assert.ok(before !== null, 'released before its tick');
      if (order === 'sweep first') {
        await pass(test, 1);
        assert.equal(test.registry.size, 0, 'the releasing tick was not where the case put it');
      }
      const second = await hello(test, MEMBER, roomId);
      assert.equal(welcomed(second).seat, 1);
      await pass(test, 1);
      const live = test.registry.get(roomId);
      assert.ok(live !== null && !live.record.closed, 'the hello was left holding a released room');
      assert.equal(live === before, order === 'hello first', 'only a released room is re-opened');
      await pass(test, 2 * GRACE_AND_SWEEP);
      assert.equal(test.registry.get(roomId), live, 'released under the socket that just arrived');
    });
  }

  it('is not released between its build and its re-seating, which a hello waits on', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0007');
    // Hold the re-open after `rooms.set`: the lease is acquired, the roster read, and the seat retake waits.
    const entitlementHold = held();
    let asked = 0;
    const gated = new RoomRegistry({
      clock: test.clock,
      metrics: new AppMetrics(),
      random: createSecureRandom(),
      store: test.fakes.store,
      ownership: test.lease,
      entitlement: {
        entitledToSit: async () => {
          asked += 1;
          await entitlementHold.promise;
          return true;
        },
      },
    });
    const reopening = gated.ensureOpen('room_idle0007');
    await flush();
    assert.equal(asked, 1, 'the re-open must be held inside its seat retake');
    assert.equal(gated.size, 1, 'the room must already be published');
    await pass(test, 2 * GRACE_AND_SWEEP);
    assert.equal(gated.size, 1, 'a room was released while it was still re-taking its seats');
    entitlementHold.release();
    const room = await reopening;
    assert.ok(room !== null && !room.record.closed && gated.get('room_idle0007') === room);
    gated.closeAll();
  });
});

describe('a hand', () => {
  it('in progress is never released, and the grace period runs from when it ends', async () => {
    // A 300 s turn clock outlasts a three-minute grace period, and the grace ends at 480 s, not 180 s.
    const test = harness({ idleReleaseMs: 3 * IDLE_ROOM_SWEEP_MS });
    persistRoom(test.fakes, 'room_idle0008', { actionTimeoutSeconds: 300 });
    const socket = await hello(test, MEMBER, 'room_idle0008');
    welcomed(socket);
    const room = test.registry.get('room_idle0008');
    assert.ok(room !== null);
    await room.table.startHand();
    test.router.handleClose(socket.connection);

    await pass(test, 240_000);
    assert.equal(room.table.handInProgress, true, 'the hand must still be running');
    assert.equal(test.registry.get('room_idle0008'), room, 'a room was released with a hand in progress');

    await pass(test, 70_000);
    assert.equal(room.table.handInProgress, false, 'the turn clock should have folded the hand by now');
    await pass(test, 140_000);
    assert.equal(test.registry.get('room_idle0008'), room, 'released before a grace period after the hand');
    await pass(test, 2 * IDLE_ROOM_SWEEP_MS);
    assert.equal(test.registry.size, 0);
    assert.equal(test.metrics.registry.render().match(/room_closed"} (\d+)/)?.[1] ?? '0', '0');
  });

  it('whose result is still being written holds the room, and a hello finds it live', async () => {
    const test = harness();
    persistRoom(test.fakes, 'room_idle0009');
    const socket = await hello(test, MEMBER, 'room_idle0009');
    welcomed(socket);
    const room = test.registry.get('room_idle0009');
    const write = held();
    test.archive.holdCompletion = write;
    await foldOneHand(test, 'room_idle0009');
    test.router.handleClose(socket.connection);

    await pass(test, 2 * GRACE_AND_SWEEP);
    assert.equal(test.registry.get('room_idle0009'), room, 'released with the result still unwritten');
    // Released here, this hello would re-open the room and abandon the settled hand as interrupted.
    const back = await hello(test, MEMBER, 'room_idle0009');
    welcomed(back);
    const failed = test.metrics.registry
      .render()
      .match(/^prl_hands_failed_total\{reason="interrupted_by_restart"\} (\d+)/m);
    assert.equal(failed?.[1] ?? '0', '0', 'a re-open abandoned a hand that had settled');

    test.router.handleClose(back.connection);
    test.archive.holdCompletion = null;
    write.release();
    await flush();
    await pass(test, GRACE_AND_SWEEP);
    assert.equal(test.registry.size, 0, 'the room was kept after its write landed');
  });
});

describe('the growth this fixes', () => {
  it('leaves no live room, lease or heartbeat after N rooms are opened and abandoned', async () => {
    const test = harness();
    const N = 40;
    for (let index = 0; index < N; index += 1) {
      const roomId = `room_grow${String(index).padStart(6, '0')}`;
      persistRoom(test.fakes, roomId);
      const socket = await hello(test, MEMBER, roomId);
      welcomed(socket);
      test.router.handleClose(socket.connection);
      await pass(test, 15_000);
    }
    assert.ok(test.registry.size > 0, 'a sweep of nothing is not a pass');
    const opened = new Set(test.lease.acquired.map((entry) => entry.roomId)).size;
    assert.equal(opened, N, `only ${opened} of ${N} rooms were opened`);

    await pass(test, GRACE_AND_SWEEP);
    await flush();
    assert.equal(test.registry.size, 0, `${test.registry.size} of ${N} abandoned rooms are still live`);
    assert.equal(gauge(test.metrics), '0');
    assert.equal(test.lease.released.length, N, 'a lease was kept for a released room');
    const beats = test.lease.beats.length;
    await pass(test, 4 * LEASE_HEARTBEAT_INTERVAL_MS);
    assert.equal(test.lease.beats.length, beats, 'the heartbeat is still running');
    assert.equal(test.clock.pending, 0);
  });
});
