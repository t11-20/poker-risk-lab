/**
 * "Start a new match" and "Start a fresh table" sit the reader and deal, as "Deal me in" does, through
 * the hook's own effects. A double press opens one table, and a refused start leaves a press that works.
 */

import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  API_PATHS,
  type RoomMember,
  type RoomSummary,
  WS_PROTOCOL_VERSION,
  type WsServerMessage,
} from '@prl/contracts';
import type { RawSocketHandlers } from '../src/lib/table-socket.ts';
import type { UseLiveTableOptions, useLiveTable as useLiveTableType } from '../src/lib/use-live-table.ts';
import { ClientHooks, importWithClientHooks, stubBrowserGlobal } from './client-hooks.ts';
import { type FetchCall, json, withStubbedFetch } from './page-render.ts';

const { useLiveTable } = await importWithClientHooks<{ useLiveTable: typeof useLiveTableType }>(
  '../src/lib/use-live-table.ts',
);

const reader = { id: 'user-reader', displayName: 'Reader', kind: 'guest', units: 0 };

function member(userId: string, seat: number | null, isBot: boolean, stack = 1000): RoomMember {
  const bot = isBot
    ? { botProfile: 'nit', botDifficulty: 'realistic' as const }
    : { botProfile: null, botDifficulty: null };
  return {
    userId,
    displayName: userId,
    seat,
    stack,
    isBot,
    ...bot,
    connected: true,
    awaitingBigBlind: false,
  };
}

function botTable(id: string, readerSeat: number | null, botStack = 1000): RoomSummary {
  return {
    id,
    name: 'Bot table',
    ownerUserId: reader.id,
    maxSeats: 6,
    smallBlind: 5,
    bigBlind: 10,
    ante: 0,
    startingStack: 1000,
    actionTimeoutSeconds: 60,
    status: 'open',
    visibility: 'invite_only',
    members: [
      member(reader.id, readerSeat, false),
      ...[1, 2, 3, 4, 5].map((seat) => member(`bot-${String(seat)}`, seat, true, botStack)),
    ],
    createdAt: '2026-01-01T00:00:00Z',
  };
}

const LEGEND = { profileId: 'nit', difficulty: 'realistic' } as const;

function legendTable(id: string, readerSeat: number | null): RoomSummary {
  return {
    ...botTable(id, readerSeat),
    name: 'Legends match',
    maxSeats: 2,
    members: [member(reader.id, readerSeat, false), member('bot-1', 1, true)],
  };
}

const busy = (): Response =>
  json(503, { error: { code: 'service_unavailable', message: 'The server is busy.', requestId: 'r' } });

function mount(t: TestContext, legendMatch?: typeof LEGEND) {
  const stored = new Map<string, string>();
  stubBrowserGlobal(t, 'window', {
    sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
  const hooks = new ClientHooks();
  t.after(() => hooks.unmount());
  let transport: RawSocketHandlers | undefined;
  const sent: string[] = [];
  const options: UseLiveTableOptions = {
    url: 'ws://example.test/api/v1/ws',
    socketFactory: (_url, handlers) => {
      transport = handlers;
      return { send: (data) => sent.push(JSON.parse(data).type as string), close: () => undefined };
    },
    scheduler: { now: () => 1000, delay: () => () => undefined },
    ...(legendMatch === undefined ? {} : { legendMatch }),
  };
  const draw = () => {
    const live = hooks.render(() => useLiveTable(options));
    hooks.commit();
    return live;
  };
  const settle = async () => {
    for (let i = 0; i < 10; i += 1) await setImmediate();
  };
  const receive = (frame: WsServerMessage) => {
    assert.ok(transport, 'the new room must open a socket');
    transport.onMessage(JSON.stringify(frame));
  };
  return { draw, settle, receive, sent, open: () => transport?.onOpen() };
}

function network(createRoom: () => Response, rooms: () => readonly RoomSummary[] = () => []) {
  return (call: FetchCall): Response => {
    if (call.url.endsWith(API_PATHS.session())) {
      return json(200, { user: reader, csrfToken: 'token', protocolVersion: 1, oidcEnabled: false });
    }
    if (call.url.endsWith(API_PATHS.rooms()) && call.method === 'POST') return createRoom();
    if (call.url.endsWith(API_PATHS.legendMatches())) return createRoom();
    if (call.url.endsWith(API_PATHS.rooms())) return json(200, { rooms: rooms() });
    return json(404, { error: { code: 'not_found', message: call.url, requestId: 'r' } });
  };
}

const welcome = (room: RoomSummary): WsServerMessage =>
  ({
    type: 'welcome',
    clientNonce: 'n',
    protocolVersion: WS_PROTOCOL_VERSION,
    userId: reader.id,
    seat: null,
    room,
    serverTimeMs: 1000,
  }) as unknown as WsServerMessage;

const state = (room: RoomSummary, revision: number): WsServerMessage =>
  ({
    type: 'state',
    view: null,
    room,
    deadlineMs: null,
    serverTimeMs: 1000,
    revision,
  }) as unknown as WsServerMessage;

const creates = (calls: readonly FetchCall[]): number =>
  calls.filter(
    (call) =>
      call.method === 'POST' &&
      (call.url.endsWith(API_PATHS.rooms()) || call.url.endsWith(API_PATHS.legendMatches())),
  ).length;

/** Opens the socket on the new room and plays the frames that seat the reader. */
function seatAndDeal(table: ReturnType<typeof mount>, room: (seat: number | null) => RoomSummary): void {
  table.open();
  table.receive(welcome(room(null)));
  table.draw();
  table.receive(state(room(null), 1));
  table.draw();
  table.draw();
  table.receive(state(room(0), 2));
  table.draw();
  table.draw();
}

describe('a fresh table is one press, like "Deal me in"', () => {
  it('opens one table for a double press, then sits and deals without another press', async (t) => {
    const table = mount(t);
    await withStubbedFetch(
      network(() => json(201, { room: botTable('room-new', null), inviteCode: 'ABCD-EFGH-JKMN-PQRS' })),
      async (calls) => {
        table.draw();
        await table.settle();
        const live = table.draw();
        // The same render twice, as a second click in one tick sees it.
        live.startFreshTable();
        live.startFreshTable();
        await table.settle();
        assert.equal(creates(calls), 1, 'a double press must not open two tables');
        assert.equal(table.draw().phase, 'ready');
      },
    );

    table.open();
    table.receive(welcome(botTable('room-new', null)));
    table.draw();
    table.receive(state(botTable('room-new', null), 1));
    table.draw();
    table.draw();
    assert.deepEqual(
      table.sent.filter((type) => type !== 'hello'),
      ['sit'],
      'the seat is taken for the reader',
    );
    table.receive(state(botTable('room-new', 0), 2));
    table.draw();
    table.draw();
    assert.deepEqual(
      table.sent.filter((type) => type !== 'hello'),
      ['sit', 'startHand'],
      'the first hand is dealt for the reader',
    );
  });

  it('is not stopped by a refusal the finished table left on screen', async (t) => {
    const table = mount(t);
    let serial = 0;
    await withStubbedFetch(
      network(() => {
        serial += 1;
        return json(201, { room: botTable(`room-${String(serial)}`, null), inviteCode: null });
      }),
      async () => {
        table.draw();
        await table.settle();
        table.draw().startFreshTable();
        await table.settle();
        table.draw();
        table.open();
        table.receive(welcome(botTable('room-1', 0)));
        table.receive({
          type: 'error',
          requestId: 'deal-1',
          error: { code: 'not_enough_players', message: 'Nobody else has units.', requestId: 'r' },
        } as unknown as WsServerMessage);
        assert.notEqual(table.draw().table.notice, null, 'the old table shows a refusal');

        table.sent.length = 0;
        table.draw().startFreshTable();
        table.draw();
        await table.settle();
        table.draw();
      },
    );
    table.open();
    table.receive(welcome(botTable('room-2', null)));
    table.receive(state(botTable('room-2', null), 1));
    table.draw();
    table.draw();
    assert.ok(table.sent.includes('sit'), 'the new table must still be sat at');
  });

  it('shows the refusal after a busy server and lets the reader press again', async (t) => {
    const table = mount(t);
    let refuse = true;
    await withStubbedFetch(
      network(() => (refuse ? busy() : json(201, { room: botTable('room-new', null), inviteCode: null }))),
      async (calls) => {
        table.draw();
        await table.settle();
        table.draw().startFreshTable();
        await table.settle();
        const failed = table.draw();
        assert.equal(failed.phase, 'failed');
        assert.notEqual(failed.setupError, null, 'the normal error is shown');
        assert.equal(failed.dealingIn, false, 'nothing waits to sit at a table that does not exist');

        refuse = false;
        table.draw().startFreshTable();
        await table.settle();
        assert.equal(creates(calls), 2, 'the second press must reach the server');
        assert.equal(table.draw().phase, 'ready');
      },
    );
  });
  it('starts a new Legends match and deals it in one press', async (t) => {
    const table = mount(t, LEGEND);
    let created = false;
    await withStubbedFetch(
      network(
        () => {
          created = true;
          return json(201, { roomId: 'match-new', seats: [] });
        },
        () => (created ? [legendTable('match-new', null)] : []),
      ),
      async (calls) => {
        table.draw();
        await table.settle();
        table.draw().startFreshTable();
        await table.settle();
        assert.equal(creates(calls), 1);
        assert.ok(
          calls.some((call) => call.url.endsWith(API_PATHS.legendMatches())),
          'a match, not a table',
        );
        assert.equal(table.draw().phase, 'ready');
      },
    );
    seatAndDeal(table, (seat) => legendTable('match-new', seat));
    assert.deepEqual(
      table.sent.filter((type) => type !== 'hello'),
      ['sit', 'startHand'],
    );
  });

  it('retries a failed fresh start as fresh, without asking about the finished table', async (t) => {
    const table = mount(t);
    let refuse = true;
    const finished = botTable('room-finished', 0, 0);
    await withStubbedFetch(
      network(
        () => (refuse ? busy() : json(201, { room: botTable('room-new', null), inviteCode: null })),
        () => [finished],
      ),
      async (calls) => {
        table.draw();
        await table.settle();
        table.draw().startFreshTable();
        await table.settle();
        assert.equal(table.draw().phase, 'failed');

        refuse = false;
        // "Try again" is the button a failed start leaves.
        table.draw().start();
        await table.settle();
        const after = table.draw();
        assert.equal(after.switchWarning, null, 'the finished table is not a table to keep');
        assert.equal(after.phase, 'ready');
        assert.equal(creates(calls), 2);
      },
    );
    seatAndDeal(table, (seat) => botTable('room-new', seat));
    assert.deepEqual(
      table.sent.filter((type) => type !== 'hello'),
      ['sit', 'startHand'],
    );
  });
});
