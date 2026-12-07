/**
 * The archive as production binds it, `postgresArchive(getSql)`: the deadline-bound pool, not a
 * transaction. A second connection holds a row lock the archive's second write needs, so the low
 * statement_timeout cancels that write after the first has run. Whatever was written before it must
 * not outlive it.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { COMMITMENT_VERSION, type HandResult, parseCard } from '@prl/poker-engine';
import { closeDatabase, configureDatabase, getSql, type Sql } from '../src/db.ts';
import { abandonInterruptedHands } from '../src/repositories/hands.ts';
import { newHandId, newRoomId, newUserId } from '../src/repositories/ids.ts';
import { type HandArchive, postgresArchive } from '../src/rooms/registry.ts';
import type { ArchivedDeal } from '../src/rooms/table.ts';
import { testClientFor } from './helpers/database.ts';
import {
  announceSkipUnlessDatabase,
  DB_SKIP_REASON,
  deleteFixtures,
  insertGuest,
  insertRoom,
  TEST_DATABASE_URL,
  testConfig,
} from './helpers/hands-app.ts';

announceSkipUnlessDatabase('the hand archive under a statement timeout');

/**
 * Low enough to fire quickly behind a held lock, so only the archive runs under it. Fixtures, reads and
 * teardown use `holderClient`'s default, so a slow box cannot fail them for the wrong reason.
 */
const STATEMENT_TIMEOUT_MS = '300';
const ROOT = 'c'.repeat(64);

let archive: HandArchive | null = null;
let pool: Sql | null = null;
let holderClient: Sql | null = null;
const created: { readonly roomIds: string[]; readonly userIds: string[] } = { roomIds: [], userIds: [] };

before(() => {
  if (TEST_DATABASE_URL === undefined) return;
  configureDatabase(testConfig({ DATABASE_STATEMENT_TIMEOUT_MS: STATEMENT_TIMEOUT_MS }));
  archive = postgresArchive(getSql);
  pool = getSql();
  holderClient = testClientFor(TEST_DATABASE_URL);
});

after(async () => {
  if (holderClient !== null) await deleteFixtures(holderClient, created.roomIds, created.userIds);
  await holderClient?.end({ timeout: 5 });
  await closeDatabase(5_000);
});

/** `sql` reads and writes fixtures, and `underLock` holds its lock on a connection reserved from it. */
function ready(): { archive: HandArchive; pool: Sql; sql: Sql } {
  assert.ok(archive !== null && pool !== null && holderClient !== null, 'before() configured the database');
  return { archive, pool, sql: holderClient };
}

interface Table {
  readonly roomId: string;
  readonly heroId: string;
  readonly villainId: string;
  readonly deal: ArchivedDeal;
}

async function table(sql: Sql): Promise<Table> {
  const heroId = newUserId();
  const villainId = newUserId();
  const roomId = newRoomId();
  created.userIds.push(heroId, villainId);
  created.roomIds.push(roomId);
  await insertGuest(sql, heroId, 'Hero');
  await insertGuest(sql, villainId, 'Villain');
  await insertRoom(sql, roomId, heroId);
  const handId = newHandId();
  const deal: ArchivedDeal = {
    handId,
    roomId,
    handNumber: 1,
    buttonSeat: 0,
    config: { smallBlind: 1, bigBlind: 2, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
    commitmentRoot: ROOT,
    commitmentContext: `prl-deck-v2|${handId}`,
    randomSourceKind: 'csprng',
    seats: [
      {
        seat: 0,
        userId: heroId,
        isBot: false,
        startingStack: 200,
        holeCards: [parseCard('Ah'), parseCard('Kh')],
        status: 'active',
      },
      {
        seat: 1,
        userId: villainId,
        isBot: false,
        startingStack: 200,
        holeCards: [parseCard('7c'), parseCard('2d')],
        status: 'active',
      },
    ],
  };
  return { roomId, heroId, villainId, deal };
}

function foldedOut(handId: string): HandResult {
  return {
    showdowns: [],
    pots: [{ amount: 3, eligibleSeats: [1], capPerSeat: 1, index: 0 }],
    awards: [],
    netBySeat: { 0: -1, 1: 1 },
    endedByFold: true,
    reveal: {
      commitment: {
        algorithm: 'sha256',
        version: COMMITMENT_VERSION,
        root: ROOT,
        context: `prl-deck-v2|${handId}`,
      },
      cards: [],
      complete: false,
    },
  };
}

type Reserved = Awaited<ReturnType<Sql['reserve']>>;

/** Runs `call` while another connection holds `lock`'s rows, and releases them whatever happens. */
async function underLock(
  holder: Sql,
  lock: (tx: Reserved) => Promise<unknown>,
  call: () => Promise<unknown>,
): Promise<string> {
  const reserved = await holder.reserve();
  try {
    await reserved`begin`;
    await lock(reserved);
    return await call().then(
      () => 'resolved',
      (error: unknown) => `rejected ${String((error as { code?: unknown }).code ?? error)}`,
    );
  } finally {
    await reserved`rollback`;
    reserved.release();
  }
}

interface StoredHand {
  readonly completed: boolean;
  readonly seats: number;
  readonly unsettled: number;
}

async function stored(sql: Sql, handId: string): Promise<StoredHand | null> {
  const rows = await sql<StoredHand[]>`
    select h.completed_at is not null as completed,
           (select count(*)::int from prl.hand_seats s where s.hand_id = h.id) as seats,
           (select count(*)::int from prl.hand_seats s where s.hand_id = h.id and s.net_result is null)
             as unsettled
      from prl.hands h
     where h.id = ${handId}
  `;
  return rows[0] ?? null;
}

/** The two rules the archive's readers rely on: no hand missing seats, no settled hand missing a net. */
function assertWhole(hand: StoredHand | null, dealtSeats: number): void {
  if (hand === null) return;
  assert.equal(hand.seats, dealtSeats, `a stored hand has ${hand.seats} of its ${dealtSeats} seats`);
  if (hand.completed) {
    assert.equal(hand.unsettled, 0, `a completed hand has ${hand.unsettled} seat(s) with a NULL net_result`);
  }
}

describe('the hand archive on the pool, cancelled mid-write', { skip: DB_SKIP_REASON }, () => {
  it('handStarted commits the hand with every seat or with none', async () => {
    const { archive, sql } = ready();
    const { deal, villainId } = await table(sql);

    // The seat insert's foreign-key check waits on the villain's row, as behind `enrolments.lockLearner`.
    const outcome = await underLock(
      sql,
      (tx) => tx`select id from prl.users where id = ${villainId} for update`,
      () => archive.handStarted(deal),
    );

    assert.equal(outcome, 'rejected 57014', 'the statement timeout fired');
    const hand = await stored(sql, deal.handId);
    assertWhole(hand, deal.seats.length);
    assert.equal(hand, null, 'the cancelled deal left no hand row');
  });

  it('handCompleted settles every seat or leaves the hand open for the sweep', async () => {
    const { archive, sql } = ready();
    const { deal, roomId } = await table(sql);
    await archive.handStarted(deal);

    const outcome = await underLock(
      sql,
      (tx) => tx`select id from prl.hand_seats where hand_id = ${deal.handId} and seat = 1 for update`,
      () =>
        archive.handCompleted({
          handId: deal.handId,
          board: [],
          result: foldedOut(deal.handId),
          seats: [
            { seat: 0, netResult: -1, status: 'folded', showedDown: false },
            { seat: 1, netResult: 1, status: 'active', showedDown: false },
          ],
        }),
    );

    assert.equal(outcome, 'rejected 57014', 'the statement timeout fired');
    const hand = await stored(sql, deal.handId);
    assertWhole(hand, deal.seats.length);
    assert.deepEqual(hand, { completed: false, seats: 2, unsettled: 2 }, 'the hand is still open');

    const swept = await archive.abandonInterruptedHands(roomId);
    assert.deepEqual(
      swept.map((entry) => entry.handId),
      [deal.handId],
      'the sweep closes the hand the cancelled settlement left open',
    );
    assert.deepEqual(await stored(sql, deal.handId), { completed: true, seats: 2, unsettled: 0 });
  });

  it('abandonInterruptedHands closes hands with their seats or not at all', async () => {
    const { archive, pool, sql } = ready();
    const { deal, roomId } = await table(sql);
    const nextId = newHandId();
    const next: ArchivedDeal = {
      ...deal,
      handId: nextId,
      handNumber: 2,
      commitmentContext: `prl-deck-v2|${nextId}`,
    };
    await archive.handStarted(deal);
    await archive.handStarted(next);

    // The second hand's seat, so the first hand's seats are written before the sweep is cancelled.
    const outcome = await underLock(
      sql,
      (tx) => tx`select id from prl.hand_seats where hand_id = ${next.handId} and seat = 0 for update`,
      () => archive.abandonInterruptedHands(roomId),
    );

    assert.equal(outcome, 'rejected 57014', 'the statement timeout fired');
    for (const hand of [deal, next]) {
      const kept = await stored(sql, hand.handId);
      assertWhole(kept, hand.seats.length);
      assert.deepEqual(
        kept,
        { completed: false, seats: 2, unsettled: 2 },
        `hand ${hand.handNumber} is still open`,
      );
    }

    // Bound directly as well as through the port, so the repository function itself is the subject.
    const swept = await abandonInterruptedHands(pool, roomId);
    assert.equal(swept.length, 2, 'a second sweep, unblocked, closes both');
    for (const hand of [deal, next]) {
      assert.deepEqual(await stored(sql, hand.handId), { completed: true, seats: 2, unsettled: 0 });
    }
  });
});
