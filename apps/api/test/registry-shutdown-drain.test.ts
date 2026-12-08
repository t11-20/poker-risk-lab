/**
 * `RoomRegistry.shutdown()` against a slow database. `server.ts` closes the pool once it resolves, so
 * a settled hand's writes still queued then are lost, and the stale stacks are read at the next sit.
 * Real `postgresArchive` writes on a stub handle, so the per-seat stack loop is the production one.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { TableConfig } from '@prl/poker-engine';
import { AppMetrics } from '../src/observability/metrics.ts';
import type { Db } from '../src/repositories/sql.ts';
import type { RoomLease, RoomOwnership } from '../src/rooms/ownership.ts';
import {
  type LiveRoom,
  noopArchive,
  postgresArchive,
  RoomRegistry,
  type RoomStore,
} from '../src/rooms/registry.ts';
import { createManualClock } from '../src/rooms/timers.ts';

const CONFIG: TableConfig = { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 3, actionTimeoutSeconds: 30 };
const PLAYERS = ['usr_a', 'usr_b', 'usr_c'] as const;
const ROOM = 'room_sd01';
const SECOND_ROOM = 'room_sd02';
const SECOND_PLAYERS = ['usr_d', 'usr_e', 'usr_f'] as const;
const REFUSED = { code: 'room_not_found_or_not_permitted' };

/** A promise the case settles by hand, standing in for a statement still on the wire. */
interface Held {
  readonly promise: Promise<unknown>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

function held(): Held {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<unknown>((ok, fail) => {
    resolve = () => ok([{ id: 'm' }]);
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

interface Harness {
  readonly registry: RoomRegistry;
  readonly events: string[];
  readonly clock: ReturnType<typeof createManualClock>;
  readonly leases: { acquired: number; heartbeats: number; failing: boolean };
  /** What `server.ts` does once `shutdown()` resolves: every later statement fails. */
  closePool(): void;
}

function harness(options: {
  readonly holdStack?: Held;
  /** Holds the first stack write of this room only. Any room's when omitted. */
  readonly holdStackOf?: string;
  readonly holdHandStarted?: Held;
  /** Holds this room's lease acquisition, so its build is still in flight. */
  readonly holdAcquire?: { readonly roomId: string; readonly hold: Held };
  readonly holdUnseat?: Held;
  readonly throwingProblemHook?: boolean;
}): Harness {
  const events: string[] = [];
  let poolClosed = false;
  let stackWrites = 0;
  const seats = new Map<string, number>();

  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    if (poolClosed) return Promise.reject(new Error('the pool is closed'));
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    if (text.startsWith('update prl.room_members')) {
      const user = String(values[2]);
      const counted = options.holdStackOf === undefined || values[1] === options.holdStackOf;
      if (counted) stackWrites += 1;
      if (counted && stackWrites === 1 && options.holdStack !== undefined) {
        return options.holdStack.promise.then((rows) => {
          events.push(`stack ${user}`);
          return rows;
        });
      }
      events.push(`stack ${user}`);
      return Promise.resolve([{ id: 'm' }]);
    }
    if (text.startsWith('update prl.rooms')) events.push(`status ${String(values[0])}`);
    return Promise.resolve([{ id: 'r' }]);
  }) as unknown as Db;
  const real = postgresArchive(() => sql);

  const store = {
    memberOf: (roomId: string, userId: string) =>
      Promise.resolve({
        id: `mem_${userId}`,
        room_id: roomId,
        user_id: userId,
        display_name: userId,
        seat: seats.get(userId) ?? null,
        stack: 1_000,
        is_bot: false,
        bot_profile: null,
        bot_difficulty: null,
        bot_seed: null,
        joined_at: new Date(),
        left_at: null,
      }),
    seatMember: (_roomId: string, userId: string, seat: number) => {
      events.push(`seat ${userId}`);
      seats.set(userId, seat);
      return Promise.resolve(`mem_${userId}`);
    },
    unseatMember: (_roomId: string, userId: string) => {
      const record = (): void => {
        events.push(`unseat ${userId}`);
      };
      if (options.holdUnseat === undefined) {
        record();
        return Promise.resolve();
      }
      return options.holdUnseat.promise.then(record);
    },
    recordFirstSit: () => Promise.resolve(true),
    readUnits: () => Promise.resolve(100_000),
  } as unknown as RoomStore;

  const leases = { acquired: 0, heartbeats: 0, failing: false };
  const ownership: RoomOwnership = {
    ownerId: 'api_test_1_aaaaaaaa',
    acquire: (roomId): Promise<RoomLease | null> => {
      leases.acquired += 1;
      const lease = { roomId, fence: leases.acquired, acquiredAt: new Date() };
      const hold = options.holdAcquire?.roomId === roomId ? options.holdAcquire.hold : null;
      return hold === null ? Promise.resolve(lease) : hold.promise.then(() => lease);
    },
    heartbeat: (roomIds) => {
      leases.heartbeats += 1;
      if (leases.failing) return Promise.reject(new Error('the database is unreachable'));
      return Promise.resolve(roomIds);
    },
    release: (roomId) => {
      events.push(`lease released ${roomId}`);
      return Promise.resolve(true);
    },
    holderOf: () => Promise.resolve(null),
  };

  const clock = createManualClock();
  const registry = new RoomRegistry({
    store,
    clock,
    metrics: new AppMetrics(),
    ownership,
    onProblem: (message, detail) => {
      events.push(`problem ${String(detail.event)}`);
      if (options.throwingProblemHook === true) throw new Error(`the logger threw on: ${message}`);
    },
    archive: {
      ...noopArchive,
      stacksSettled: real.stacksSettled,
      roomStatusChanged: real.roomStatusChanged,
      handStarted: () => {
        const record = (): void => {
          events.push('hand started');
        };
        if (options.holdHandStarted === undefined) {
          record();
          return Promise.resolve();
        }
        return options.holdHandStarted.promise.then(record);
      },
      actionsApplied: (_handId, actions) => {
        events.push(`actions ${String(actions.length)}`);
        return Promise.resolve();
      },
      handCompleted: () => {
        events.push('hand completed');
        return Promise.resolve();
      },
    },
  });
  return {
    registry,
    events,
    clock,
    leases,
    closePool: () => {
      poolClosed = true;
    },
  };
}

function openRequest(roomId = ROOM) {
  return {
    record: {
      id: roomId,
      name: 'Shutdown probe',
      ownerUserId: PLAYERS[0],
      config: CONFIG,
      startingStack: 1_000,
      createdAt: '2026-08-17T12:00:00.000Z',
      closed: false,
    },
  };
}

function addPlayers(room: LiveRoom, players: readonly string[] = PLAYERS): LiveRoom {
  for (const userId of players)
    room.addMember({ userId, displayName: userId, isBot: false, botProfile: null });
  return room;
}

async function seatEveryone(registry: RoomRegistry, roomId = ROOM, players: readonly string[] = PLAYERS) {
  const room = addPlayers(await registry.open(openRequest(roomId)), players);
  for (const [seat, userId] of players.entries()) {
    await registry.sitAtTable(roomId, { userId, displayName: userId }, seat);
  }
  return room;
}

/** Plays one hand to the end by folding, so its settlement is queued behind the held write. */
async function foldOutOneHand(
  room: Awaited<ReturnType<typeof seatEveryone>>,
  players: readonly string[] = PLAYERS,
): Promise<void> {
  await room.table.startHand();
  for (let step = 0; step < players.length; step += 1) {
    const view = room.table.viewFor(players[0] ?? '');
    if (view === null || view.street === 'complete' || view.toAct === null) break;
    const actor = view.seats.find((entry) => entry.seat === view.toAct)?.playerId;
    assert.ok(actor !== undefined, 'the seat to act has a player');
    await room.table.submitAction(actor, {
      action: { type: 'fold' },
      actionId: `fold_${String(step)}`,
      expectedSequence: view.actionSequence,
    });
  }
  await flush();
}

/** Runs `shutdown()` as `server.ts` does: the pool closes the moment it resolves. */
function shutDown(probe: Harness): {
  readonly done: Promise<void>;
  readonly resolved: () => boolean;
  /** Everything recorded since the shutdown started. */
  readonly since: () => string[];
} {
  const start = probe.events.length;
  let resolved = false;
  const done = probe.registry.shutdown().then(() => {
    resolved = true;
    probe.events.push('shutdown resolved');
    probe.closePool();
  });
  return { done, resolved: () => resolved, since: () => probe.events.slice(start) };
}

it('writes every settled stack and the room status before giving the lease back (NEGATIVE CONTROL)', async () => {
  const hold = held();
  const probe = harness({ holdStack: hold });
  const room = await seatEveryone(probe.registry);
  await foldOutOneHand(room);
  assert.deepEqual(
    probe.events.filter((event) => event.startsWith('stack') || event.startsWith('hand')),
    ['hand started', 'hand completed'],
    'the first seat’s stack write must be on the wire when the shutdown starts',
  );

  const shutdown = shutDown(probe);
  await flush();
  assert.equal(shutdown.resolved(), false, 'shutdown resolved with a settled hand still being written');
  assert.ok(!probe.events.some((event) => event.startsWith('lease released')), 'lease released mid-write');

  // The room stops dealing the moment the shutdown starts, though its lease is still held and renewed.
  const beats = probe.leases.heartbeats;
  probe.clock.advance(10 * 60_000);
  await assert.rejects(room.table.startHand(), { code: 'room_closed' });
  await flush();
  assert.ok(probe.leases.heartbeats > beats, 'the lease stopped being renewed while its writes drain');
  // A request still in flight finds the stopped room, never a second build that reads stale stacks.
  assert.equal(await probe.registry.open(openRequest()), room);
  assert.equal(probe.leases.acquired, 1);

  hold.resolve();
  await shutdown.done;
  await flush();
  assert.deepEqual(shutdown.since(), [
    'stack usr_a',
    'stack usr_b',
    'stack usr_c',
    'status open',
    `lease released ${ROOM}`,
    'shutdown resolved',
  ]);
  assert.equal(
    probe.events.filter((event) => event === 'hand started').length,
    1,
    'a hand dealt after shutdown',
  );
});

it('still gives the lease back and resolves when an archive write fails (NEGATIVE CONTROL)', async () => {
  const hold = held();
  // A throwing logger as well, which rejects the archive chain: shutdown must still finish.
  const probe = harness({ holdStack: hold, throwingProblemHook: true });
  const room = await seatEveryone(probe.registry);
  await foldOutOneHand(room);

  const shutdown = shutDown(probe);
  await flush();
  assert.equal(shutdown.resolved(), false, 'shutdown resolved with an archive write still in flight');

  hold.reject(new Error('the database refused the write'));
  await shutdown.done;
  await flush();
  assert.deepEqual(shutdown.since(), [
    'problem archive-write',
    `lease released ${ROOM}`,
    'shutdown resolved',
  ]);
});

it('waits for a freed seat to be written before giving the lease back (NEGATIVE CONTROL)', async () => {
  const hold = held();
  const probe = harness({ holdUnseat: hold });
  const room = await seatEveryone(probe.registry);
  await room.table.stand(PLAYERS[2]);
  await flush();

  const shutdown = shutDown(probe);
  await flush();
  assert.equal(shutdown.resolved(), false, 'shutdown resolved with a seat release still being written');

  hold.resolve();
  await shutdown.done;
  await flush();
  assert.deepEqual(shutdown.since(), [`unseat ${PLAYERS[2]}`, `lease released ${ROOM}`, 'shutdown resolved']);
});

it('refuses a request that arrives during the drain before it writes anything (NEGATIVE CONTROL)', {
  timeout: 10_000,
}, async () => {
  const hold = held();
  const probe = harness({ holdStack: hold });
  const room = await seatEveryone(probe.registry);
  await foldOutOneHand(room);
  // A member with no seat, so a sit the room does not refuse reaches the durable seat write.
  await room.table.stand(PLAYERS[2]);
  await flush();

  const shutdown = shutDown(probe);
  await flush();
  assert.equal(shutdown.resolved(), false, 'shutdown resolved with a settled hand still being written');

  const principal = { userId: PLAYERS[2], displayName: PLAYERS[2] };
  await assert.rejects(probe.registry.sitAtTable(ROOM, principal, 2), REFUSED);
  await assert.rejects(probe.registry.openForMember(ROOM, PLAYERS[0]), REFUSED);
  assert.throws(() => probe.registry.require(ROOM, PLAYERS[0]), REFUSED);
  assert.deepEqual(
    shutdown.since().filter((event) => event.startsWith('seat') || event.startsWith('unseat')),
    [],
    'a request wrote a seat during the drain',
  );

  hold.resolve();
  await shutdown.done;
});

it('stops the bots and the turn timer of a hand still being played (NEGATIVE CONTROL)', {
  timeout: 10_000,
}, async () => {
  const hold = held();
  const probe = harness({ holdHandStarted: hold });
  const room = addPlayers(await probe.registry.open(openRequest()));
  const BOT_SEAT = 1;
  await probe.registry.seatBot(
    ROOM,
    {
      userId: 'usr_bot',
      displayName: 'Bot',
      seat: BOT_SEAT,
      profileId: 'calling-station',
      difficulty: 'educational',
      seed: 1,
    },
    'mem_usr_bot',
  );
  for (const [index, seat] of [0, 2].entries()) {
    const userId = PLAYERS[index] ?? '';
    await probe.registry.sitAtTable(ROOM, { userId, displayName: userId }, seat);
  }
  await room.table.startHand();
  // The humans call until the bot is to act, so its decision and the turn deadline are both armed.
  for (let step = 0; step < 2; step += 1) {
    const view = room.table.viewFor(PLAYERS[0]);
    if (view === null || view.toAct === BOT_SEAT) break;
    const actor = view.seats.find((entry) => entry.seat === view.toAct)?.playerId ?? '';
    await room.table.submitAction(actor, {
      action: { type: 'call' },
      actionId: `call_${String(step)}`,
      expectedSequence: view.actionSequence,
    });
  }
  await flush();
  assert.equal(room.table.viewFor(PLAYERS[0])?.toAct, BOT_SEAT, 'the bot must be the one to act');
  // The lease renewal, the turn deadline, the bot's thinking delay and the idle sweep.
  assert.equal(probe.clock.pending, 4);

  const shutdown = shutDown(probe);
  await flush();
  assert.equal(shutdown.resolved(), false, 'shutdown resolved with the deal still being written');
  assert.equal(probe.clock.pending, 1, 'a bot decision or a turn deadline outlived the shutdown');
  probe.clock.advance(10 * 60_000);
  await flush();
  assert.deepEqual(shutdown.since(), [], 'the room acted after the shutdown started');

  hold.resolve();
  await shutdown.done;
  await flush();
  // The deal and the two calls queued before the shutdown, and nothing the bot or the deadline did after.
  assert.deepEqual(shutdown.since(), [
    'hand started',
    'status playing',
    'actions 1',
    'actions 1',
    `lease released ${ROOM}`,
    'shutdown resolved',
  ]);
});

it('drains every room, not only the first one opened (NEGATIVE CONTROL)', { timeout: 10_000 }, async () => {
  const hold = held();
  const probe = harness({ holdStack: hold, holdStackOf: SECOND_ROOM });
  await foldOutOneHand(await seatEveryone(probe.registry));
  await foldOutOneHand(await seatEveryone(probe.registry, SECOND_ROOM, SECOND_PLAYERS), SECOND_PLAYERS);

  const shutdown = shutDown(probe);
  await flush();
  assert.equal(shutdown.resolved(), false, 'shutdown resolved with the second room still being written');
  assert.ok(!probe.events.some((event) => event.startsWith('lease released')), 'lease released mid-write');

  hold.resolve();
  await shutdown.done;
  await flush();
  assert.deepEqual(shutdown.since(), [
    'stack usr_d',
    'stack usr_e',
    'stack usr_f',
    'status open',
    `lease released ${ROOM}`,
    `lease released ${SECOND_ROOM}`,
    'shutdown resolved',
  ]);
});

it('stops a room whose build finishes while shutdown waits for it (NEGATIVE CONTROL)', {
  timeout: 10_000,
}, async () => {
  const hold = held();
  const building = held();
  const probe = harness({ holdStack: hold, holdAcquire: { roomId: SECOND_ROOM, hold: building } });
  await foldOutOneHand(await seatEveryone(probe.registry));
  const opening = probe.registry.open(openRequest(SECOND_ROOM));
  await flush();

  const shutdown = shutDown(probe);
  await flush();
  building.resolve();
  const late = addPlayers(await opening, SECOND_PLAYERS);
  await flush();
  assert.equal(shutdown.resolved(), false, 'shutdown resolved with the first room still being written');
  assert.equal(late.record.closed, true, 'a room built during the shutdown is still serving');
  assert.throws(() => probe.registry.require(SECOND_ROOM, SECOND_PLAYERS[0]), REFUSED);
  await assert.rejects(late.table.startHand(), { code: 'room_closed' });

  hold.resolve();
  await shutdown.done;
  await flush();
  assert.deepEqual(shutdown.since(), [
    'stack usr_a',
    'stack usr_b',
    'stack usr_c',
    'status open',
    `lease released ${ROOM}`,
    `lease released ${SECOND_ROOM}`,
    'shutdown resolved',
  ]);
});

/** Renewals fail past `LEASE_SELF_EVICT_AFTER_MS`, so the room is evicted mid-drain. */
async function expireTheLease(probe: Harness, shutdown: ReturnType<typeof shutDown>): Promise<void> {
  probe.leases.failing = true;
  for (let beat = 0; beat < 6; beat += 1) {
    probe.clock.advance(5_000);
    await flush();
  }
  assert.deepEqual(shutdown.since(), ['problem room-fenced'], 'the lease did not expire, or was released');
}

it('releases a lease that expires during the drain only after its room is written (NEGATIVE CONTROL)', {
  timeout: 10_000,
}, async () => {
  const hold = held();
  const probe = harness({ holdStack: hold });
  await foldOutOneHand(await seatEveryone(probe.registry));

  const shutdown = shutDown(probe);
  await flush();
  await expireTheLease(probe, shutdown);

  hold.resolve();
  await shutdown.done;
  await flush();
  assert.deepEqual(shutdown.since(), [
    'problem room-fenced',
    'stack usr_a',
    'stack usr_b',
    'stack usr_c',
    'status open',
    `lease released ${ROOM}`,
    'shutdown resolved',
  ]);
});

it('refuses to rebuild a room evicted during the drain, so nothing reads stacks it has not written', {
  timeout: 10_000,
}, async () => {
  const hold = held();
  const probe = harness({ holdStack: hold });
  await foldOutOneHand(await seatEveryone(probe.registry));

  const shutdown = shutDown(probe);
  await flush();
  await expireTheLease(probe, shutdown);
  probe.leases.failing = false;

  await assert.rejects(probe.registry.open(openRequest()), { code: 'room_not_found_or_not_permitted' });
  hold.resolve();
  await shutdown.done;
  await flush();
  assert.deepEqual(shutdown.since(), [
    'problem room-fenced',
    'stack usr_a',
    'stack usr_b',
    'stack usr_c',
    'status open',
    `lease released ${ROOM}`,
    'shutdown resolved',
  ]);
});

it('releases a lease that expires during the drain only after a freed seat is written (NEGATIVE CONTROL)', {
  timeout: 10_000,
}, async () => {
  const hold = held();
  const probe = harness({ holdUnseat: hold });
  const room = await seatEveryone(probe.registry);
  await room.table.stand(PLAYERS[2]);
  await flush();

  const shutdown = shutDown(probe);
  await flush();
  await expireTheLease(probe, shutdown);

  hold.resolve();
  await shutdown.done;
  await flush();
  assert.deepEqual(shutdown.since(), [
    'problem room-fenced',
    `unseat ${PLAYERS[2]}`,
    `lease released ${ROOM}`,
    'shutdown resolved',
  ]);
});
