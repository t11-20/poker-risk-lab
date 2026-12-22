/**
 * "Start a new match" and "Start a fresh table" sit the reader and deal, as "Deal me in" does, through
 * the hook's own effects. A double press opens one table, and a refused start leaves a press that works.
 */

import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { API_PATHS, type RoomSummary, WS_PROTOCOL_VERSION, type WsServerMessage } from '@prl/contracts';
import type { RawSocketHandlers } from '../src/lib/table-socket.ts';
import type { UseLiveTableOptions, useLiveTable as useLiveTableType } from '../src/lib/use-live-table.ts';
import { ClientHooks, importWithClientHooks, stubBrowserGlobal } from './client-hooks.ts';
import { type FetchCall, json, withStubbedFetch } from './page-render.ts';

const { useLiveTable } = await importWithClientHooks<{ useLiveTable: typeof useLiveTableType }>(
  '../src/lib/use-live-table.ts',
);

const reader = { id: 'user-reader', displayName: 'Reader', kind: 'guest', units: 0 };

function member(userId: string, seat: number | null, isBot: boolean) {
  const bot = isBot ? { botProfile: 'nit', botDifficulty: null } : { botProfile: null, botDifficulty: null };
  return {
    userId,
    displayName: userId,
    seat,
    stack: 1000,
    isBot,
    ...bot,
    connected: true,
    awaitingBigBlind: false,
  };
}

function botTable(id: string, readerSeat: number | null): RoomSummary {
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
      ...[1, 2, 3, 4, 5].map((seat) => member(`bot-${String(seat)}`, seat, true)),
    ],
    createdAt: '2026-01-01T00:00:00Z',
  };
}

const busy = (): Response =>
  json(503, { error: { code: 'service_unavailable', message: 'The server is busy.', requestId: 'r' } });

function mount(t: TestContext) {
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

function network(createRoom: () => Response) {
  return (call: FetchCall): Response => {
    if (call.url.endsWith(API_PATHS.session())) {
      return json(200, { user: reader, csrfToken: 'token', protocolVersion: 1, oidcEnabled: false });
    }
    if (call.url.endsWith(API_PATHS.rooms()) && call.method === 'POST') return createRoom();
    if (call.url.endsWith(API_PATHS.rooms())) return json(200, { rooms: [] });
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
  calls.filter((call) => call.method === 'POST' && call.url.endsWith(API_PATHS.rooms())).length;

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
});
