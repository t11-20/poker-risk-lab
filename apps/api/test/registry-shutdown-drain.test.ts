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
import { noopArchive, postgresArchive, RoomRegistry, type RoomStore } from '../src/rooms/registry.ts';
import { createManualClock } from '../src/rooms/timers.ts';

const CONFIG: TableConfig = { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 3, actionTimeoutSeconds: 30 };
const PLAYERS = ['usr_a', 'usr_b', 'usr_c'] as const;
const ROOM = 'room_sd01';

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
  readonly leases: { acquired: number; heartbeats: number };
  /** What `server.ts` does once `shutdown()` resolves: every later statement fails. */
  closePool(): void;
}

function harness(options: {
  readonly holdStack?: Held;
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
      stackWrites += 1;
      const user = String(values[2]);
      if (stackWrites === 1 && options.holdStack !== undefined) {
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

  const leases = { acquired: 0, heartbeats: 0 };
  const ownership: RoomOwnership = {
    ownerId: 'api_test_1_aaaaaaaa',
    acquire: (roomId): Promise<RoomLease | null> => {
      leases.acquired += 1;
      return Promise.resolve({ roomId, fence: leases.acquired, acquiredAt: new Date() });
    },
    heartbeat: (roomIds) => {
      leases.heartbeats += 1;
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
        events.push('hand started');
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

function openRequest() {
  return {
    record: {
      id: ROOM,
      name: 'Shutdown probe',
      ownerUserId: PLAYERS[0],
      config: CONFIG,
      startingStack: 1_000,
      createdAt: '2026-08-17T12:00:00.000Z',
      closed: false,
    },
    members: PLAYERS.map((userId) => ({ userId, displayName: userId, isBot: false, botProfile: null })),
  };
}

async function seatEveryone(registry: RoomRegistry) {
  const room = await registry.open(openRequest());
  for (const [seat, userId] of PLAYERS.entries()) {
    await registry.sitAtTable(ROOM, { userId, displayName: userId }, seat);
  }
  return room;
}

/** Plays one hand to the end by folding, so its settlement is queued behind the held write. */
async function foldOutOneHand(room: Awaited<ReturnType<typeof seatEveryone>>): Promise<void> {
  await room.table.startHand();
  for (let step = 0; step < PLAYERS.length; step += 1) {
    const view = room.table.viewFor(PLAYERS[0]);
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
