/**
 * `GET /hands` aggregates `max_pot_after` for the page it returns, except under `pot-high`, which sorts
 * on the aggregate. The orderings are restated here as a player would put them and every page and
 * cursor is compared against that, and `EXPLAIN ANALYZE` shows how many hands the aggregate ran for.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { HandListResponse, HandSort } from '@prl/contracts';
import { HAND_SORTS } from '@prl/contracts';
import type { FastifyInstance } from 'fastify';
import { closeDatabase, configureDatabase, getSql } from '../src/db.ts';
import { newHandId, newRoomId, newUserId } from '../src/repositories/ids.ts';
import { decodeCursor, encodeCursor, handListStatement } from '../src/routes/hands.ts';
import { persistHand } from './helpers/hand-rows.ts';
import {
  accountFor,
  announceSkipUnlessDatabase,
  buildHandsApp,
  DB_SKIP_REASON,
  deleteFixtures,
  insertGuest,
  insertHand,
  insertRoom,
  TEST_DATABASE_URL,
  testConfig,
} from './helpers/hands-app.ts';

announceSkipUnlessDatabase('the hand list pot aggregate tests');

const HAND_COUNT = 45;
/** A hand with no actions reports its result pots instead, so its fallback must reach the page too. */
const resultPots = new Map<string, number>();
const PAGE = 10;

interface Planned {
  readonly id: string;
  readonly handNumber: number;
  readonly room: 0 | 1;
  /** `YYYY-MM-DDTHH:MM:SS.ffffffZ`, so string order is time order. */
  readonly key: string;
  readonly net: number | null;
  readonly pot: number | null;
}

/** Periods 5 and 7 make net and pot ties that only `started_at` breaks, and the two orderings disagree. */
const NETS: readonly (number | null)[] = [-100, 0, 50, null, 250];
const POTS: readonly (number | null)[] = [220, 100, null, 400, 220, 900, 100];

/** Three hands share each millisecond, so their order is decided by microseconds. */
function keyOf(index: number): string {
  const second = Math.floor(index / 3);
  const clock = `${String(Math.floor(second / 60)).padStart(2, '0')}:${String(second % 60).padStart(2, '0')}`;
  return `2026-09-01T10:${clock}.000${(index % 3) + 1}00Z`;
}

type Comparator = (a: Planned, b: Planned) => number;

const newestFirst: Comparator = (a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0);
const oldestFirst: Comparator = (a, b) => -newestFirst(a, b);

/** Bigger (or smaller) first, a missing value after every present one, then the tiebreak. */
function byValue(value: (p: Planned) => number | null, biggestFirst: boolean, tie: Comparator): Comparator {
  return (a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null && y === null) return tie(a, b);
    if (x === null) return 1;
    if (y === null) return -1;
    if (x !== y) return biggestFirst ? y - x : x - y;
    return tie(a, b);
  };
}

const ORACLE: Readonly<
  Record<HandSort, { readonly order: Comparator; readonly key: (p: Planned) => number | null }>
> = {
  recent: { order: newestFirst, key: () => null },
  oldest: { order: oldestFirst, key: () => null },
  'net-high': { order: byValue((p) => p.net, true, newestFirst), key: (p) => p.net },
  'net-low': { order: byValue((p) => p.net, false, oldestFirst), key: (p) => p.net },
  'pot-high': { order: byValue((p) => p.pot, true, newestFirst), key: (p) => p.pot },
};

function cursorAfter(sort: HandSort, last: Planned): string {
  return encodeCursor({
    handId: last.id,
    startedAtKey: last.key,
    ...(sort === 'recent' ? {} : { sort, sortValue: ORACLE[sort].key(last) }),
  });
}

interface Fixtures {
  readonly app: FastifyInstance;
  readonly cookie: string;
  readonly userId: string;
  readonly roomIds: readonly [string, string];
  readonly plan: readonly Planned[];
}

let fixtures: Fixtures | null = null;
const created: { readonly roomIds: string[]; readonly userIds: string[] } = { roomIds: [], userIds: [] };

before(async () => {
  if (TEST_DATABASE_URL === undefined) return;
  const config = testConfig();
  const sql = configureDatabase(config);

  const userId = newUserId();
  const botId = newUserId();
  const roomIds = [newRoomId(), newRoomId()] as const;
  created.userIds.push(userId, botId);
  created.roomIds.push(...roomIds);
  await insertGuest(sql, userId, 'Pager');
  await insertGuest(sql, botId, 'Rock');
  for (const roomId of roomIds) await insertRoom(sql, roomId, userId);

  const plan: Planned[] = [];
  for (let index = 0; index < HAND_COUNT; index += 1) {
    const planned: Planned = {
      id: newHandId(),
      handNumber: index + 1,
      room: (index % 2) as 0 | 1,
      key: keyOf(index),
      net: NETS[index % NETS.length] ?? null,
      pot: POTS[index % POTS.length] ?? null,
    };
    plan.push(planned);
    const played = persistHand({
      handId: planned.id,
      roomId: roomIds[planned.room],
      handNumber: planned.handNumber,
      seats: [
        { seat: 0, userId, displayName: 'Pager', stack: 200 },
        { seat: 1, userId: botId, displayName: 'Rock', stack: 200, isBot: true },
      ],
      holeCards: { 0: 'AhKs', 1: '7c2d' },
      // Two actions, so the smallest `pot_after` is not the largest.
      steps: [
        { seat: 0, action: { type: 'raise', to: 10 } },
        { seat: 1, action: { type: 'fold' } },
      ],
      startedAt: new Date(planned.key),
    });
    const pots = played.state.result?.pots ?? [];
    resultPots.set(
      planned.id,
      pots.reduce((total, entry) => total + entry.amount, 0),
    );
    const pot = planned.pot;
    await insertHand(sql, {
      ...played,
      seats: played.seats.map((seat) => (seat.seat === 0 ? { ...seat, net_result: planned.net } : seat)),
      actions:
        pot === null
          ? []
          : played.actions.map((action, i) =>
              i === played.actions.length - 1 ? { ...action, pot_after: pot } : action,
            ),
    });
    // A Date parameter would truncate the microseconds the seams depend on.
    await sql`update prl.hands set started_at = ${planned.key}::text::timestamptz where id = ${planned.id}`;
  }

  const token = 'pager-token-for-the-pot-aggregate-tests';
  const harness = await buildHandsApp({ config, accounts: new Map([[token, accountFor(userId, 'Pager')]]) });
  fixtures = { app: harness.app, cookie: harness.cookieFor(token), userId, roomIds, plan };
});

after(async () => {
  if (TEST_DATABASE_URL === undefined) return;
  await deleteFixtures(getSql(), created.roomIds, created.userIds);
  await fixtures?.app.close();
  await closeDatabase(1_000);
});

function live(): Fixtures {
  assert.ok(fixtures !== null, 'the database fixtures were not created');
  return fixtures;
}

async function list(query: string): Promise<HandListResponse> {
  const context = live();
  const response = await context.app.inject({
    method: 'GET',
    url: `/api/v1/hands?${query}`,
    headers: { cookie: context.cookie },
  });
  assert.equal(response.statusCode, 200, response.payload.slice(0, 200));
  return response.json<HandListResponse>();
}

describe('GET /hands pages every ordering exactly as the rule states it', { skip: DB_SKIP_REASON }, () => {
  for (const sort of HAND_SORTS) {
    for (const room of [null, 1] as const) {
      it(`pages ${sort}${room === null ? '' : ' within one room'}, rows and cursors`, async () => {
        const context = live();
        const expected = context.plan
          .filter((p) => room === null || p.room === room)
          .sort(ORACLE[sort].order);
        const roomQuery = room === null ? '' : `&roomId=${context.roomIds[room]}`;
        let cursor: string | null = null;
        let pages = 0;
        for (let offset = 0; offset < expected.length; offset += PAGE) {
          const cursorQuery = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
          const body: HandListResponse = await list(`sort=${sort}&limit=${PAGE}${roomQuery}${cursorQuery}`);
          const want = expected.slice(offset, offset + PAGE);
          assert.deepEqual(
            body.hands.map((h) => [h.id, h.handNumber, h.heroNet]),
            want.map((p) => [p.id, p.handNumber, p.net]),
            `${sort} page ${pages + 1}`,
          );
          for (const [index, planned] of want.entries()) {
            const pot = planned.pot ?? resultPots.get(planned.id);
            assert.equal(body.hands[index]?.potTotal, pot, `${sort} ${planned.id} pot`);
          }
          const last = want[want.length - 1];
          const more = offset + PAGE < expected.length;
          assert.equal(body.nextCursor, more && last !== undefined ? cursorAfter(sort, last) : null);
          cursor = body.nextCursor;
          pages += 1;
        }
        assert.equal(cursor, null, 'paging did not terminate');
        assert.ok(pages >= 3, `only ${pages} pages, so fewer than two seams were crossed`);
      });
    }
  }
});

interface PlanNode {
  readonly 'Node Type': string;
  readonly 'Relation Name'?: string;
  readonly 'Actual Loops'?: number;
  readonly Plans?: readonly PlanNode[];
}

function scansHandActions(node: PlanNode): boolean {
  return node['Relation Name'] === 'hand_actions' || (node.Plans ?? []).some(scansHandActions);
}

/** Every `Aggregate` over `hand_actions`, as the number of times it ran. */
function potAggregateLoops(node: PlanNode): number[] {
  const own = node['Node Type'] === 'Aggregate' && scansHandActions(node) ? [node['Actual Loops'] ?? 0] : [];
  return [...own, ...(node.Plans ?? []).flatMap(potAggregateLoops)];
}

async function explainList(sort: HandSort, cursor: string | null): Promise<PlanNode> {
  const context = live();
  const sql = getSql();
  const statement = handListStatement(sql, {
    userId: context.userId,
    roomId: null,
    cursor: cursor === null ? null : decodeCursor(cursor),
    sort,
    limit: PAGE,
  });
  const rows = await sql<{ 'QUERY PLAN': readonly { Plan: PlanNode }[] }[]>`
    explain (analyze, format json) ${statement}
  `;
  const plan = rows[0]?.['QUERY PLAN'][0]?.Plan;
  assert.ok(plan !== undefined, 'EXPLAIN returned no plan');
  return plan;
}

describe('GET /hands aggregates the pot for the page, not the history', { skip: DB_SKIP_REASON }, () => {
  for (const sort of HAND_SORTS.filter((s) => s !== 'pot-high')) {
    it(`${sort} runs the pot aggregate at most limit + 1 times, on the first page and the next`, async () => {
      const first = await list(`sort=${sort}&limit=${PAGE}`);
      for (const cursor of [null, first.nextCursor]) {
        const plan = await explainList(sort, cursor);
        const loops = potAggregateLoops(plan);
        assert.equal(loops.length, 1, `one pot aggregate in the plan, found ${loops.length}`);
        const [ran = 0] = loops;
        assert.ok(ran > 0, 'the aggregate never ran, so the plan was not measured');
        assert.ok(ran <= PAGE + 1, `${sort} ran the pot aggregate ${ran} times for a page of ${PAGE}`);
      }
    });
  }

  it('pot-high still aggregates every hand, which is what the loop count is told apart from', async () => {
    assert.deepEqual(potAggregateLoops(await explainList('pot-high', null)), [HAND_COUNT]);
  });
});
