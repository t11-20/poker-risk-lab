/**
 * A hand closed by `abandonInterruptedHands` after a restart reads as interrupted everywhere. The row
 * it writes keeps `endedByFold: true` beside an `abandoned` marker and keeps the flop it had dealt, so a
 * reader that trusts `endedByFold` says everybody folded and that no board was dealt.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { HandListResponse, HandReviewResponse } from '@prl/contracts';
import { COMMITMENT_VERSION } from '@prl/poker-engine';
import type { SessionAccount } from '../src/auth/session.ts';
import { closeDatabase, configureDatabase, getSql } from '../src/db.ts';
import { abandonInterruptedHands } from '../src/repositories/hands.ts';
import { newHandId, newRoomId, newUserId } from '../src/repositories/ids.ts';
import { toHandSummary } from '../src/review/build-review.ts';
import { persistHand } from './helpers/hand-rows.ts';
import {
  accountFor,
  announceSkipUnlessDatabase,
  buildHandsApp,
  DB_SKIP_REASON,
  deleteFixtures,
  errorCodeOf,
  insertGuest,
  insertHand,
  insertRoom,
  TEST_DATABASE_URL,
  testConfig,
} from './helpers/hands-app.ts';

announceSkipUnlessDatabase('the reads of a hand interrupted by a restart');

/** What `abandonInterruptedHands` writes into `prl.hands.result`, key for key. */
const ABANDONED_RESULT = {
  showdowns: [],
  pots: [],
  awards: [],
  netBySeat: {},
  endedByFold: true,
  abandoned: true,
  abandonedReason: 'interrupted-by-restart',
  reveal: {
    commitment: {
      algorithm: 'sha256',
      version: COMMITMENT_VERSION,
      root: '0'.repeat(64),
      context: 'room_interrupted:7:hand_interrupted',
    },
    cards: [],
    complete: false,
  },
};

/** Every key path and the type at it, so the fixture is compared with a stored row by shape. */
function keyShape(value: unknown, path = ''): readonly string[] {
  if (value === null || typeof value !== 'object')
    return [`${path}: ${value === null ? 'null' : typeof value}`];
  if (Array.isArray(value)) return [`${path}: array`];
  return Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([key, child]) => keyShape(child, `${path}.${key}`));
}

describe('toHandSummary on an abandoned result', () => {
  it('reports the hand interrupted, not folded out', () => {
    const summary = toHandSummary({
      hand: {
        id: 'hand_interrupted',
        room_id: 'room_interrupted',
        hand_number: 7,
        board: ['Ah', 'Kd', '2c'],
        result: ABANDONED_RESULT,
        started_at: new Date('2026-12-01T10:00:00Z'),
        completed_at: new Date('2026-12-01T10:05:00Z'),
      },
      heroNet: 0,
      maxPotAfter: 400,
    });
    assert.equal(summary.interrupted, true);
    assert.equal(summary.endedByFold, false, 'nobody folded an interrupted hand out');
  });

  it('leaves an ordinary fold-out alone', () => {
    const summary = toHandSummary({
      hand: {
        id: 'hand_folded',
        room_id: 'room_folded',
        hand_number: 8,
        board: [],
        result: { ...ABANDONED_RESULT, abandoned: undefined, abandonedReason: undefined },
        started_at: new Date('2026-12-01T10:00:00Z'),
        completed_at: new Date('2026-12-01T10:01:00Z'),
      },
      heroNet: -2,
      maxPotAfter: 3,
    });
    assert.equal(summary.endedByFold, true);
    assert.equal('interrupted' in summary, false, 'the flag is absent, not false, on every other hand');
  });
});

interface Fixtures {
  readonly app: Awaited<ReturnType<typeof buildHandsApp>>['app'];
  readonly cookie: string;
  readonly handId: string;
}

let fixtures: Fixtures | null = null;
const created: { readonly roomIds: string[]; readonly userIds: string[] } = { roomIds: [], userIds: [] };

before(async () => {
  if (TEST_DATABASE_URL === undefined) return;
  const config = testConfig();
  const sql = configureDatabase(config);

  const learnerId = newUserId();
  const botId = newUserId();
  const roomId = newRoomId();
  const handId = newHandId();
  created.userIds.push(learnerId, botId);
  created.roomIds.push(roomId);

  await insertGuest(sql, learnerId, 'Learner');
  await insertGuest(sql, botId, 'The Exploiter');
  await insertRoom(sql, roomId, learnerId);
  // A Legend the build can name, so the comparison would otherwise go ahead.
  await sql`
    insert into prl.room_members
           (id, room_id, user_id, seat, stack, is_bot, bot_profile, bot_difficulty, bot_seed)
    values ('mem_interruptedhandbot0001', ${roomId}, ${botId}, 1, 200, true, 'adaptive-exploiter',
            'realistic', 4242)
  `;

  // The flop is dealt and the bot is still to act on an all-in when the server goes away.
  const unfinished = persistHand({
    handId,
    roomId,
    seats: [
      { seat: 0, userId: learnerId, displayName: 'Learner', stack: 200 },
      { seat: 1, userId: botId, displayName: 'The Exploiter', stack: 200, isBot: true },
    ],
    holeCards: { 0: 'AhAs', 1: 'KdKc' },
    board: 'Ac7h2dQs3c',
    steps: [
      { seat: 0, action: { type: 'raise', to: 6 } },
      { seat: 1, action: { type: 'call' } },
      { seat: 1, action: { type: 'bet', to: 10 } },
      { seat: 0, action: { type: 'raise', to: 194 } },
    ],
  });
  assert.equal(unfinished.hand.completed_at, null, 'the fixture hand must still be in play');
  await insertHand(sql, unfinished);
  const closed = await abandonInterruptedHands(sql, roomId);
  assert.deepEqual(
    closed.map((hand) => hand.handId),
    [handId],
  );

  const token = 'learner-token-for-the-interrupted-hand-tests';
  const harness = await buildHandsApp({
    config,
    accounts: new Map<string, SessionAccount>([[token, accountFor(learnerId, 'Learner')]]),
  });
  fixtures = { app: harness.app, cookie: harness.cookieFor(token), handId };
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

async function get(url: string): Promise<{ readonly status: number; readonly payload: string }> {
  const response = await live().app.inject({ method: 'GET', url, headers: { cookie: live().cookie } });
  return { status: response.statusCode, payload: response.payload };
}

describe('a hand closed by a restart', { skip: DB_SKIP_REASON }, () => {
  it('stores the result the unit tests above use, key for key', async () => {
    const [row] = await getSql()<{ result: unknown }[]>`
      select result from prl.hands where id = ${live().handId}
    `;
    assert.deepEqual(keyShape(row?.result), keyShape(ABANDONED_RESULT));
  });

  it('is listed as interrupted, not as folded out', async () => {
    const { status, payload } = await get('/api/v1/hands');
    assert.equal(status, 200, payload);
    const row = (JSON.parse(payload) as HandListResponse).hands.find((hand) => hand.id === live().handId);
    assert.ok(row !== undefined, 'the abandoned hand is in the list');
    assert.deepEqual(row.board, ['Ac', '7h', '2d'], 'the flop it dealt is still on the row');
    assert.equal(row.interrupted, true);
    assert.equal(row.endedByFold, false);
  });

  it('is reviewed as interrupted, and its verification does not deny the board it shows', async () => {
    const { status, payload } = await get(`/api/v1/hands/${live().handId}`);
    assert.equal(status, 200, payload);
    const review = JSON.parse(payload) as HandReviewResponse;
    assert.equal(review.hand.interrupted, true);
    assert.equal(review.hand.endedByFold, false);
    assert.equal(review.hand.board.length, 3);

    const reason = review.verification.reason ?? '';
    assert.match(reason, /interrupted/, reason);
    assert.doesNotMatch(reason, /no board was dealt/, reason);
    assert.doesNotMatch(reason, /nobody showed/, reason);
  });

  it('is refused by the Legends comparison as interrupted', async () => {
    const { status, payload } = await get(`/api/v1/legends/hands/${live().handId}/comparison`);
    assert.equal(status, 409, payload);
    assert.equal(errorCodeOf(payload), 'hand_not_comparable');
    assert.equal(
      (JSON.parse(payload) as { error: { fields?: Record<string, string> } }).error.fields?.hand,
      'hand-interrupted',
    );
  });
});
