import assert from 'node:assert/strict';
import { it, type Mock, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { API_PATHS, type RoomSummary, WS_PROTOCOL_VERSION, type WsServerMessage } from '@prl/contracts';
import type { RawSocketHandlers } from '../src/lib/table-socket.ts';
import type { UseLiveTableOptions, useLiveTable as useLiveTableType } from '../src/lib/use-live-table.ts';
import { ClientHooks, importWithClientHooks, stubBrowserGlobal } from './client-hooks.ts';
import { json, withStubbedFetch } from './page-render.ts';

const { useLiveTable } = await importWithClientHooks<{ useLiveTable: typeof useLiveTableType }>(
  '../src/lib/use-live-table.ts',
);
const { FLOP_DECISION_VIEW: decision } = await import('../src/fixtures/table.ts');
const reader = { id: 'fixture-user', displayName: 'Reader' };
const room: RoomSummary = {
  id: decision.roomId,
  name: 'Practice table',
  ownerUserId: reader.id,
  maxSeats: 6,
  smallBlind: 5,
  bigBlind: 10,
  ante: 0,
  startingStack: 1000,
  actionTimeoutSeconds: 60,
  status: 'open',
  visibility: 'invite_only',
  members: [],
  createdAt: '2026-01-01T00:00:00Z',
};

async function connect(t: TestContext) {
  stubBrowserGlobal(t, 'window', { sessionStorage: { getItem: () => room.id } });
  const hooks = new ClientHooks();
  t.after(() => hooks.unmount());
  let transport: RawSocketHandlers | undefined;
  let nextTimer: (() => void) | undefined;
  const sent: string[] = [];
  const options: UseLiveTableOptions = {
    url: 'ws://example.test/api/v1/ws',
    socketFactory: (_url, handlers) => {
      transport = handlers;
      return {
        send: (data) => {
          sent.push(JSON.parse(data).type as string);
        },
        close: () => undefined,
      };
    },
    scheduler: {
      now: () => 1000,
      delay: (_ms, run) => {
        nextTimer = run;
        return () => undefined;
      },
    },
  };
  const draw = () => {
    const live = hooks.render(() => useLiveTable(options));
    hooks.commit();
    return live;
  };
  await withStubbedFetch(
    ({ url }) => {
      if (url.endsWith(API_PATHS.session())) return json(200, { user: reader, csrfToken: 'token' });
      assert.ok(url.endsWith(API_PATHS.rooms()), url);
      return json(200, { rooms: [room] });
    },
    async () => {
      draw();
      await setImmediate();
      draw();
    },
  );

  const receive = (frame: WsServerMessage) => {
    assert.ok(transport, 'the remembered room must open a socket');
    transport.onMessage(JSON.stringify(frame));
  };
  const welcome = () => {
    assert.ok(transport);
    transport.onOpen();
    receive({
      type: 'welcome',
      clientNonce: 'fixture',
      protocolVersion: WS_PROTOCOL_VERSION,
      userId: reader.id,
      seat: decision.viewerSeat,
      room,
      serverTimeMs: 1000,
    });
  };
  welcome();
  return {
    draw,
    receive,
    requests: () => sent.filter((type) => type === 'requestCoach').length,
    show: (view: typeof decision) => {
      receive({ type: 'state', room, view, deadlineMs: null, serverTimeMs: 1000, revision: 1 });
      return draw();
    },
    reconnect: () => {
      assert.ok(transport);
      transport.onClose(1006, 'socket lost', false);
      assert.ok(nextTimer);
      nextTimer();
      welcome();
      return draw();
    },
  };
}

it('refuses a manual Coach request while another seat acts', async (t) => {
  const table = await connect(t);
  const live = table.show({
    ...decision,
    toAct: 3,
    legalActions: [],
    seats: decision.seats.map((seat) => ({ ...seat, isToAct: seat.seat === 3 })),
  });
  assert.equal(live.table.view?.toAct, 3, 'the waiting snapshot must reach the reducer');
  live.askCoach();
  assert.equal(table.requests(), 0);
});

it('refuses a manual Coach request while the first analysis is in flight', async (t) => {
  const table = await connect(t);
  table.show(decision);
  const live = table.draw();
  assert.ok(live.table.coachRequest);
  assert.equal(table.requests(), 1);
  live.askCoach();
  assert.equal(table.requests(), 1);
});

it('holds automatic and manual Coach requests until a replayed decision settles', async (t) => {
  const table = await connect(t);
  table.show(decision);
  const playing = table.draw();
  assert.ok(playing.table.coachRequest);
  playing.act({ type: 'fold' });
  const pending = table.draw().table.pending;
  assert.ok(pending);
  const ask = playing.askCoach as Mock<() => void>;
  const beforeReconnect = ask.mock.callCount();
  const reconnected = table.reconnect();
  assert.equal(reconnected.table.coachRequest, null);
  assert.equal(reconnected.isMyTurn, true);
  assert.deepEqual(reconnected.table.pending, pending);
  assert.equal(
    ask.mock.callCount(),
    beforeReconnect,
    'the automatic effect tried again while the decision was pending',
  );
  reconnected.askCoach();
  assert.equal(table.requests(), 1, 'a manual request bypassed the pending decision');

  table.receive({
    type: 'error',
    requestId: pending.requestId,
    error: {
      code: 'hand_not_active',
      message: 'That hand is no longer in progress.',
      requestId: pending.requestId,
    },
  });
  assert.equal(table.draw().table.pending, null);
  assert.equal(table.requests(), 2, 'automatic analysis did not resume when the pending decision cleared');
});
