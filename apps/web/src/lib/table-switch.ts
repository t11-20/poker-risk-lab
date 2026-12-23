/**
 * The practice table a press would close. A learner holds one at a time, and each keeps its own units,
 * so starting a bot table or a Legends match closes the other (`RoomRegistry.retirePracticeTables`).
 */

import type { CreateRoomRequest, RoomSummary } from '@prl/contracts';
import {
  BOT_TABLE_REQUEST,
  botsOutOfUnits,
  chooseRoom,
  isRunningMatch,
  type LegendMatch,
  runningLegendMatchOf,
} from './table-rooms.ts';

export type PracticeTableKind = 'botTable' | 'legendMatch';

export type PracticeTableInPlay = {
  readonly roomId: string;
  /** Null while the reader stands, because a live table reports 0 for a member with no seat. */
  readonly stack: number | null;
} & (
  | { readonly kind: 'botTable' }
  /** Null when the match cannot be named, so there is no page to go back to. */
  | { readonly kind: 'legendMatch'; readonly match: LegendMatch | null }
);

/** `POST /rooms` replaces a practice table only when its bots fill every chair but the owner's. */
export function createsPracticeTable(request: CreateRoomRequest): boolean {
  const bots = (request.bots ?? []).reduce((total, entry) => total + entry.count, 0);
  return bots > 0 && bots + 1 === request.maxSeats;
}

/**
 * The server's rule, clause for clause. Null when the press reuses a room, since a reuse creates
 * nothing and so closes nothing. The kind is read from the width, as `chooseRoom` reads it.
 */
export function practiceTableToRetire(
  rooms: readonly RoomSummary[],
  userId: string,
  reused: RoomSummary | null,
): PracticeTableInPlay | null {
  if (reused !== null) return null;
  for (const room of rooms) {
    if (room.ownerUserId !== userId || room.status === 'closed') continue;
    const bots = room.members.filter((member) => member.isBot).length;
    const anotherPerson = room.members.some((member) => !member.isBot && member.userId !== userId);
    if (anotherPerson || bots === 0 || room.maxSeats !== bots + 1) continue;
    const reader = room.members.find((member) => member.userId === userId);
    const lostMatch =
      room.maxSeats === 2 && room.status !== 'playing' && reader?.seat != null && reader.stack <= 0;
    // A won table never deals again, and a lost match's page already calls it over. With nobody seated
    // the server is still restoring the seats, so their zero stacks say nothing.
    const seated = room.members.some((member) => member.seat !== null);
    if (seated && (lostMatch || botsOutOfUnits(room, userId))) continue;
    const stack = reader === undefined || reader.seat === null ? null : reader.stack;
    return room.maxSeats === BOT_TABLE_REQUEST.maxSeats
      ? { roomId: room.id, kind: 'botTable', stack }
      : { roomId: room.id, kind: 'legendMatch', stack, match: runningLegendMatchOf(room, userId) };
  }
  return null;
}

/**
 * The room "Deal me in" reuses here, and the table it would close. The page load and the press both
 * read it, so the warning on arrival is the one the press would give.
 */
export function tablesAPressMeets(
  rooms: readonly RoomSummary[],
  userId: string,
  legendMatch: LegendMatch | undefined,
  rememberedId: string | null,
): { readonly reused: RoomSummary | null; readonly closes: PracticeTableInPlay | null } {
  // A Legends page reuses only its own match, and only while it can still deal.
  const reused =
    legendMatch === undefined
      ? chooseRoom(rooms, userId, rememberedId)
      : (rooms.find((room) => isRunningMatch(room, userId, legendMatch)) ?? null);
  return { reused, closes: practiceTableToRetire(rooms, userId, reused) };
}

/**
 * A match that cannot be named has no page to go back to, so its button only closes the warning and
 * must not promise to keep anything.
 */
export function keepLabel(other: PracticeTableInPlay, starting: PracticeTableKind): string {
  if (other.kind === 'botTable') return 'Stay at my bot table';
  if (other.match === null) return 'Not now';
  return starting === 'legendMatch' ? 'Keep my other Legends match' : 'Keep my Legends match';
}
