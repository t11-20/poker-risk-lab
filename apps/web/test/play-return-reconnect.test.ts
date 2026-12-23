/**
 * Coming back to `/play` puts the reader back at the table they were at, and never makes one. The
 * page-load check runs without a press, so the guards are what it must NOT do: no write, no guest
 * minted, no room created, no other room chosen, and on a first visit only the reads that can say a
 * table is waiting. The hook's wiring and the panel's sentence are read from source, because there is
 * no renderer here (ADR 0008).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import type { RoomMember, RoomSummary } from '@prl/contracts';
import {
  type ResumeDependencies,
  readSession,
  resumableRoom,
  type TableSession,
  tableOnPageLoad,
} from '../src/lib/table-rooms.ts';

const READER = 'usr_reader';

function member(userId: string, seat: number | null, isBot: boolean): RoomMember {
  return {
    userId,
    displayName: userId,
    seat,
    stack: 1_000,
    isBot,
    botProfile: isBot ? 'calling-station' : null,
    botDifficulty: isBot ? 'realistic' : null,
    connected: true,
    awaitingBigBlind: false,
  };
}

function room(id: string, overrides: Partial<RoomSummary> = {}): RoomSummary {
  return {
    id,
    name: 'Practice table',
    ownerUserId: READER,
    maxSeats: 6,
    smallBlind: 5,
    bigBlind: 10,
    ante: 0,
    startingStack: 1_000,
    actionTimeoutSeconds: 60,
    status: 'open',
    visibility: 'invite_only',
    members: [member(READER, 0, false), member('bot_1', 1, true)],
    ...overrides,
  } as RoomSummary;
}

const SESSION: TableSession = {
  user: {
    id: READER,
    kind: 'guest',
    displayName: 'Guest 12D91B',
    units: 1_000,
    createdAt: '2026-11-12T00:00:00Z',
  },
  csrfToken: 'token-abc',
};

/** The network, counted. Only reads are offered, so a resume that wanted to create could not. */
function network(session: TableSession | null, rooms: readonly RoomSummary[]) {
  const calls: string[] = [];
  const dependencies: ResumeDependencies = {
    readSession: () => {
      calls.push('readSession');
      return Promise.resolve(session);
    },
    listRooms: () => {
      calls.push('listRooms');
      return Promise.resolve(rooms);
    },
  };
  return { calls, dependencies };
}

const signal = new AbortController().signal;

/** The table a `/play` load puts the reader back at, or null. */
async function resume(rememberedId: string | null, dependencies: ResumeDependencies) {
  const loaded = await tableOnPageLoad(rememberedId, signal, undefined, dependencies);
  return loaded?.kind === 'resumed' ? loaded : null;
}

async function waits(dependencies: ResumeDependencies): Promise<boolean> {
  return (await tableOnPageLoad(null, signal, undefined, dependencies))?.kind === 'waiting';
}

describe('the waiting table in a fresh tab', () => {
  it('reports an owned bot table and only reads the session and room list', async () => {
    const { calls, dependencies } = network(SESSION, [room('mine')]);
    assert.equal(await waits(dependencies), true);
    assert.deepEqual(calls, ['readSession', 'listRooms']);
  });

  it('leaves the new-visitor copy for a missing session, a closed room or a Legends match', async () => {
    const visitor = network(null, [room('mine')]);
    assert.equal(await waits(visitor.dependencies), false);
    assert.deepEqual(visitor.calls, ['readSession']);
    const other = network(SESSION, [room('closed', { status: 'closed' }), room('match', { maxSeats: 2 })]);
    assert.equal(await waits(other.dependencies), false);
  });
});

describe('what a page load asks before any press', () => {
  const MATCH = { profileId: 'phil', difficulty: 'educational' } as const;

  it('says a fresh /play tab’s table is waiting, from reads alone', async () => {
    const { calls, dependencies } = network(SESSION, [room('mine')]);
    assert.deepEqual(await tableOnPageLoad(null, signal, undefined, dependencies), { kind: 'waiting' });
    assert.deepEqual(calls, ['readSession', 'listRooms']);
  });

  it('greets a first visit as one, after a single session read', async () => {
    const { calls, dependencies } = network(null, [room('mine')]);
    assert.equal(await tableOnPageLoad(null, signal, undefined, dependencies), null);
    assert.deepEqual(calls, ['readSession']);
  });

  it('asks nothing on a fresh Legends tab, whose "Deal me in" is not the bot table', async () => {
    const { calls, dependencies } = network(SESSION, [room('mine')]);
    assert.equal(await tableOnPageLoad(null, signal, MATCH, dependencies), null);
    assert.deepEqual(calls, []);
  });

  it('resumes the remembered room, and says when it has gone', async () => {
    const listed = network(SESSION, [room('room_mine')]);
    const resumed = await tableOnPageLoad('room_mine', signal, undefined, listed.dependencies);
    assert.ok(resumed?.kind === 'resumed');
    assert.equal(resumed.room.id, 'room_mine');
    const gone = network(SESSION, [room('room_spare')]);
    assert.deepEqual(await tableOnPageLoad('room_mine', signal, undefined, gone.dependencies), {
      kind: 'gone',
      held: { userId: READER, rooms: [room('room_spare')] },
    });
  });
});

describe('the table a returning reader is put back at', () => {
  it('is the room the tab remembers, while the server still lists it (REGRESSION)', async () => {
    const { calls, dependencies } = network(SESSION, [room('room_other'), room('room_mine')]);
    const resumed = await resume('room_mine', dependencies);
    assert.equal(resumed?.room.id, 'room_mine');
    assert.equal(resumed?.session.user.id, READER);
    assert.deepEqual(calls, ['readSession', 'listRooms']);
  });

  it('includes a room reached by invite code, which the reader sits at but does not own', () => {
    const joined = room('room_friend', {
      ownerUserId: 'usr_friend',
      members: [member('usr_friend', 0, false), member(READER, 1, false)],
    });
    assert.equal(resumableRoom([joined], 'room_friend')?.id, 'room_friend');
  });

  it('resumes nothing when the tab remembers no room', async () => {
    const { dependencies } = network(SESSION, [room('room_mine')]);
    assert.equal(await resume(null, dependencies), null, 'a tab with no room was put back at one');
  });

  it('stops at a missing session rather than minting one', async () => {
    const { calls, dependencies } = network(null, [room('room_mine')]);
    assert.equal(await resume('room_mine', dependencies), null);
    assert.deepEqual(calls, ['readSession']);
  });

  it('chooses no other room when the remembered one has gone', async () => {
    // `chooseRoom` would take `room_spare`, right for "Deal me in" but not when THAT table was asked for.
    const { dependencies } = network(SESSION, [room('room_spare')]);
    assert.equal(await resume('room_mine', dependencies), null);
  });

  it('does not reopen a closed room, or a legend match the tab also remembers', () => {
    assert.equal(resumableRoom([room('room_mine', { status: 'closed' })], 'room_mine'), null);
    assert.equal(resumableRoom([room('room_legend', { maxSeats: 2 })], 'room_legend'), null);
    assert.equal(resumableRoom([room('room_mine')], null), null);
  });
});

describe('readSession', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function stubSession(user: unknown): { method: string; url: string }[] {
    const calls: { method: string; url: string }[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      calls.push({ method: init?.method ?? 'GET', url: String(input) });
      const body = JSON.stringify({ user, csrfToken: 'token-abc', protocolVersion: 1, oidcEnabled: false });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
      );
    }) as typeof fetch;
    return calls;
  }

  it('answers null for a browser with no user, and posts nothing to get one', async () => {
    const calls = stubSession(null);
    assert.equal(await readSession(), null);
    assert.equal(calls.length, 1, 'one read, and no `POST /auth/guest` after it');
    assert.equal(calls[0]?.method, 'GET');
    assert.match(calls[0]?.url ?? '', /\/auth\/session$/u);
  });

  it('answers the session that exists', async () => {
    stubSession(SESSION.user);
    assert.equal((await readSession())?.user.id, READER);
  });
});

describe('the page that does the reconnecting', () => {
  const hook = readFileSync(new URL('../src/lib/use-live-table.ts', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../src/app/play/LiveTable.tsx', import.meta.url), 'utf8');

  const effect = (() => {
    const start = hook.indexOf('tableOnPageLoad(remembered');
    assert.ok(start > 0, 'useLiveTable no longer reconnects on load through tableOnPageLoad');
    const open = hook.lastIndexOf('useEffect(', start);
    const close = hook.indexOf('}, [legendMatch]);', start);
    assert.ok(open > 0 && close > start, 'the reconnect effect has moved; this assertion needs updating');
    return hook.slice(open, close);
  })();

  it('reconnects from an effect that can neither mint a session, make a room, nor deal', () => {
    const makesOne = ['ensureSession', 'signIn', 'createRoom', 'createLegendMatch', 'openPracticeRoom'];
    for (const forbidden of makesOne) {
      assert.ok(!effect.includes(forbidden), `the page-load reconnect calls ${forbidden}`);
    }
    assert.ok(!/setDealIn\(/u.test(effect), 'being reconnected is not being dealt in');
    assert.match(
      effect,
      /tableOnPageLoad\(remembered, controller\.signal, legendMatch\)/u,
      'a Legends page resumes only its own match',
    );
    assert.match(
      effect,
      /const remembered = rememberedRoom\(\);\s*const controller = new AbortController\(\);[\s\S]*?const loaded = await tableOnPageLoad\(remembered, controller\.signal, legendMatch\);\s*if \(controller\.signal\.aborted \|\| loaded === null\) return;\s*if \(loaded\.kind === 'waiting'\) \{\s*setWaitingTable\(true\);\s*return;/u,
      'a fresh tab no longer says the reader’s table is waiting',
    );
    assert.match(
      effect,
      /if \(legendMatch === undefined\) rememberRoom\(null\);/u,
      'a Legends page keeps the bot table /play resumes',
    );
  });

  it('forgets the waiting table once the reader presses anything that prepares one', () => {
    const start = hook.indexOf('const prepare = useCallback(');
    const end = hook.indexOf('const controller = new AbortController();', start);
    assert.ok(start > 0 && end > start, 'prepare has moved; this assertion needs updating');
    assert.match(hook.slice(start, end), /setWaitingTable\(false\);/u, 'a failed press still says it waits');
  });

  it('no longer tells a returning reader that "Deal me in" creates a room (REGRESSION)', () => {
    const start = panel.indexOf('function statusSentence');
    const end = panel.indexOf('\n}\n', start);
    assert.ok(start >= 0 && end > start, 'statusSentence has moved; this assertion needs updating');
    const sentence = panel.slice(start, end);
    assert.doesNotMatch(panel, /creates a guest session/u);
    assert.match(sentence, /return BOT_TABLE_IDLE;/u);
    assert.match(
      panel,
      new RegExp(
        'Press “Deal me in” to sit at your bot table\\. No sign-up needed\\. ' +
          'A new table starts with 1,000 units\\.',
        'u',
      ),
    );
    assert.match(sentence, /live\.resuming/u, 'and it says so while it reconnects');
  });
});
