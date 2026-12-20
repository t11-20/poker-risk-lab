/**
 * Bots are never topped up, so once the reader wins every bot's last unit the server refuses any deal
 * (`LiveTable.startHand`: "a hand needs two seats with chips"). Nothing may offer that deal, and the
 * table must say who won and what to do next. Read off the roster the server sends, as `outOfUnits` is.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RoomMember, RoomSummary, WsServerMessage } from '@prl/contracts';
import { canDealNext, type DealNextInput, tableOverOf } from '../src/lib/deal-next.ts';
import { chooseRoom } from '../src/lib/table-rooms.ts';
import { dealInStep, EMPTY_TABLE_STATE, tableReducer } from '../src/lib/use-live-table.ts';

const ME = 'usr_reader';

function member(userId: string, seat: number | null, stack: number, isBot = userId !== ME): RoomMember {
  return {
    userId,
    displayName: isBot ? `Bot ${userId}` : userId,
    seat,
    stack,
    isBot,
    botProfile: isBot ? 'tight-aggressive' : null,
    botDifficulty: isBot ? 'educational' : null,
    connected: true,
    awaitingBigBlind: false,
  };
}

function room(members: readonly RoomMember[], extra: Partial<RoomSummary> = {}): RoomSummary {
  return {
    id: 'room_bots',
    name: 'Bot table',
    ownerUserId: ME,
    maxSeats: 6,
    smallBlind: 5,
    bigBlind: 10,
    ante: 0,
    startingStack: 1000,
    actionTimeoutSeconds: 60,
    status: 'open',
    visibility: 'invite_only',
    members,
    createdAt: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

const BOTS = (stack: number): RoomMember[] => [1, 2, 3, 4, 5].map((seat) => member(`b${seat}`, seat, stack));
const BUSTED_TABLE = room([member(ME, 0, 6000), ...BOTS(0)]);
const LIVE_TABLE = room([member(ME, 0, 2000), ...BOTS(0).slice(1), member('b1', 1, 4000)]);
const WON_MATCH = room([member(ME, 0, 2000), member('b1', 1, 0)], { id: 'room_match', maxSeats: 2 });

const between = (summary: RoomSummary, seat: number | null = 0) => ({
  room: summary,
  userId: ME,
  seat,
  betweenHands: true,
});

describe('who is left to play, read off the roster', () => {
  it('says the reader won when every other seat is a bot with no units', () => {
    assert.deepEqual(tableOverOf(between(WON_MATCH)), { kind: 'won', opponents: ['Bot b1'] });
    assert.equal(tableOverOf(between(BUSTED_TABLE))?.kind, 'won');
  });

  it('says nothing while one bot still has units', () => {
    assert.equal(tableOverOf(between(LIVE_TABLE)), null);
  });

  it('never calls a person at 0 beaten, because a units reset puts them back', () => {
    const friend = room([member(ME, 0, 2000), member('friend', 1, 0, false)]);
    assert.deepEqual(tableOverOf(between(friend)), { kind: 'alone' });
    assert.deepEqual(tableOverOf(between(room([member(ME, 0, 1000)]))), { kind: 'alone' });
  });

  it('reads nothing mid-hand, where an all-in seat shows 0 behind, or for a reader not seated', () => {
    assert.equal(tableOverOf({ ...between(WON_MATCH), betweenHands: false }), null);
    assert.equal(tableOverOf(between(WON_MATCH, null)), null);
    assert.equal(tableOverOf(between({ ...WON_MATCH, status: 'playing' })), null);
  });
});

const SEATED: DealNextInput = {
  live: true,
  dealingIn: false,
  seated: true,
  betweenHands: true,
  outOfUnits: false,
  tableOver: null,
};

describe('no control offers a deal the server would refuse', () => {
  it('offers no deal once nobody else has units', () => {
    assert.equal(canDealNext(SEATED), true);
    assert.equal(canDealNext({ ...SEATED, tableOver: { kind: 'won', opponents: ['Bot b1'] } }), false);
    assert.equal(canDealNext({ ...SEATED, tableOver: { kind: 'alone' } }), false);
  });

  it('sends no deal for "Deal me in" at a table whose bots are out of units', () => {
    const frame = {
      type: 'state',
      view: null,
      room: WON_MATCH,
      deadlineMs: null,
      serverTimeMs: 0,
      revision: 1,
    } as unknown as WsServerMessage;
    const welcomed = tableReducer(EMPTY_TABLE_STATE, {
      kind: 'frame',
      frame: {
        type: 'welcome',
        protocolVersion: 1,
        clientNonce: 'n',
        userId: ME,
        room: WON_MATCH,
        seat: 0,
        serverTimeMs: 0,
      } as unknown as WsServerMessage,
    });
    const table = tableReducer(welcomed, { kind: 'frame', frame });
    assert.equal(table.seat, 0, 'the fixture must seat the reader, or this tests nothing');
    assert.equal(table.betweenHands, true);
    const step = dealInStep('wantSeat', { live: true, table, readerSeat: 0 });
    assert.equal(step.send, null, 'a deal was sent to a table the server must refuse');
  });

  it('does not reuse a bot table whose bots are all out of units', () => {
    assert.equal(chooseRoom([BUSTED_TABLE], ME, null), null);
    assert.equal(chooseRoom([BUSTED_TABLE], ME, BUSTED_TABLE.id), null);
    assert.equal(chooseRoom([LIVE_TABLE], ME, null)?.id, LIVE_TABLE.id);
    // Mid-hand the roster shows an all-in bot at 0, and that hand still has to be played out.
    const playing = { ...BUSTED_TABLE, status: 'playing' as const };
    assert.equal(chooseRoom([playing], ME, null)?.id, BUSTED_TABLE.id);
  });
});
