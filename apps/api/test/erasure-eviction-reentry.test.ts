/**
 * The eviction's second pass must look again at a room its first pass already left: a re-seat or a join
 * that read the roster before the erasure committed can put the learner back during the wait.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RoomMemberRow, RoomRow } from '../src/repositories/rooms.ts';
import { RoomRegistry, type RoomStore, recordFromRow } from '../src/rooms/registry.ts';
import { seatingOnlyStore } from './helpers/live-room.ts';

const ROOM = 'room_reentry';
const ROW: RoomRow = {
  id: ROOM,
  name: 'r',
  owner_user_id: 'usr_owner',
  max_seats: 4,
  small_blind: 5,
  big_blind: 10,
  ante: 0,
  starting_stack: 1_000,
  action_timeout_seconds: 30,
  visibility: 'invite_only',
  status: 'open',
  closed_at: null,
  created_at: new Date('2026-08-17T12:00:00.000Z'),
};

const memberRow = (userId: string, seat: number | null): RoomMemberRow => ({
  id: `mem_${userId}`,
  room_id: ROOM,
  user_id: userId,
  display_name: userId,
  seat,
  stack: 1_000,
  is_bot: false,
  bot_profile: null,
  bot_difficulty: null,
  bot_seed: null,
  joined_at: new Date('2026-08-17T12:00:00.000Z'),
  left_at: null,
});

function gate(): { readonly opened: Promise<void>; readonly release: () => void } {
  let release: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release };
}

describe('an erased learner put back into a room during the eviction wait', () => {
  it('is stood again when a re-seat that read the roster before the erasure seats them', async () => {
    const entitlementRead = gate();
    const reached = gate();
    const store: RoomStore = {
      ...seatingOnlyStore(),
      byId: (id: string) => Promise.resolve(id === ROOM ? ROW : null),
      membersOfRooms: () => Promise.resolve([memberRow('usr_stays', 1), memberRow('usr_ghost', 0)]),
    };
    const registry = new RoomRegistry({
      store,
      onProblem: () => undefined,
      entitlement: {
        entitledToSit: async (userId: string) => {
          if (userId === 'usr_ghost') {
            reached.release();
            await entitlementRead.opened;
          }
          return true;
        },
      },
    });
    const reopening = registry.ensureOpen(ROOM);
    await reached.opened;
    const room = registry.get(ROOM);
    assert.ok(room !== null, 'the room is live while its roster is still being re-seated');
    const evicting = registry.evictErasedUser('usr_ghost');
    entitlementRead.release();
    await evicting;
    await reopening;
    assert.equal(room.table.seatOf('usr_ghost'), null, 'the erased learner kept a live chair');
    registry.closeAll();
  });

  it('is removed again when a join that read the membership before the erasure re-adds them', async () => {
    const slowBuild = gate();
    const store: RoomStore = {
      ...seatingOnlyStore(),
      byId: async (id: string) => {
        await slowBuild.opened;
        return id === 'room_other' ? { ...ROW, id: 'room_other' } : null;
      },
    };
    const registry = new RoomRegistry({ store, onProblem: () => undefined });
    const room = await registry.open({
      record: recordFromRow({ ...ROW, id: 'room_join' }),
      members: [
        { userId: 'usr_stays', displayName: 's', isBot: false, botProfile: null },
        { userId: 'usr_ghost', displayName: 'g', isBot: false, botProfile: null },
      ],
    });
    const unrelated = registry.ensureOpen('room_other');
    const evicting = registry.evictErasedUser('usr_ghost');
    assert.equal(room.member('usr_ghost'), null, 'the first pass did not remove the member');
    room.addMember({ userId: 'usr_ghost', displayName: 'g', isBot: false, botProfile: null });
    slowBuild.release();
    await evicting;
    await unrelated;
    assert.equal(room.member('usr_ghost'), null, 'the erased learner is still on the live roster');
    registry.closeAll();
  });
});
