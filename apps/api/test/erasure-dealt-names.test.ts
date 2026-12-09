/**
 * A finished hand stays on the wire until the next deal and carries the names it was dealt with. An
 * erased account's chosen name must leave every frame at the erasure, including frames to a socket that
 * joins afterwards, while the other dealt names stay. Driven through `evictErasedUser` and the router.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSecureRandom } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { DatabaseHandle } from '../src/db.ts';
import { type LiveRoom, RoomRegistry } from '../src/rooms/registry.ts';
import { createManualClock } from '../src/rooms/timers.ts';
import { compileFrameValidator } from '../src/ws/hub.ts';
import { type SocketSink, WsRouter } from '../src/ws/router.ts';
import { seatingOnlyStore } from './helpers/live-room.ts';

const ROOM = 'room_erased_names';
// Distinct from the user ids, which stay on the wire, and from each other as substrings.
const PLAYERS = [
  { userId: 'usr_ada', name: 'Adaline Quill' },
  { userId: 'usr_bo', name: 'Bodhi Marsh' },
  { userId: 'usr_cy', name: 'Cyrus Vane' },
] as const;
const ERASED = PLAYERS[0];
const NEWCOMER = { userId: 'usr_di', name: 'Dimitri Holt' } as const;

interface Socket {
  readonly userId: string;
  readonly frames: string[];
}

interface Harness {
  readonly app: FastifyInstance;
  readonly registry: RoomRegistry;
  readonly router: WsRouter;
  readonly room: LiveRoom;
}

async function harness(): Promise<Harness> {
  const app = await buildApp({
    config: loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:5432/unused',
      PUBLIC_WEB_ORIGIN: 'http://localhost:3000',
      SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
    }),
    database: { ping: () => Promise.resolve({ ok: true }), close: () => Promise.resolve() } as DatabaseHandle,
  });
  // Fastify builds `validatorCompiler`, which the frame validator needs, only for an app with a schema route.
  app.get(
    '/api/v1/test-frame-schema',
    { schema: { querystring: { type: 'object', additionalProperties: false, properties: {} } } },
    async () => ({ ok: true }),
  );
  await app.ready();
  const clock = createManualClock();
  let hands = 0;
  const registry = new RoomRegistry({
    clock,
    random: createSecureRandom(),
    store: seatingOnlyStore(),
    onProblem: () => undefined,
    nextHandId: () => {
      hands += 1;
      return `hand_en${hands}`;
    },
  });
  const room = await registry.open({
    record: {
      id: ROOM,
      name: 'Erased names',
      ownerUserId: 'usr_owner',
      config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 4, actionTimeoutSeconds: 30 },
      startingStack: 1_000,
      createdAt: '2026-08-17T12:00:00.000Z',
      closed: false,
    },
  });
  for (const [seat, player] of PLAYERS.entries()) {
    room.addMember({ userId: player.userId, displayName: player.name, isBot: false, botProfile: null });
    await room.table.sit({ userId: player.userId, displayName: player.name, seat, stack: 1_000 });
  }
  const router = new WsRouter({
    registry,
    clock,
    validate: compileFrameValidator(app),
    config: app.appConfig,
    nextRequestId: () => 'req-fixed',
  });
  return { app, registry, router, room };
}

function connect(test: Harness, userId: string, name: string): Socket {
  const frames: string[] = [];
  const sink: SocketSink = { send: (text) => frames.push(text), close: () => undefined };
  const connection = test.router.open(sink, { userId, displayName: name, sessionId: `ses_${userId}` });
  test.router.handleFrame(
    connection,
    JSON.stringify({ type: 'hello', protocolVersion: 1, roomId: ROOM, clientNonce: `nonce-${userId}` }),
  );
  return { userId, frames };
}

/** The hello reply and table broadcasts land a few turns after the call that causes them. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function foldToTheEnd(room: LiveRoom): Promise<void> {
  for (let guard = 0; guard < 10; guard += 1) {
    const view = room.table.viewFor(NEWCOMER.userId);
    assert.ok(view !== null, 'no hand was dealt');
    if (view.street === 'complete') return;
    const actor = view.seats.find((seat) => seat.seat === view.toAct)?.playerId;
    assert.ok(actor !== undefined, 'nobody is to act in a live hand');
    await room.table.submitAction(actor, {
      action: { type: 'fold' },
      actionId: `act-en-${guard}`,
      expectedSequence: view.actionSequence,
    });
  }
  assert.fail('the hand never completed');
}

interface SeatName {
  readonly seat: number;
  readonly playerId: string;
  readonly displayName?: string;
}

function lastStateSeats(socket: Socket, from: number): readonly SeatName[] {
  const states = socket.frames
    .slice(from)
    .map((text) => JSON.parse(text) as { type: string; view?: { street: string; seats: SeatName[] } | null })
    .filter((frame) => frame.type === 'state');
  const view = states.at(-1)?.view;
  assert.ok(view !== undefined && view !== null, `${socket.userId} got no state frame with a view`);
  assert.equal(view.street, 'complete', 'the retained finished hand is the one on the wire');
  return view.seats;
}

function isPlayerLeft(text: string): boolean {
  const frame = JSON.parse(text) as { type: string; event?: { kind: string } };
  return frame.type === 'event' && frame.event?.kind === 'playerLeft';
}

/** Deals, settles, erases, then a newcomer joins the room and sits in the erased chair. */
async function eraseAfterTheHand(leftFirst: boolean): Promise<void> {
  const test = await harness();
  const sockets = PLAYERS.map((player) => connect(test, player.userId, player.name));
  await test.room.table.startHand();
  await foldToTheEnd(test.room);
  await settle();
  if (leftFirst) {
    // As `leaveRoom` does, so the eviction finds them in no room and no chair.
    test.room.beginRoomExit(ERASED.userId);
    await test.room.table.stand(ERASED.userId);
    assert.equal(test.room.member(ERASED.userId), null);
    await settle();
  }
  const before = sockets[1];
  assert.ok(before !== undefined);
  // Positive control: the name was on the wire, so its absence below is the erasure's doing.
  assert.equal(lastStateSeats(before, 0)[0]?.displayName, ERASED.name);

  const marks = sockets.map((socket) => socket.frames.length);
  await test.registry.evictErasedUser(ERASED.userId);
  test.room.addMember({
    userId: NEWCOMER.userId,
    displayName: NEWCOMER.name,
    isBot: false,
    botProfile: null,
  });
  const newcomer = connect(test, NEWCOMER.userId, NEWCOMER.name);
  await settle();
  await test.room.table.sit({ userId: NEWCOMER.userId, displayName: NEWCOMER.name, seat: 0, stack: 1_000 });
  await settle();

  const after = [
    ...sockets.map((socket, index) => ({ socket, from: marks[index] ?? 0 })),
    { socket: newcomer, from: 0 },
  ];
  let scanned = 0;
  for (const { socket, from } of after) {
    for (const text of socket.frames.slice(from)) {
      // The eviction's own departure notice to members already present predates the retained-hand names.
      if (socket !== newcomer && isPlayerLeft(text)) continue;
      scanned += 1;
      assert.equal(text.includes(ERASED.name), false, `a frame to ${socket.userId} names the erased learner`);
    }
  }
  assert.ok(scanned > 0, 'no frame was sent after the erasure');
  for (const { socket, from } of after.slice(1)) {
    const seats = lastStateSeats(socket, from);
    assert.deepEqual(
      seats.map(({ playerId, displayName }) => [playerId, displayName]),
      [
        [ERASED.userId, 'Seat 1'],
        [PLAYERS[1].userId, PLAYERS[1].name],
        [PLAYERS[2].userId, PLAYERS[2].name],
      ],
    );
  }
  // The live Coach reads the same map and labels a missing name by its seat.
  assert.deepEqual([...test.room.table.dealtNames().values()], [PLAYERS[1].name, PLAYERS[2].name]);
  test.router.closeAll();
  test.registry.closeAll();
  await test.app.close();
}

describe('an erased learner in a retained finished hand', () => {
  it('is no longer named once erased while seated', async () => {
    await eraseAfterTheHand(false);
  });

  it('is no longer named once erased after leaving the room', async () => {
    await eraseAfterTheHand(true);
  });
});
