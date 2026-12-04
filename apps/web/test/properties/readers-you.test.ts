/**
 * Property P14: the live table says "you" only about the seat the reader was dealt, never because a
 * sentence opens on the reader's display name. Rosters are drawn from names that repeat and contain each
 * other; the oracle knows which seat each server sentence is about and never reads a name.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WsServerMessage } from '@prl/contracts';
import { EMPTY_TABLE_STATE, type TableState, tableReducer } from '../../src/lib/use-live-table.ts';

const ME = 'usr_reader';
const NAMES = ['Alex', 'Alex', 'Dr. Alex', 'Alex Kim', 'Sam', 'Sam'] as const;
const CASES = 3000;
const SEED_FIRST = 51001;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const below = (next: () => number, bound: number): number => Math.floor(next() * bound);

interface Member {
  readonly userId: string;
  readonly displayName: string;
  readonly seat: number | null;
}

interface Drawn {
  readonly members: readonly Member[];
  /** Who was dealt into the hand, which can differ from the roster's chairs. */
  readonly dealt: readonly { readonly seat: number; readonly playerId: string }[];
  /** The seat the reader was dealt, or null for a spectator. */
  readonly readerSeat: number | null;
  /** The seat the event is about, and the server's sentence about it. */
  readonly subject: number;
  readonly event: Record<string, unknown>;
}

/**
 * Three readers: one dealt in; a spectator; and a latecomer who took seat 0 after it was dealt to somebody
 * else. The first two are sometimes narrated their own name worn by a player who has left the roster.
 */
function draw(seed: number): Drawn {
  const next = mulberry32(seed);
  const count = 2 + below(next, 4);
  const mode = below(next, 5) === 0 ? 'spectator' : below(next, 4) === 0 ? 'latecomer' : 'seated';
  const members: Member[] = [];
  for (let index = 0; index < count; index += 1) {
    const reader = index === 0;
    members.push({
      userId: reader ? ME : `usr_${index}`,
      displayName: NAMES[below(next, NAMES.length)] as string,
      seat: reader && mode === 'spectator' ? null : index,
    });
  }
  const dealt = members.flatMap((member) =>
    member.seat === null ? [] : [{ seat: member.seat, playerId: member.userId }],
  );
  if (mode === 'latecomer') dealt[0] = { seat: 0, playerId: 'usr_dealt_before' };
  const readerSeat = mode === 'seated' ? 0 : null;
  const readerName = members[0]?.displayName ?? '';
  // A player dealt in who has since left the roster can wear the reader's name.
  const departed = mode === 'seated' && below(next, 4) === 0;
  if (departed) dealt.push({ seat: count, playerId: 'usr_departed' });
  const ghost = (mode === 'spectator' && below(next, 3) === 0) || departed;
  const subject = departed ? count : ghost ? 9 : (dealt[below(next, dealt.length)]?.seat ?? 0);
  const name = ghost
    ? readerName
    : mode === 'latecomer' && subject === 0
      ? readerName
      : (members.find((member) => member.seat === subject)?.displayName ?? '');
  const kind = ghost ? 1 + below(next, 2) : below(next, 3);
  const event =
    kind === 0
      ? { kind: 'action', seat: subject, description: `${name} folds`, wasAutomatic: false }
      : kind === 1
        ? { kind: 'forcedBets', detail: `${name} posts the big blind, 10.` }
        : { kind: 'handComplete', summaries: [`${name} wins 30 from the pot.`] };
  return { members, dealt, readerSeat, subject, event };
}

function afterEvent(drawn: Drawn): TableState {
  const room = {
    id: 'room-1',
    name: 'Friends',
    maxSeats: 6,
    actionTimeoutSeconds: 60,
    members: drawn.members.map((member) => ({ ...member, stack: 1000, isBot: false })),
  };
  const seats = drawn.dealt.map((seat) => ({ ...seat, isSelf: seat.playerId === ME }));
  const view = {
    handId: 'hand-1',
    street: 'preflop',
    actionSequence: 1,
    viewerSeat: drawn.readerSeat,
    toAct: null,
    legalActions: [],
    seats,
  };
  const frames: unknown[] = [
    { type: 'welcome', userId: ME, room, seat: drawn.members[0]?.seat ?? null, serverTimeMs: 0 },
    { type: 'state', view, room, deadlineMs: null, serverTimeMs: 0, revision: 1 },
    { type: 'event', event: drawn.event, serverTimeMs: 0 },
  ];
  return frames.reduce<TableState>(
    (state, frame) => tableReducer(state, { kind: 'frame', frame: frame as WsServerMessage }),
    EMPTY_TABLE_STATE,
  );
}

test(`P14: "you" is said only about the reader's dealt seat, whatever the names (property-tested, ${CASES} rosters, seeds ${SEED_FIRST}..)`, () => {
  const reach = {
    ownAction: 0,
    sameNameOther: 0,
    spectatorNamed: 0,
    leftPlayerNamed: 0,
    latecomerChair: 0,
    containedName: 0,
    seatlessYou: 0,
  };
  for (let seed = SEED_FIRST; seed < SEED_FIRST + CASES; seed += 1) {
    const drawn = draw(seed);
    const state = afterEvent(drawn);
    const heard = [state.announcement, ...(state.summary ?? [])].join(' ');
    const saidYou = /(?:^|\. )You\b/u.test(heard);
    const mine = drawn.readerSeat !== null && drawn.subject === drawn.readerSeat;
    const context = `seed ${seed}: ${JSON.stringify(drawn)} heard ${JSON.stringify(heard)}`;
    if (!mine) assert.ok(!saidYou, `"you" about somebody else; ${context}`);
    if (mine && drawn.event.kind === 'action') {
      assert.ok(saidYou, `the reader's own action not in the second person; ${context}`);
      reach.ownAction += 1;
    }
    const readerName = drawn.members[0]?.displayName ?? '';
    const subjectName = drawn.members.find((member) => member.seat === drawn.subject)?.displayName ?? '';
    if (!drawn.members.some((member) => member.seat === drawn.subject)) reach.leftPlayerNamed += 1;
    if (drawn.readerSeat === null && drawn.members[0]?.seat === 0 && drawn.subject === 0)
      reach.latecomerChair += 1;
    if (!mine && subjectName === readerName) reach.sameNameOther += 1;
    if (drawn.readerSeat === null && subjectName === readerName) reach.spectatorNamed += 1;
    if (!mine && subjectName !== readerName && subjectName.includes(readerName)) reach.containedName += 1;
    if (mine && drawn.event.kind !== 'action' && saidYou) reach.seatlessYou += 1;
  }
  const floors = {
    ownAction: 100,
    sameNameOther: 350,
    spectatorNamed: 150,
    leftPlayerNamed: 300,
    latecomerChair: 70,
    containedName: 100,
    seatlessYou: 60,
  };
  for (const [form, floor] of Object.entries(floors)) {
    const reached = reach[form as keyof typeof reach];
    assert.ok(reached >= floor, `${form}: ${reached} cases, floor ${floor}; ${JSON.stringify(reach)}`);
  }
});
