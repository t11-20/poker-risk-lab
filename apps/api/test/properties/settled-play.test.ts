/**
 * Invariants 20 and 21 after real play. Every table is dealt from one seeded source and every
 * decision, the bots' included, is taken by a seeded policy with the clock stopped, so a case replays
 * from its seed. Each settled stack is checked against the stack the hand's last view showed and against
 * a ledger of what each seat put in, never against the rows that `readUnits` sums or the archive wrote.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Action, createDeterministicRandomForTests, type PlayerView } from '@prl/poker-engine';
import { AppError } from '../../src/errors.ts';
import * as usersRepository from '../../src/repositories/users.ts';
import type { LiveRoom } from '../../src/rooms/registry.ts';
import { LiveTable, type TableNotice } from '../../src/rooms/table.ts';
import { createManualClock } from '../../src/rooms/timers.ts';
import { databaseOptions, drain, type Harness, harness, inRollback } from './rooms-lease-units-harness.ts';

/** SplitMix32, so the policy and the schedule replay from a seed without a dependency. */
function stream(seed: number): { below: (bound: number) => number } {
  let state = seed >>> 0;
  return {
    below(bound: number): number {
      state = (state + 0x9e3779b9) >>> 0;
      let z = state;
      z = Math.imul(z ^ (z >>> 16), 0x21f0aaad) >>> 0;
      z = Math.imul(z ^ (z >>> 15), 0x735a2d97) >>> 0;
      return ((z ^ (z >>> 15)) >>> 0) % bound;
    },
  };
}

const HEADS_UP = {
  name: 'Practice table',
  maxSeats: 2,
  smallBlind: 5,
  bigBlind: 10,
  startingStack: 400,
  actionTimeoutSeconds: 60,
  bots: [{ profile: 'nit', count: 1 }],
} as const;

const THREE_HANDED = {
  ...HEADS_UP,
  maxSeats: 3,
  startingStack: 1_000,
  bots: [{ profile: 'calling-station', count: 2 }],
} as const;

const FRIENDS = {
  name: 'Private table',
  maxSeats: 6,
  smallBlind: 5,
  bigBlind: 10,
  startingStack: 700,
  actionTimeoutSeconds: 60,
} as const;

async function createTable(
  test: Harness,
  token: string,
  body: object,
): Promise<{ id: string; invite: string }> {
  const created = await test.send(token, 'POST', '/api/v1/rooms', body);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const room = Reflect.get(created.body as object, 'room') as object;
  return {
    id: String(Reflect.get(room, 'id')),
    invite: String(Reflect.get(created.body as object, 'inviteCode')),
  };
}

async function attempt(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

function liveRoom(test: Harness, roomId: string): LiveRoom {
  const room = test.registry.get(roomId);
  assert.ok(room !== null, `${roomId} is not live`);
  return room;
}

function anyView(table: LiveTable): PlayerView | null {
  for (const seat of table.snapshot().seats) {
    const view = table.viewFor(seat.userId);
    if (view !== null) return view;
  }
  return null;
}

/** A spread of everything a player may do, weighted toward hands that reach later streets. */
function choose(view: PlayerView, rng: { below: (bound: number) => number }): Action {
  const legal = new Map(view.legalActions.map((entry) => [entry.type, entry]));
  const sized = legal.get('raise') ?? legal.get('bet');
  const roll = rng.below(100);
  if (roll < 10 && legal.has('fold')) return { type: 'fold' };
  if (sized?.minTo !== undefined && sized.maxTo !== undefined && roll >= 64) {
    const type = sized.type as 'bet' | 'raise';
    if (roll < 80) return { type, to: sized.minTo };
    if (roll < 90) return { type, to: sized.minTo + rng.below(sized.maxTo - sized.minTo + 1) };
    return { type, to: sized.maxTo };
  }
  if (legal.has('check')) return { type: 'check' };
  if (legal.has('call')) return { type: 'call' };
  return { type: 'fold' };
}

/** One decision by whoever is to act. Returns false when no hand is waiting on anybody. */
async function step(table: LiveTable, rng: { below: (bound: number) => number }): Promise<boolean> {
  const seen = anyView(table);
  if (seen === null || seen.street === 'complete' || seen.toAct === null) return false;
  const actor = seen.seats.find((seat) => seat.seat === seen.toAct)?.playerId;
  assert.ok(actor !== undefined, 'the seat to act belongs to nobody');
  const own = table.viewFor(actor);
  assert.ok(own !== null);
  await table.submitAction(actor, {
    action: choose(own, rng),
    actionId: `act_${own.handId}_${own.actionSequence}`,
    expectedSequence: own.actionSequence,
  });
  return true;
}

interface Settlement {
  readonly handId: string;
  readonly settled: ReadonlyMap<string, number>;
  /** The hand as it ended, for the ledger: what each dealt seat put in, and whether it still held cards. */
  readonly committed: ReadonlyMap<string, number>;
  readonly live: ReadonlySet<string>;
  /** Each dealt seat's stack in the hand's last view, after the awards and before any write-back. */
  readonly shown: ReadonlyMap<string, number>;
}

/** Counts every completion and settlement a table publishes, by hand, at the notice. */
function recordSettlements(table: LiveTable): {
  readonly completions: Map<string, number>;
  readonly settlements: Settlement[];
  readonly learnerActions: { handId: string; automatic: string | null; type: string }[];
  readonly stop: () => void;
  learner: string;
} {
  const completions = new Map<string, number>();
  const settlements: Settlement[] = [];
  const learnerActions: { handId: string; automatic: string | null; type: string }[] = [];
  const record = {
    completions,
    settlements,
    learnerActions,
    learner: '',
    stop: (): void => undefined,
  };
  const lastView = new Map<string, PlayerView>();
  record.stop = table.subscribe((notice: TableNotice) => {
    const view = anyView(table);
    if (view !== null && notice.handId !== null) lastView.set(notice.handId, view);
    if (notice.handId !== null) {
      for (const action of notice.loggedActions) {
        const seat = lastView.get(notice.handId)?.seats.find((entry) => entry.seat === action.seat);
        if (seat?.playerId === record.learner) {
          learnerActions.push({
            handId: notice.handId,
            automatic: action.wasAutomatic ? action.automaticReason : null,
            type: action.action.type,
          });
        }
      }
    }
    if (notice.handCompleted && notice.handId !== null) {
      completions.set(notice.handId, (completions.get(notice.handId) ?? 0) + 1);
    }
    if (notice.settledStacks !== null && notice.handId !== null) {
      const ended = lastView.get(notice.handId);
      assert.ok(ended !== undefined, 'a hand settled that no view ever showed');
      assert.equal(ended.street, 'complete', `${notice.handId}: the last view is of a hand still running`);
      settlements.push({
        handId: notice.handId,
        settled: new Map(notice.settledStacks.map((entry) => [entry.userId, entry.stack])),
        committed: new Map(ended.seats.map((seat) => [seat.playerId, seat.committedTotal])),
        live: new Set(
          ended.seats
            .filter((seat) => seat.status === 'active' || seat.status === 'allIn')
            .map((seat) => seat.playerId),
        ),
        shown: new Map(ended.seats.map((seat) => [seat.playerId, seat.stack])),
      });
    }
  });
  return record;
}

/**
 * The chips each seat should leave with, from what it brought and put in. Nobody still holding cards
 * can win a chip that no such seat matched, so it goes back and a seat pays at most the largest live
 * commitment. Exact for a seat without cards and an uncontested winner; at a contested showdown only
 * the survivors' total is known here, because who wins a pot is invariants 1 to 4, so each survivor is
 * held to the stack the hand's last view showed it with.
 */
function ledgerProblems(
  start: ReadonlyMap<string, number>,
  hand: Settlement,
  restacked: ReadonlyMap<string, number> = new Map(),
): string[] {
  const problems: string[] = [];
  const holding = [...hand.live];
  const matched = Math.max(0, ...holding.map((user) => hand.committed.get(user) ?? 0));
  const paidBy = (user: string): number => Math.min(hand.committed.get(user) ?? 0, matched);
  const pot = [...hand.committed.keys()].reduce((sum, user) => sum + paidBy(user), 0);
  let survivors = 0;
  let totalKnown = true;
  for (const [user, before] of start) {
    const after = hand.settled.get(user);
    const paid = paidBy(user);
    if (after === undefined) {
      problems.push(`${user} is missing from the settlement`);
      continue;
    }
    // A units reset during the hand replaces whatever the hand left this seat with.
    const reset = restacked.get(user);
    if (reset !== undefined) {
      if (after !== reset) problems.push(`${user} was reset to ${reset} and settled on ${after}`);
      if (holding.includes(user) && holding.length > 1) totalKnown = false;
      continue;
    }
    const shown = hand.shown.get(user);
    if (shown !== undefined && after !== shown)
      problems.push(`${user} settled on ${after}, the hand showed ${shown}`);
    if (!hand.live.has(user)) {
      if (after !== before - paid) problems.push(`${user} folded: ${before} - ${paid} is not ${after}`);
    } else if (holding.length === 1) {
      if (after !== before - paid + pot)
        problems.push(`${user} won ${pot} alone: ${before} - ${paid} + ${pot} is not ${after}`);
    } else {
      survivors += after - before + paid;
    }
  }
  if (holding.length > 1 && totalKnown && survivors !== pot)
    problems.push(`the showdown paid ${survivors} out of a ${pot} pot`);
  return problems;
}

const STREETS = ['preflop', 'flop', 'turn', 'river'] as const;

/** Fixed rolls for `choose`: check or call; fold where a fold is legal; the whole stack. */
const PASSIVE = { below: (bound: number): number => (bound === 100 ? 50 : 0) };
const FOLD = { below: (): number => 0 };
const SHOVE = { below: (bound: number): number => (bound === 100 ? 99 : 0) };

describe('the ledger: a chip nobody still holding cards matched goes back to whoever put it in', () => {
  it('a 3-chip stack against 1,397 settles to the ledger, the deep stack folding or not (examples, 2 seatings x 2 policies)', async () => {
    const reach = new Map<string, number>();
    for (const shortSeat of [0, 1] as const) {
      for (const deepFolds of [true, false]) {
        const label = `short stack at seat ${shortSeat}, deep stack ${deepFolds ? 'folding' : 'calling'}`;
        const table = new LiveTable({
          roomId: `room_refund${shortSeat}`,
          config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 2, actionTimeoutSeconds: 60 },
          clock: createManualClock(),
          random: createDeterministicRandomForTests(2201 + shortSeat),
          nextHandId: () => `hand_refund${shortSeat}`,
        });
        const seen = recordSettlements(table);
        await table.sit({ userId: 'usr_short', displayName: 'Short', seat: shortSeat, stack: 3 });
        await table.sit({ userId: 'usr_deep', displayName: 'Deep', seat: 1 - shortSeat, stack: 1_397 });
        const start = new Map(table.snapshot().seats.map((seat) => [seat.userId, seat.stack]));
        await table.startHand();
        for (let guard = 0; guard < 20; guard += 1) {
          const view = anyView(table);
          const toAct = view?.seats.find((seat) => seat.seat === view.toAct)?.playerId;
          if (!(await step(table, toAct === 'usr_deep' && deepFolds ? FOLD : PASSIVE))) break;
        }
        table.close();
        seen.stop();
        const hand = seen.settlements[0];
        assert.ok(hand !== undefined && seen.settlements.length === 1, `${label}: one settlement`);
        assert.deepEqual(ledgerProblems(start, hand), [], label);
        // The reviewed hand, by number: the folded 5-chip blind gets back the 2 the short stack never matched.
        if (!hand.live.has('usr_deep')) {
          const stacks = [hand.settled.get('usr_deep'), hand.settled.get('usr_short')];
          assert.deepEqual(stacks, [1_394, 6], label);
        }
        if ((hand.committed.get('usr_deep') ?? 0) > (hand.committed.get('usr_short') ?? 0)) {
          const key = `unmatched chips back to a ${hand.live.has('usr_deep') ? 'live' : 'folded'} seat`;
          reach.set(key, (reach.get(key) ?? 0) + 1);
        }
      }
    }
    for (const key of ['unmatched chips back to a folded seat', 'unmatched chips back to a live seat']) {
      assert.ok((reach.get(key) ?? 0) >= 1, `${key}: ${JSON.stringify(Object.fromEntries(reach))}`);
    }
  });
});

const RETIRE_SEED = 2101;
const RETIRE_CASES = 360;

describe(
  'P01 / P16 / invariant 21: a retired practice table plays its hand out and settles it once',
  databaseOptions,
  () => {
    it(`at every point it can be retired, one completion and one settlement are published, nothing pages, and each seat leaves with its ledger (property-tested, ${RETIRE_CASES} cases, seed ${RETIRE_SEED})`, async (t) => {
      await inRollback(async (rawTx) => {
        const test = await harness(rawTx, { random: createDeterministicRandomForTests(RETIRE_SEED) });
        const rng = stream(RETIRE_SEED);
        const reach = new Map<string, number>();
        const reached = (key: string): void => {
          reach.set(key, (reach.get(key) ?? 0) + 1);
        };
        for (let index = 0; index < RETIRE_CASES; index += 1) {
          const shape = index % 3 === 0 ? HEADS_UP : THREE_HANDED;
          const learner = await test.learner('Learner');
          const made = await createTable(test, learner.token, shape);
          const room = liveRoom(test, made.id);
          await test.registry.sitAtTable(made.id, { userId: learner.userId, displayName: 'Learner' }, 0);
          const seen = recordSettlements(room.table);
          seen.learner = learner.userId;
          const start = new Map(room.table.snapshot().seats.map((seat) => [seat.userId, seat.stack]));
          const started = test.metrics.handsStarted.get();
          const completed = test.metrics.handsCompleted.get();
          const failed = test.metrics.handsFailed.get({ reason: 'room_closed' });

          // A street is chosen first and reached by checking and calling, since free play rarely gets
          // past the flop. From there each decision is the retire point with probability 1/2.
          let handId: string | null = null;
          const target = STREETS[rng.below(STREETS.length + 1)];
          if (target !== undefined) {
            handId = (await room.table.startHand()).handId;
            for (let guard = 0; guard < 40 && anyView(room.table)?.street !== target; guard += 1) {
              if (!(await step(room.table, PASSIVE))) break;
            }
            // Every fourth case the learner folds or shoves at their next turn, which free play rarely
            // leaves a hand still running after.
            const forced = index % 4 === 1 ? FOLD : index % 4 === 3 ? SHOVE : null;
            for (let guard = 0; forced !== null && guard < 12; guard += 1) {
              const view = anyView(room.table);
              const toAct = view?.seats.find((seat) => seat.seat === view.toAct)?.playerId;
              if (!(await step(room.table, toAct === learner.userId ? forced : PASSIVE))) break;
              if (toAct === learner.userId) break;
            }
            // Every eighth case the learner stands at once, which the 1 in 8 stand below reaches too rarely.
            if (index % 8 === 2 && room.table.handInProgress && room.table.seatOf(learner.userId) !== null) {
              await test.registry.standFromTable(made.id, learner.userId);
            }
            for (let guard = 0; guard < 40 && rng.below(2) !== 0; guard += 1) {
              if (rng.below(8) === 0 && room.table.seatOf(learner.userId) !== null) {
                await test.registry.standFromTable(made.id, learner.userId);
              }
              if (!(await step(room.table, rng))) break;
            }
          }

          const before = anyView(room.table);
          const self = before?.seats.find((seat) => seat.playerId === learner.userId);
          const inHand = before !== null && before.street !== 'complete';
          const where = !inHand
            ? 'no hand in progress'
            : self === undefined || self.status === 'sittingOut'
              ? 'dealt without the learner'
              : room.table.snapshot().seats.find((seat) => seat.userId === learner.userId)?.leaving === true
                ? `${before.street}: learner already stood`
                : self.status === 'folded'
                  ? `${before.street}: learner already folded`
                  : self.status === 'allIn'
                    ? `${before.street}: learner all-in, others still to act`
                    : `${before.street}: learner holding cards, ${before.toAct === self.seat ? 'to act' : 'not to act'}`;
          const label = `case ${index} (${shape.maxSeats}-handed), retired at ${where}`;
          reached(where);
          if (inHand) reached(where.replace(/^\w+: /u, 'any street: '));
          // Heads-up, the fold inside the retire's stand is what settles the hand.
          if (inHand) reached(`${shape.maxSeats}-handed, ${where.replace(/^\w+: /u, 'any street: ')}`);
          reached(`${shape.maxSeats}-handed`);
          const learnerActionsAtRetire = seen.learnerActions.length;

          await createTable(test, learner.token, HEADS_UP);
          for (let guard = 0; guard < 80 && room.table.handInProgress; guard += 1) {
            const view = anyView(room.table);
            const actor = view?.seats.find((seat) => seat.seat === view.toAct)?.playerId;
            assert.notEqual(actor, learner.userId, `${label}: the departed learner was left to act`);
            if (!(await step(room.table, rng))) break;
          }
          await room.archiveSettled();
          await drain(test, 1_000, 3);
          seen.stop();

          assert.equal(room.table.handInProgress, false, `${label}: the hand was never played out`);
          assert.equal(test.registry.get(made.id), null, `${label}: the live table outlived its hand`);
          const status = await test.tx<
            { status: string }[]
          >`select status from prl.rooms where id = ${made.id}`;
          assert.equal(status[0]?.status, 'closed', label);
          assert.equal(test.metrics.handsFailed.get({ reason: 'room_closed' }), failed, `${label}: paged`);
          const dealt = handId === null ? 0 : 1;
          assert.equal(test.metrics.handsStarted.get() - started, dealt, `${label}: hands started`);
          assert.equal(test.metrics.handsCompleted.get() - completed, dealt, `${label}: hands completed`);
          if (handId === null) {
            assert.deepEqual(seen.settlements, [], `${label}: settled a hand never dealt`);
          } else {
            assert.deepEqual([...seen.completions], [[handId, 1]], `${label}: completions published`);
            assert.equal(seen.settlements.length, 1, `${label}: settlements published`);
            const hand = seen.settlements[0];
            assert.ok(hand !== undefined && hand.handId === handId, label);
            assert.deepEqual(ledgerProblems(start, hand), [], label);
            const total = (stacks: Iterable<number>): number =>
              [...stacks].reduce((sum, chips) => sum + chips, 0);
            assert.equal(total(hand.settled.values()), total(start.values()), `${label}: chips made or lost`);
            const rows = await test.tx<{ user_id: string; stack: number }[]>`
            select user_id, stack from prl.room_members where room_id = ${made.id}
          `;
            assert.deepEqual(
              new Map(rows.map((row) => [row.user_id, row.stack])),
              new Map(hand.settled),
              `${label}: each membership row holds the stack its seat settled on`,
            );
            const archived = await test.tx<{ completed: boolean; abandoned: string | null }[]>`
            select completed_at is not null as completed, result ->> 'abandoned' as abandoned
              from prl.hands where id = ${handId}
          `;
            assert.deepEqual(
              archived.map((row) => ({ ...row })),
              [{ completed: true, abandoned: null }],
              label,
            );
            // After the retire the learner decides nothing; the server folds for them, and says why.
            const after = seen.learnerActions.slice(learnerActionsAtRetire);
            assert.ok(
              after.every((action) => action.type === 'fold' && action.automatic === 'departed'),
              `${label}: ${JSON.stringify(after)}`,
            );
            const folds = await test.tx<{ automatic: boolean; reason: string | null }[]>`
            select a.was_automatic as automatic, a.automatic_reason as reason
              from prl.hand_actions a
              join prl.hand_seats s on s.hand_id = a.hand_id and s.seat = a.seat
             where a.hand_id = ${handId} and s.user_id = ${learner.userId} and a.was_automatic
          `;
            assert.deepEqual(
              folds.map((row) => row.reason),
              seen.learnerActions
                .filter((action) => action.automatic !== null)
                .map((action) => action.automatic),
              `${label}: the archived automatic rows`,
            );
            if (after.length > 0) reached('a departed fold archived');
            if (hand.live.size > 1) reached('contested showdown');
          }
        }
        t.diagnostic(JSON.stringify(Object.fromEntries([...reach].sort())));
        // Each floor is at most half the least that seeds 2101 to 2120 reached, so a change to the deal
        // stream fails an invariant rather than a floor.
        const floors: [string, number][] = [
          ['2-handed', 60],
          ['3-handed', 120],
          ['no hand in progress', 60],
          ['a departed fold archived', 36],
          ['contested showdown', 70],
        ];
        for (const street of ['preflop', 'flop', 'turn', 'river']) {
          floors.push([`${street}: learner holding cards, to act`, 1]);
          floors.push([`${street}: learner holding cards, not to act`, 1]);
        }
        floors.push(['any street: learner holding cards, to act', 15]);
        floors.push(['any street: learner holding cards, not to act', 17]);
        floors.push(['any street: learner already folded', 16]);
        floors.push(['any street: learner already stood', 12]);
        floors.push(['any street: learner all-in, others still to act', 20]);
        floors.push(['2-handed, any street: learner holding cards, to act', 3]);
        for (const [key, floor] of floors) {
          assert.ok((reach.get(key) ?? 0) >= floor, `${key}: reached ${reach.get(key) ?? 0}, floor ${floor}`);
        }
        assert.deepEqual(test.problems, []);
        await test.close();
      });
    });
  },
);

type UnitOp =
  | 'new practice table'
  | 'new friends table'
  | 'sit'
  | 'stand'
  | 'leave'
  | 'play a hand'
  | 'stand mid-hand'
  | 'reset units'
  | 'reset mid-hand'
  | 'shove a hand';

const UNIT_OPS: readonly UnitOp[] = [
  'new practice table',
  'new friends table',
  'sit',
  'stand',
  'leave',
  'play a hand',
  'play a hand',
  'play a hand',
  'stand mid-hand',
  'reset units',
  'reset mid-hand',
];

interface TableModel {
  readonly id: string;
  readonly practice: boolean;
  readonly starting: number;
  readonly seen: ReturnType<typeof recordSettlements>;
  open: boolean;
  member: boolean;
  seated: boolean;
  sat: boolean;
  /** The learner's chips as the table last showed them settled. */
  stack: number;
  /**
   * A rebuy at 0 seats the starting stack while `room_members.stack` keeps 0 until a hand settles. No
   * rule says which of the two the header owes meanwhile, so the identity is not asserted then.
   */
  rebuyUnsettled: boolean;
}

/** Units as the header states them: the chips at every open table the learner sat at, else the allowance. */
function unitsByTheRule(tables: readonly TableModel[]): number {
  const counted = tables.filter((table) => table.open && table.member && table.sat);
  return counted.length === 0 ? 1_000 : counted.reduce((sum, table) => sum + table.stack, 0);
}

function seatStack(table: LiveTable, userId: string): number | undefined {
  return table.snapshot().seats.find((seat) => seat.userId === userId)?.stack;
}

/** A hand can be dealt when at least two seats hold chips. */
function dealable(table: LiveTable): boolean {
  return table.snapshot().seats.filter((seat) => seat.stack > 0).length >= 2;
}

const UNITS_SEED = 2001;
const UNITS_SEQUENCES = 120;

describe(
  'P16 / invariant 20: units are the stacks of tables the learner sat at, after hands are played',
  databaseOptions,
  () => {
    it(`units, each table's row and each live seat follow the chips the tables settled on (property-tested, ${UNITS_SEQUENCES} sequences of 5 to 11 operations, seed ${UNITS_SEED}; plus 2 rebuy examples, a rebuy covered and one refused; units are not checked while a rebuy is unsettled, an open question)`, async (t) => {
      await inRollback(async (rawTx) => {
        const test = await harness(rawTx, { random: createDeterministicRandomForTests(UNITS_SEED) });
        const rng = stream(UNITS_SEED);
        const reach = new Map<string, number>();
        const reached = (key: string): void => {
          reach.set(key, (reach.get(key) ?? 0) + 1);
        };
        /** One sequence. `next` names each operation from the tables as they stand, or null to end it. */
        const runSequence = async (
          name: string,
          next: (tables: readonly TableModel[], index: number) => UnitOp | null,
        ): Promise<void> => {
          const learner = await test.learner('Learner');
          const principal = { userId: learner.userId, displayName: 'Learner' };
          const tables: TableModel[] = [];
          const trail: string[] = [];
          /** A sit, refused exactly when the rule says: not a live member, seated, or a rebuy units cannot cover. */
          const sitDown = async (table: TableModel, label: string): Promise<void> => {
            const rebuy = table.stack === 0;
            const allowed =
              table.open &&
              table.member &&
              !table.seated &&
              !(rebuy && unitsByTheRule(tables) < table.starting);
            const outcome = await attempt(() => test.registry.sitAtTable(table.id, principal, 0));
            assert.equal(outcome === 'ok', allowed, `${label}: ${outcome}`);
            if (table.open && table.member && !table.seated && !allowed) {
              assert.equal(outcome, 'insufficient_units', label);
              reached('rebuy refused: units short');
            }
            if (!allowed) return;
            table.seated = true;
            table.sat = true;
            if (rebuy) {
              table.stack = table.starting;
              table.rebuyUnsettled = true;
              reached('rebuy at 0');
              const seated = seatStack(liveRoom(test, table.id).table, learner.userId);
              assert.equal(seated, table.starting, `${label}: a rebuy seats the starting stack`);
            }
          };
          for (let index = 0; ; index += 1) {
            const op = next(tables, index);
            if (op === null) break;
            trail.push(op);
            const label = `${name}: ${trail.join(', ')}`;
            const latest = tables.at(-1);
            const live = latest === undefined ? null : test.registry.get(latest.id);

            if (op === 'new practice table' || op === 'new friends table') {
              const practice = op === 'new practice table';
              const made = await createTable(test, learner.token, practice ? HEADS_UP : FRIENDS);
              if (practice) {
                for (const table of tables) {
                  if (!table.practice || !table.open) continue;
                  if (table.sat && table.member && table.stack !== table.starting)
                    reached('retired with moved chips');
                  table.open = false;
                  table.seated = false;
                }
              } else {
                const friend = await test.learner('Friend');
                const friendly = { userId: friend.userId, displayName: 'Friend' };
                await test.registry.joinByInviteCode(friendly, made.invite);
                await test.registry.sitAtTable(made.id, friendly, 1);
              }
              const seen = recordSettlements(liveRoom(test, made.id).table);
              seen.learner = learner.userId;
              const starting = practice ? HEADS_UP.startingStack : FRIENDS.startingStack;
              tables.push({
                id: made.id,
                practice,
                starting,
                seen,
                open: true,
                member: true,
                seated: false,
                sat: false,
                stack: starting,
                rebuyUnsettled: false,
              });
            } else if (latest === undefined || live === null) {
              continue;
            } else if (op === 'sit') {
              await sitDown(latest, label);
            } else if (op === 'stand' || op === 'leave') {
              const allowed = latest.open && (op === 'leave' || latest.seated);
              const outcome = await attempt(() =>
                op === 'stand'
                  ? test.registry.standFromTable(latest.id, learner.userId)
                  : test.registry.leaveRoom(latest.id, learner.userId),
              );
              assert.equal(outcome === 'ok', allowed, `${label}: ${outcome}`);
              if (allowed) {
                latest.seated = false;
                if (op === 'leave') latest.member = false;
              }
            } else if (op === 'reset units') {
              if (
                tables.some(
                  (table) => table.open && table.member && table.sat && table.stack !== table.starting,
                )
              ) {
                reached('reset with moved chips');
              }
              const reset = await test.send(learner.token, 'POST', '/api/v1/me/units/reset');
              assert.equal(reset.status, 200, JSON.stringify(reset.body));
              for (const table of tables) {
                if (!table.open || !table.member) continue;
                table.stack = table.starting;
                table.rebuyUnsettled = false;
              }
              const deferred = tables.some((table) => table.rebuyUnsettled);
              if (!deferred) {
                assert.equal(
                  Reflect.get(reset.body as object, 'units'),
                  unitsByTheRule(tables),
                  `${label}: reset said`,
                );
              }
            } else {
              // 'play a hand', 'shove a hand', 'stand mid-hand' and 'reset mid-hand' deal at the latest table.
              if (!latest.seated && latest.member) await sitDown(latest, `${label} (sitting to deal)`);
              if (!latest.seated || !dealable(live.table)) {
                reached(`${op}: not dealable`);
                continue;
              }
              const start = new Map(live.table.snapshot().seats.map((seat) => [seat.userId, seat.stack]));
              const settledBefore = latest.seen.settlements.length;
              await live.table.startHand();
              const interrupt = op === 'play a hand' || op === 'shove a hand' ? -1 : rng.below(4);
              let interrupted = false;
              const resetAll = async (): Promise<void> => {
                const reset = await test.send(learner.token, 'POST', '/api/v1/me/units/reset');
                assert.equal(reset.status, 200, JSON.stringify(reset.body));
              };
              for (let guard = 0; guard < 80; guard += 1) {
                if (guard === interrupt && live.table.handInProgress) {
                  interrupted = true;
                  if (op === 'stand mid-hand') {
                    await test.registry.standFromTable(latest.id, learner.userId);
                    reached('stood holding cards');
                  } else {
                    await resetAll();
                    reached('reset during a hand');
                  }
                }
                const view = anyView(live.table);
                const toAct = view?.seats.find((seat) => seat.seat === view.toAct)?.playerId;
                const policy = op !== 'shove a hand' ? rng : toAct === learner.userId ? SHOVE : PASSIVE;
                if (!(await step(live.table, policy))) break;
              }
              await live.archiveSettled();
              assert.equal(latest.seen.settlements.length, settledBefore + 1, `${label}: one settlement`);
              const hand = latest.seen.settlements.at(-1);
              assert.ok(hand !== undefined);
              const restacked = new Map(
                op === 'reset mid-hand' && interrupted ? [[learner.userId, latest.starting]] : [],
              );
              assert.deepEqual(ledgerProblems(start, hand, restacked), [], label);
              const settled = hand.settled.get(learner.userId);
              assert.ok(settled !== undefined, `${label}: the learner's seat was not settled`);
              latest.stack = settled;
              // The hand ended before the interruption came round, so it happens between hands.
              if (op === 'stand mid-hand' && !interrupted)
                await test.registry.standFromTable(latest.id, learner.userId);
              if (op === 'reset mid-hand' && !interrupted) await resetAll();
              if (op === 'stand mid-hand') latest.seated = false;
              if (op === 'reset mid-hand') {
                // A reset reaches a seat in the live hand when it settles, and every other table at once.
                for (const table of tables) {
                  if (!table.open || !table.member) continue;
                  table.stack = table.starting;
                  table.rebuyUnsettled = false;
                }
              }
              latest.rebuyUnsettled = false;
              if (settled !== latest.starting) reached("a hand moved the learner's chips");
              if (settled === 0) reached('bust');
            }

            await drain(test, 1_000, 2);
            const counted = tables.filter((table) => table.open && table.member && table.sat);
            if (counted.some((table) => table.rebuyUnsettled)) {
              reached('identity deferred: a rebuy not yet settled');
              continue;
            }
            const expected = unitsByTheRule(tables);
            const units = (await usersRepository.readUnits(test.tx, learner.userId)).units;
            assert.equal(units, expected, `${label}: units`);
            if (counted.some((table) => table.stack !== table.starting)) reached('units over moved chips');
            if (counted.length >= 2 && counted.some((table) => table.stack !== table.starting)) {
              reached('units summed over two tables with moved chips');
            }
            for (const table of tables) {
              const room = test.registry.get(table.id);
              assert.equal(room !== null, table.open, `${label}: ${table.id} live`);
              const shown = room === null ? undefined : seatStack(room.table, learner.userId);
              assert.equal(
                shown,
                table.seated ? table.stack : undefined,
                `${label}: the live seat at ${table.id}`,
              );
              if (!table.open || !table.member) continue;
              const row = await test.tx<{ stack: number }[]>`
              select stack from prl.room_members
               where room_id = ${table.id} and user_id = ${learner.userId} and left_at is null
            `;
              assert.equal(row[0]?.stack, table.stack, `${label}: room_members.stack at ${table.id}`);
            }
          }
          for (const table of tables) {
            table.seen.stop();
            // Whatever the table did after a hand ended, that hand was completed and settled once.
            for (const [handId, count] of table.seen.completions) {
              assert.equal(count, 1, `${name}: ${handId} completed ${count} times`);
            }
            assert.equal(table.seen.settlements.length, table.seen.completions.size, name);
          }
        };
        for (let sequence = 0; sequence < UNITS_SEQUENCES; sequence += 1) {
          const length = 5 + rng.below(7);
          await runSequence(`sequence ${sequence}`, (_tables, index) => {
            if (index >= length) return null;
            // Each sequence opens a table first, so the rest of it has something to act on.
            if (index === 0) return rng.below(2) === 0 ? 'new practice table' : 'new friends table';
            const op = UNIT_OPS[rng.below(UNIT_OPS.length)];
            assert.ok(op !== undefined);
            return op;
          });
        }
        // Random play busts the learner too rarely to then stand and sit again, so both sides of the
        // rebuy rule are scripted: covered by a friends table's 700, and with nothing else counted.
        for (const covered of [true, false]) {
          const queued: UnitOp[] = covered ? ['new friends table', 'sit'] : [];
          let busted = false;
          await runSequence(`rebuy ${covered ? 'covered' : 'uncovered'}`, (tables, index) => {
            const queuedOp = queued.shift();
            if (queuedOp !== undefined) return queuedOp;
            const latest = tables.at(-1);
            if (busted || index > 60 || latest === undefined)
              return busted || index > 60 ? null : 'new practice table';
            if (latest.practice && latest.open && latest.stack === 0) {
              busted = true;
              queued.push('sit', ...(covered ? (['play a hand'] as const) : []));
              return 'stand';
            }
            const room = latest.practice ? test.registry.get(latest.id) : null;
            if (room !== null && dealable(room.table)) return 'shove a hand';
            // The bot went bust instead, so a fresh practice table retires this one.
            queued.push('sit');
            return 'new practice table';
          });
          assert.ok(busted, `rebuy ${covered ? 'covered' : 'uncovered'}: the learner never went bust`);
        }
        t.diagnostic(JSON.stringify(Object.fromEntries([...reach].sort())));
        // At most half the least that seeds 2001 to 2020 reached; the rebuy keys are scripted.
        const floors: [string, number][] = [
          ["a hand moved the learner's chips", 96],
          ['units over moved chips', 140],
          ['units summed over two tables with moved chips', 18],
          ['reset with moved chips', 10],
          ['reset during a hand', 16],
          ['stood holding cards', 15],
          ['retired with moved chips', 3],
          ['bust', 11],
          ['rebuy at 0', 1],
          ['rebuy refused: units short', 1],
          ['identity deferred: a rebuy not yet settled', 1],
        ];
        for (const [key, floor] of floors) {
          assert.ok((reach.get(key) ?? 0) >= floor, `${key}: reached ${reach.get(key) ?? 0}, floor ${floor}`);
        }
        assert.deepEqual(test.problems, []);
        await test.close();
      });
    });
  },
);
