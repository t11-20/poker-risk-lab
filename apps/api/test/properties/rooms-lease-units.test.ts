/**
 * Properties of rooms, seats, leases and units (catalog groups P01 retire, P14, P15, P16, P17, P18, P21;
 * invariants 16-18, 20-22, 28). Each oracle restates the rule as a player or operator would, and each
 * race is a listed interleaving run in a fixed order, except where a title says the scheduler chose. The
 * database half runs on one connection in a rolled-back transaction, so it orders statements and does
 * not contend for row locks, and it commits nothing.
 */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { createRoomBodySchema } from '@prl/contracts';
import {
  type Action,
  createSecureRandom,
  HandStateError,
  type PlayerView,
  type SeatIndex,
  startHand,
  type TableConfig,
} from '@prl/poker-engine';
import type { TransactionSql } from '../../src/db.ts';
import { AppError } from '../../src/errors.ts';
import { AppMetrics } from '../../src/observability/metrics.ts';
import { newHandActionId, newRoomId } from '../../src/repositories/ids.ts';
import * as ownershipRepository from '../../src/repositories/room-ownership.ts';
import * as roomsRepository from '../../src/repositories/rooms.ts';
import { type CreateRoomInput, validateRoomConfig } from '../../src/repositories/rooms.ts';
import * as usersRepository from '../../src/repositories/users.ts';
import { LEASE_TTL_MS, postgresRoomOwnership, type RoomOwnership } from '../../src/rooms/ownership.ts';
import {
  type EvictionReason,
  postgresRoomStore,
  type RoomRecord,
  RoomRegistry,
  recordFromRow,
} from '../../src/rooms/registry.ts';
import { type ArchivedAction, LiveTable } from '../../src/rooms/table.ts';
import { createManualClock, type ManualClock } from '../../src/rooms/timers.ts';
import {
  databaseOptions,
  drain,
  Gaps,
  gappedSql,
  type Harness,
  harness,
  inRollback,
  inSavepoint,
} from './rooms-lease-units-harness.ts';

/** The `rooms_*` CHECKs of migration 0001 as an operator reads them, field by refused field. */
function refusedByTheRule(input: CreateRoomInput): Set<string> {
  const refused = new Set<string>();
  const name = input.name.trim();
  const length = Array.from(name).length;
  if (!(length >= 2 && length <= 48)) refused.add('name');
  if (!(Number.isInteger(input.maxSeats) && input.maxSeats >= 2 && input.maxSeats <= 6))
    refused.add('maxSeats');
  if (!(Number.isInteger(input.smallBlind) && input.smallBlind > 0)) refused.add('smallBlind');
  if (!(Number.isInteger(input.bigBlind) && input.bigBlind > input.smallBlind)) refused.add('bigBlind');
  const ante = input.ante ?? 0;
  if (!(Number.isInteger(ante) && ante >= 0 && ante <= input.bigBlind)) refused.add('ante');
  if (!(Number.isInteger(input.startingStack) && input.startingStack >= 2 * input.bigBlind)) {
    refused.add('startingStack');
  }
  const timeout = input.actionTimeoutSeconds ?? 30;
  if (!(Number.isInteger(timeout) && timeout >= 5 && timeout <= 300)) refused.add('actionTimeoutSeconds');
  return refused;
}

/** Every field inside its own bound in the request schema, so only a cross-field CHECK can refuse it. */
function withinRequestSchema(body: object): boolean {
  return Object.entries(body).every(([key, value]) => {
    const bounds = Reflect.get(createRoomBodySchema.properties, key) as
      | { readonly minimum?: number; readonly maximum?: number }
      | undefined;
    if (typeof value !== 'number' || bounds === undefined) return true;
    return value >= (bounds.minimum ?? value) && value <= (bounds.maximum ?? value);
  });
}

function refusedByTheApi(input: CreateRoomInput): Set<string> {
  try {
    validateRoomConfig(input);
    return new Set();
  } catch (error) {
    assert.ok(error instanceof AppError && error.code === 'invalid_request', String(error));
    return new Set(Object.keys(error.fields ?? {}));
  }
}

/** The engine's config check is private, so it is reached the way the live table reaches it. */
function engineDeals(config: TableConfig): boolean {
  try {
    startHand({
      handId: 'hand_grid',
      roomId: 'room_grid',
      handNumber: 1,
      config,
      buttonSeat: 0,
      seats: [
        { seat: 0, playerId: 'usr_a', stack: 1_000_000 },
        { seat: 1, playerId: 'usr_b', stack: 1_000_000 },
      ],
      random: createSecureRandom(),
    });
    return true;
  } catch (error) {
    if (error instanceof HandStateError) return false;
    throw error;
  }
}

const BASE: CreateRoomInput = {
  name: 'Kitchen table',
  ownerUserId: 'usr_grid',
  maxSeats: 6,
  smallBlind: 5,
  bigBlind: 10,
  startingStack: 1_000,
};

/** Small blind, big blind and ante 0..20 or 1..20, stack 1..40: invariant 16's box. */
function* blindBox(): Generator<CreateRoomInput> {
  for (let smallBlind = 1; smallBlind <= 20; smallBlind += 1)
    for (let bigBlind = 1; bigBlind <= 20; bigBlind += 1)
      for (let ante = 0; ante <= 20; ante += 1)
        for (let startingStack = 1; startingStack <= 40; startingStack += 1)
          yield { ...BASE, smallBlind, bigBlind, ante, startingStack };
}

/** Name length 0..50 (bare and padded), seats 0..8, timeout 0..310, at stakes the rule accepts. */
function* shapeBox(): Generator<CreateRoomInput> {
  for (let length = 0; length <= 50; length += 1)
    for (const pad of ['', '  '])
      for (let maxSeats = 0; maxSeats <= 8; maxSeats += 1)
        for (let actionTimeoutSeconds = 0; actionTimeoutSeconds <= 310; actionTimeoutSeconds += 1)
          yield { ...BASE, name: `${pad}${'n'.repeat(length)}${pad}`, maxSeats, actionTimeoutSeconds };
}

describe('P21 / invariants 16 and 28: one table configuration rule', () => {
  it('validateRoomConfig refuses exactly the fields the CHECKs refuse (proved, exhaustive over two boxes)', () => {
    let cases = 0;
    let refusedBoth = 0;
    let acceptedBoth = 0;
    for (const box of [blindBox(), shapeBox()]) {
      for (const input of box) {
        cases += 1;
        const rule = refusedByTheRule(input);
        const api = refusedByTheApi(input);
        if (rule.size !== api.size || [...rule].some((field) => !api.has(field))) {
          assert.fail(`${JSON.stringify(input)}: the rule refuses [${[...rule]}], the API [${[...api]}]`);
        }
        if (rule.size === 0) acceptedBoth += 1;
        else refusedBoth += 1;
      }
    }
    assert.equal(cases, 20 * 20 * 21 * 40 + 51 * 2 * 9 * 311);
    assert.ok(
      acceptedBoth > 10_000 && refusedBoth > 100_000,
      `${acceptedBoth} accepted, ${refusedBoth} refused`,
    );
  });

  it('every configuration the API accepts can be dealt by the engine (proved, exhaustive over the engine box)', () => {
    // The engine reads blinds, ante and seats. A stack of 40 covers two big blinds of 20, so the API
    // accepts some stack in 1..40 for these fields exactly when it accepts 40.
    let cases = 0;
    let accepted = 0;
    for (let smallBlind = 1; smallBlind <= 20; smallBlind += 1)
      for (let bigBlind = 1; bigBlind <= 20; bigBlind += 1)
        for (let ante = 0; ante <= 20; ante += 1)
          for (let maxSeats = 2; maxSeats <= 6; maxSeats += 1) {
            cases += 1;
            const input = { ...BASE, smallBlind, bigBlind, ante, maxSeats, startingStack: 40 };
            if (refusedByTheApi(input).size > 0) continue;
            accepted += 1;
            const config = { smallBlind, bigBlind, ante, maxSeats, actionTimeoutSeconds: 30 };
            assert.ok(
              engineDeals(config),
              `the API accepts ${JSON.stringify(config)} and the engine refuses it`,
            );
          }
    assert.equal(cases, 20 * 20 * 21 * 5);
    assert.equal(accepted, 14_250, 'accepted configurations dealt');
  });
});

describe('invariant 17: antes are dead, blinds are live, and a short forced bet is all-in', () => {
  it('every seat posts what the rule says (proved, exhaustive over the hands posted among 4 antes x 8^3 stacks)', () => {
    const stacks = [1, 4, 5, 6, 10, 11, 14, 1_000];
    let cases = 0;
    let shortBlinds = 0;
    let preflop = 0;
    for (const ante of [0, 1, 4, 10])
      for (const a of stacks)
        for (const b of stacks)
          for (const c of stacks) {
            cases += 1;
            const seatStacks = [a, b, c];
            const config = { smallBlind: 5, bigBlind: 10, ante, maxSeats: 3, actionTimeoutSeconds: 30 };
            const { state } = startHand({
              handId: 'hand_antes',
              roomId: 'room_antes',
              handNumber: 1,
              config,
              buttonSeat: 0,
              seats: seatStacks.map((stack, seat) => ({
                seat: seat as SeatIndex,
                playerId: `usr_${seat}`,
                stack,
              })),
              random: createSecureRandom(),
            });
            // A hand whose forced bets leave nobody to act runs out at once; its street fields are not the post.
            if (state.street !== 'preflop') continue;
            preflop += 1;
            const label = `ante ${ante}, stacks ${seatStacks}`;
            let antes = 0;
            for (const seat of state.seats) {
              const start = seatStacks[seat.seat] ?? 0;
              // The ante first, dead; then the blind for the button's left (5) and the next seat (10), live.
              const antePaid = Math.min(ante, start);
              const blind = seat.seat === 1 ? 5 : seat.seat === 2 ? 10 : 0;
              const blindPaid = Math.min(blind, start - antePaid);
              if (blind > 0 && blindPaid < blind) shortBlinds += 1;
              antes += antePaid;
              assert.equal(seat.committedThisStreet, blindPaid, `${label}: seat ${seat.seat} live money`);
              assert.equal(seat.committedTotal, antePaid + blindPaid, `${label}: seat ${seat.seat} total`);
              assert.equal(seat.stack, start - antePaid - blindPaid, `${label}: seat ${seat.seat} behind`);
              const allIn = start - antePaid - blindPaid === 0;
              assert.equal(seat.status, allIn ? 'allIn' : 'active', `${label}: seat ${seat.seat} status`);
            }
            assert.equal(state.potFromPreviousStreets, antes, `${label}: antes are not in the dead pot`);
            assert.equal(state.betLevel, 10, `${label}: the opening level is not the big blind`);
          }
    assert.equal(cases, 4 * 8 ** 3);
    assert.deepEqual(
      { preflop, shortBlinds },
      { preflop: 1_672, shortBlinds: 1_751 },
      'posted hands and short blinds',
    );
  });
});

interface Played {
  readonly handNumber: number;
  readonly dealtIn: readonly SeatIndex[];
  readonly buttonSeat: SeatIndex;
  readonly smallBlindSeat: SeatIndex | null;
  readonly bigBlindSeat: SeatIndex;
}

const BLIND_CONFIG = { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 } as const;

function handIds(prefix: string): () => string {
  let count = 0;
  return () => {
    count += 1;
    return `hand_${prefix}${count}`;
  };
}

function anyView(table: LiveTable): PlayerView {
  for (const seat of table.snapshot().seats) {
    const view = table.viewFor(seat.userId);
    if (view !== null) return view;
  }
  throw new Error('no seat has a view of the hand');
}

/** The view of the seat to act, which is the only one whose legal actions and price are its own. */
function actorView(table: LiveTable): PlayerView {
  const view = anyView(table);
  const acting = view.seats.find((seat) => seat.seat === view.toAct);
  assert.ok(acting !== undefined, 'nobody is to act');
  const own = table.viewFor(acting.playerId);
  assert.ok(own !== null);
  return own;
}

/** Deals one hand and folds it to the big blind. Folding reads no card, and every hand ends preflop. */
async function playFoldedHand(table: LiveTable): Promise<Played> {
  await table.startHand();
  const view = anyView(table);
  const played: Played = {
    handNumber: view.handNumber,
    dealtIn: view.seats.filter((seat) => seat.status !== 'sittingOut').map((seat) => seat.seat),
    buttonSeat: view.buttonSeat,
    smallBlindSeat: view.forcedBets.find((bet) => bet.kind === 'smallBlind')?.seat ?? null,
    bigBlindSeat: view.forcedBets.find((bet) => bet.kind === 'bigBlind')?.seat ?? -1,
  };
  for (let guard = 0; guard < 12 && table.handInProgress; guard += 1) {
    const now = anyView(table);
    const acting = now.seats.find((seat) => seat.seat === now.toAct);
    assert.ok(acting !== undefined, 'a hand in progress has somebody to act');
    await table.submitAction(acting.playerId, {
      action: { type: 'fold' },
      actionId: `act_${now.handId}_${now.actionSequence}`,
      expectedSequence: now.actionSequence,
    });
  }
  assert.ok(!table.handInProgress, 'folding round to the big blind ends the hand');
  return played;
}

/** The button, as a player states the heads-up and dead-button rules. Returns the broken clause, if any. */
function blindRuleBroken(hand: Played): string | null {
  if (hand.bigBlindSeat === hand.buttonSeat) return 'the button posted the big blind';
  if (!hand.dealtIn.includes(hand.bigBlindSeat)) return 'the big blind was posted by a seat not dealt in';
  if (hand.dealtIn.length === 2 && hand.smallBlindSeat !== hand.buttonSeat) {
    return 'heads-up, the button did not post the small blind';
  }
  return null;
}

function* subsetsOfSixChairs(minimum: number): Generator<SeatIndex[]> {
  for (let mask = 0; mask < 64; mask += 1) {
    const seats = [0, 1, 2, 3, 4, 5].filter((seat) => (mask & (1 << seat)) !== 0) as SeatIndex[];
    if (seats.length >= minimum) yield seats;
  }
}

describe('P17 / invariant 16: the button never posts the big blind for a seat waiting on it', () => {
  it('a seat restacked after sitting hands out waits for the big blind (proved, exhaustive over seats x orbits)', async () => {
    let cases = 0;
    let reachedTheWaiter = 0;
    let headsUpHands = 0;
    for (const occupied of subsetsOfSixChairs(3)) {
      for (const busted of occupied) {
        for (let before = 1; before <= occupied.length; before += 1) {
          cases += 1;
          const table = new LiveTable({
            roomId: 'room_p17',
            config: BLIND_CONFIG,
            clock: createManualClock(),
            random: createSecureRandom(),
            nextHandId: handIds('p17'),
          });
          for (const seat of occupied) {
            const stack = seat === busted ? 0 : 1_000;
            await table.sit({ userId: `usr_${seat}`, displayName: `P${seat}`, seat, stack });
          }
          const label = `seats ${occupied}, seat ${busted} busted, restacked after ${before} hands`;
          for (let index = 0; index < before; index += 1) {
            const hand = await playFoldedHand(table);
            assert.equal(blindRuleBroken(hand), null, `${label}, hand ${hand.handNumber}`);
            assert.ok(!hand.dealtIn.includes(busted), `${label}: a seat with no chips was dealt in`);
          }
          assert.equal(await table.restack(`usr_${busted}`, 1_000), 'applied');
          let waited = false;
          for (let index = 0; index < occupied.length + 1 && !waited; index += 1) {
            const hand = await playFoldedHand(table);
            const broken = blindRuleBroken(hand);
            assert.equal(broken, null, `${label}, hand ${hand.handNumber}: ${broken}`);
            if (hand.dealtIn.length === 2) headsUpHands += 1;
            if (hand.dealtIn.includes(busted)) {
              assert.equal(
                hand.bigBlindSeat,
                busted,
                `${label}: dealt back in without posting the big blind`,
              );
              waited = true;
            }
          }
          assert.ok(waited, `${label}: the big blind never reached the restacked seat`);
          reachedTheWaiter += 1;
          table.close();
        }
      }
    }
    assert.equal(cases, 20 * 3 * 3 + 15 * 4 * 4 + 6 * 5 * 5 + 6 * 6);
    assert.equal(reachedTheWaiter, cases);
    assert.equal(headsUpHands, 80, 'heads-up hands checked');
  });

  it('after a restart a restacked seat is dealt in at once (proved, exhaustive over seats x recorded blinds)', async () => {
    let cases = 0;
    let dealtAtOnce = 0;
    for (const occupied of subsetsOfSixChairs(3)) {
      for (const busted of occupied) {
        for (const bigBlindSeat of occupied) {
          cases += 1;
          const index = occupied.indexOf(bigBlindSeat);
          const smallBlindSeat = occupied[(index - 1 + occupied.length) % occupied.length] as SeatIndex;
          const buttonSeat = occupied[(index - 2 + occupied.length) % occupied.length] as SeatIndex;
          const table = new LiveTable({
            roomId: 'room_p17r',
            config: BLIND_CONFIG,
            clock: createManualClock(),
            random: createSecureRandom(),
            nextHandId: handIds('p17r'),
            initialBlinds: { buttonSeat, smallBlindSeat, bigBlindSeat },
          });
          for (const seat of occupied) {
            const stack = seat === busted ? 0 : 1_000;
            await table.sit({
              userId: `usr_${seat}`,
              displayName: `P${seat}`,
              seat,
              stack,
              resumingSeat: true,
            });
          }
          assert.equal(await table.restack(`usr_${busted}`, 1_000), 'applied');
          const label = `seats ${occupied}, seat ${busted} restacked, last big blind ${bigBlindSeat}`;
          assert.ok(!table.owesBlind(`usr_${busted}`), `${label}: nothing is known about a sit-out`);
          const hand = await playFoldedHand(table);
          assert.equal(blindRuleBroken(hand), null, label);
          assert.ok(hand.dealtIn.includes(busted), `${label}: a resuming seat sat out after the restart`);
          dealtAtOnce += 1;
          table.close();
        }
      }
    }
    assert.equal(cases, 20 * 9 + 15 * 16 + 6 * 25 + 36);
    assert.equal(dealtAtOnce, cases);
  });
});

type Street = 'preflop' | 'flop' | 'turn' | 'river';
type Path = 'timeout' | 'departed-on-turn' | 'departed-off-turn';

interface ReasonCase {
  readonly street: Street;
  readonly path: Path;
  /** Whether the seat the server acts for faces a bet. Preflop it always does except on the big blind. */
  readonly facing: boolean;
}

/** Three players. Calls and checks to `street`, then lets the server act for one seat by `path`. */
async function runReasonCase(spec: ReasonCase): Promise<{
  readonly automatic: readonly ArchivedAction[];
  readonly expected: { readonly seat: SeatIndex; readonly type: Action['type']; readonly reason: string };
  readonly reached: boolean;
}> {
  const clock: ManualClock = createManualClock();
  const config = { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 3, actionTimeoutSeconds: 30 };
  const table = new LiveTable({
    roomId: 'room_p18',
    config,
    clock,
    random: createSecureRandom(),
    nextHandId: handIds('p18'),
  });
  const logged: ArchivedAction[] = [];
  table.subscribe((notice) => logged.push(...notice.loggedActions));
  for (const seat of [0, 1, 2] as const) {
    await table.sit({ userId: `usr_${seat}`, displayName: `P${seat}`, seat, stack: 1_000 });
  }
  await table.startHand();
  const act = async (action: Action): Promise<void> => {
    const view = anyView(table);
    const seat = view.seats.find((entry) => entry.seat === view.toAct);
    assert.ok(seat !== undefined);
    await table.submitAction(seat.playerId, {
      action,
      actionId: `act_${view.handId}_${view.actionSequence}`,
      expectedSequence: view.actionSequence,
    });
  };
  const passive = (view: PlayerView): Action =>
    view.legalActions.some((legal) => legal.type === 'check') ? { type: 'check' } : { type: 'call' };
  for (let guard = 0; guard < 20 && anyView(table).street !== spec.street; guard += 1) {
    await act(passive(actorView(table)));
  }
  const atStreet = anyView(table);
  const reached = atStreet.street === spec.street;
  if (!reached) {
    table.close();
    return { automatic: [], expected: { seat: 0, type: 'fold', reason: 'unreached' }, reached };
  }
  // Preflop the first actor faces the big blind; after it, the first actor bets so the next one faces it.
  if (spec.street === 'preflop' && !spec.facing) {
    for (let guard = 0; guard < 3; guard += 1) {
      const view = actorView(table);
      if (view.amountToCall === 0 || view.legalActions.some((legal) => legal.type === 'check')) break;
      await act({ type: 'call' });
    }
  }
  if (spec.street !== 'preflop' && spec.facing) {
    await act({ type: 'bet', to: config.bigBlind });
  }
  const view = anyView(table);
  const target = view.seats.find((entry) => entry.seat === view.toAct);
  assert.ok(target !== undefined && view.toAct !== null);
  const targetView = table.viewFor(target.playerId);
  assert.ok(targetView !== null);
  const facesABet = targetView.amountToCall > 0;
  const before = logged.length;
  if (spec.path === 'timeout') {
    clock.advance(10 * 60_000);
    await new Promise((resolve) => setImmediate(resolve));
  } else if (spec.path === 'departed-on-turn') {
    await table.stand(target.playerId);
  } else {
    const other = view.seats.find(
      (entry) => entry.seat !== view.toAct && entry.status !== 'folded' && entry.status !== 'sittingOut',
    );
    assert.ok(other !== undefined);
    await table.stand(other.playerId);
    // The others act until the departed seat's turn comes and the server folds it.
    for (let guard = 0; guard < 4; guard += 1) {
      if (!table.handInProgress || logged.slice(before).some((entry) => entry.wasAutomatic)) break;
      await act(passive(actorView(table)));
    }
    table.close();
    return {
      automatic: logged.slice(before).filter((entry) => entry.wasAutomatic),
      expected: { seat: other.seat, type: 'fold', reason: 'departed' },
      reached: facesABet === spec.facing,
    };
  }
  table.close();
  const timeoutType: Action['type'] = facesABet ? 'fold' : 'check';
  return {
    automatic: logged.slice(before).filter((entry) => entry.wasAutomatic),
    expected: {
      seat: view.toAct,
      type: spec.path === 'timeout' ? timeoutType : 'fold',
      reason: spec.path === 'timeout' ? 'timeout' : 'departed',
    },
    reached: facesABet === spec.facing,
  };
}

describe('P18 / invariant 22: an automatic action records which automatic path made it', () => {
  it('a timeout checks when free and folds when not, a departure folds, each labelled (proved, 4 streets x 3 paths x facing)', async () => {
    let cases = 0;
    let reached = 0;
    const seenReasons = new Set<string>();
    for (const street of ['preflop', 'flop', 'turn', 'river'] as const) {
      for (const path of ['timeout', 'departed-on-turn', 'departed-off-turn'] as const) {
        for (const facing of [true, false]) {
          cases += 1;
          const outcome = await runReasonCase({ street, path, facing });
          if (!outcome.reached) continue;
          reached += 1;
          const label = `${street}, ${path}, ${facing ? 'facing a bet' : 'free to check'}`;
          const first = outcome.automatic[0];
          assert.ok(first !== undefined, `${label}: the server never acted`);
          assert.deepEqual(
            { seat: first.seat, type: first.action.type, reason: first.automaticReason },
            outcome.expected,
            label,
          );
          for (const entry of outcome.automatic) {
            assert.ok(entry.automaticReason === 'timeout' || entry.automaticReason === 'departed', label);
            assert.notEqual(entry.action.type, 'call', `${label}: the server called for a player`);
            seenReasons.add(entry.automaticReason);
          }
        }
      }
    }
    assert.equal(cases, 24);
    assert.equal(reached, 24, 'every case reached the clause it names');
    assert.deepEqual([...seenReasons].sort(), ['departed', 'timeout']);
  });
});

const OWNERS = ['api_prop_alpha_0001', 'api_prop_bravo_0002'] as const;
type Owner = (typeof OWNERS)[number];

/** A lease as an operator states the rule, kept apart from the SQL that enforces it. */
interface LeaseModel {
  holder: { owner: Owner; fence: number; renewing: boolean } | null;
}

function modelAcquire(model: LeaseModel, owner: Owner): number | null {
  const held = model.holder;
  // Free, or ours already, or its holder stopped renewing: the room may be taken, as a new generation.
  if (held === null) {
    model.holder = { owner, fence: 1, renewing: true };
    return 1;
  }
  if (held.owner !== owner && held.renewing) return null;
  model.holder = { owner, fence: held.fence + 1, renewing: true };
  return held.fence + 1;
}

type LeaseOp =
  | { readonly kind: 'acquire' | 'heartbeat'; readonly owner: Owner }
  | { readonly kind: 'release'; readonly owner: Owner; readonly which: 'latest' | 'previous' }
  | { readonly kind: 'expire' };

const LEASE_OPS: readonly LeaseOp[] = [
  ...OWNERS.flatMap((owner): LeaseOp[] => [
    { kind: 'acquire', owner },
    { kind: 'heartbeat', owner },
    { kind: 'release', owner, which: 'latest' },
    { kind: 'release', owner, which: 'previous' },
  ]),
  { kind: 'expire' },
];

function* sequencesOf<T>(alphabet: readonly T[], maxLength: number): Generator<T[]> {
  yield [];
  let layer: T[][] = [[]];
  for (let length = 1; length <= maxLength; length += 1) {
    const next: T[][] = [];
    for (const prefix of layer) for (const op of alphabet) next.push([...prefix, op]);
    yield* next;
    layer = next;
  }
}

function pick<T>(items: readonly T[], index: number): T {
  const item = items[index];
  assert.ok(item !== undefined, `no item ${index}`);
  return item;
}

function describeOp(op: LeaseOp): string {
  if (op.kind === 'expire') return 'expire';
  const who = op.owner === OWNERS[0] ? 'A' : 'B';
  return op.kind === 'release' ? `release${who}(${op.which})` : `${op.kind}${who}`;
}

/** Both timestamps move, because `room_ownership_heartbeat_after_acquire` refuses a heartbeat older than the acquisition. */
async function stopRenewing(tx: TransactionSql, roomId: string): Promise<void> {
  await tx`
    update prl.room_ownership
       set acquired_at = now() - make_interval(secs => ${LEASE_TTL_MS / 1_000 + 2}::double precision),
           heartbeat_at = now() - make_interval(secs => ${LEASE_TTL_MS / 1_000 + 1}::double precision)
     where room_id = ${roomId}
  `;
}

/**
 * The numbers `ownership.ts` documents, written out rather than imported so that a changed constant
 * fails here instead of moving the boundary with it. The TTL is judged by the database clock, the
 * self-eviction and the beat by the process clock.
 */
const RULE_TTL_MS = 30_000;
const RULE_SELF_EVICT_MS = 20_000;
const RULE_BEAT_MS = 5_000;

/** Exact, because `now()` is fixed for the whole transaction; ages are in milliseconds before it. */
async function ageLease(
  tx: TransactionSql,
  roomId: string,
  ages: { readonly acquired: number; readonly renewed: number },
): Promise<void> {
  await tx`
    update prl.room_ownership
       set acquired_at = now() - make_interval(secs => ${ages.acquired / 1_000}::double precision),
           heartbeat_at = now() - make_interval(secs => ${ages.renewed / 1_000}::double precision)
     where room_id = ${roomId}
  `;
}

async function leaseRow(
  tx: TransactionSql,
  roomId: string,
): Promise<{ owner: string; fence: number } | null> {
  const row = await ownershipRepository.read(tx, roomId);
  return row === null ? null : { owner: row.owner_id, fence: Number(row.fence) };
}

async function practiceRoomRow(tx: TransactionSql, label: string): Promise<string> {
  const owner = await usersRepository.createGuest(tx, { displayName: label });
  const { room } = await roomsRepository.create(tx, {
    name: `${label} table`,
    ownerUserId: owner.id,
    maxSeats: 6,
    smallBlind: 5,
    bigBlind: 10,
    startingStack: 1_000,
  });
  return room.id;
}

describe(
  'P15 / invariant 18: one lease per room, and a release names its generation',
  databaseOptions,
  () => {
    it('the lease statements follow the rule (proved, exhaustive over 982 listed interleavings of two owners)', async (t) => {
      await inRollback(async (tx) => {
        const roomId = await practiceRoomRow(tx, 'Lease');
        let sequences = 0;
        let takeovers = 0;
        let staleReleases = 0;
        let refusedAcquires = 0;
        // Every sequence of up to three operations, then every two-operation continuation of a lease
        // that is ready to be taken over and of one re-taken by its own holder.
        const [acquireA, expire] = [pick(LEASE_OPS, 0), pick(LEASE_OPS, 8)];
        const listed = [
          ...sequencesOf(LEASE_OPS, 3),
          ...[
            [acquireA, expire],
            [acquireA, acquireA],
          ].flatMap((prefix) =>
            [...sequencesOf(LEASE_OPS, 2)]
              .filter((tail) => tail.length === 2)
              .map((tail) => [...prefix, ...tail]),
          ),
        ];
        for (const sequence of listed) {
          sequences += 1;
          await tx`delete from prl.room_ownership where room_id = ${roomId}`;
          const model: LeaseModel = { holder: null };
          const fences = new Map<Owner, number[]>(OWNERS.map((owner) => [owner, []]));
          const trail: string[] = [];
          for (const op of sequence) {
            trail.push(describeOp(op));
            const label = trail.join(', ');
            if (op.kind === 'acquire') {
              const before = model.holder;
              const expected = modelAcquire(model, op.owner);
              const lease = await ownershipRepository.acquire(tx, {
                roomId,
                ownerId: op.owner,
                ttlSeconds: 30,
              });
              assert.equal(lease?.fence ?? null, expected, `${label}: acquire`);
              if (expected === null) refusedAcquires += 1;
              if (expected !== null && before !== null && before.owner !== op.owner) takeovers += 1;
              if (lease !== null) fences.get(op.owner)?.push(lease.fence);
            } else if (op.kind === 'heartbeat') {
              const expected = model.holder?.owner === op.owner;
              if (expected && model.holder !== null) model.holder.renewing = true;
              const renewed = await ownershipRepository.heartbeat(tx, {
                ownerId: op.owner,
                roomIds: [roomId],
              });
              assert.equal(renewed.includes(roomId), expected, `${label}: heartbeat`);
            } else if (op.kind === 'release') {
              const mine = fences.get(op.owner) ?? [];
              const fence = (op.which === 'latest' ? mine.at(-1) : mine.at(-2)) ?? 0;
              const named = model.holder?.owner === op.owner && model.holder.fence === fence;
              if (!named && model.holder?.owner === op.owner && fence > 0) staleReleases += 1;
              if (named) model.holder = null;
              const released = await ownershipRepository.release(tx, { roomId, ownerId: op.owner, fence });
              assert.equal(released, named, `${label}: release of fence ${fence}`);
            } else {
              if (model.holder !== null) model.holder.renewing = false;
              await stopRenewing(tx, roomId);
            }
            const row = await leaseRow(tx, roomId);
            const holder =
              model.holder === null ? null : { owner: model.holder.owner, fence: model.holder.fence };
            assert.deepEqual(row, holder, `${label}: the lease row`);
          }
          const renewedBy = [];
          for (const owner of OWNERS) {
            const renewed = await ownershipRepository.heartbeat(tx, { ownerId: owner, roomIds: [roomId] });
            if (renewed.includes(roomId)) renewedBy.push(owner);
          }
          assert.ok(renewedBy.length <= 1, `${trail.join(', ')}: two owners renewed one room`);
        }
        assert.equal(sequences, 1 + 9 + 81 + 729 + 2 * 81);
        t.diagnostic(
          `${takeovers} takeovers, ${staleReleases} stale releases, ${refusedAcquires} refused acquires`,
        );
        assert.deepEqual(
          { takeovers, staleReleases, refusedAcquires },
          { takeovers: 17, staleReleases: 20, refusedAcquires: 67 },
          'every clause was reached, as often as the listed interleavings reach it',
        );
      });
    });

    it('a lease lapses strictly after 30 s without a renewal (proved, exhaustive over 9 listed ages either side of the TTL)', async () => {
      await inRollback(async (tx) => {
        const roomId = await practiceRoomRow(tx, 'Boundary');
        const [holder, taker] = OWNERS;
        const ages = [0, 29_000, 29_999, 29_999.999, 30_000, 30_000.001, 30_001, 31_000, 60_000];
        let lapsed = 0;
        for (const age of ages) {
          const label = `${age} ms after the last renewal`;
          await tx`delete from prl.room_ownership where room_id = ${roomId}`;
          const first = await ownershipRepository.acquire(tx, {
            roomId,
            ownerId: holder,
            ttlSeconds: RULE_TTL_MS / 1_000,
          });
          assert.equal(first?.fence, 1, label);
          await ageLease(tx, roomId, { acquired: age, renewed: age });
          const expired = age > RULE_TTL_MS;
          if (expired) lapsed += 1;
          const taken = await ownershipRepository.acquire(tx, {
            roomId,
            ownerId: taker,
            ttlSeconds: RULE_TTL_MS / 1_000,
          });
          assert.equal(taken?.fence ?? null, expired ? 2 : null, `${label}: another owner's acquire`);
          assert.deepEqual(
            await leaseRow(tx, roomId),
            { owner: expired ? taker : holder, fence: expired ? 2 : 1 },
            `${label}: the lease row`,
          );
          const renewed = await ownershipRepository.heartbeat(tx, { ownerId: holder, roomIds: [roomId] });
          assert.deepEqual(renewed, expired ? [] : [roomId], `${label}: the holder's renewal`);
        }
        assert.equal(lapsed, 4, 'ages on both sides of the TTL were reached');
      });
    });
  },
);

type RegistryOp =
  | { readonly kind: 'open' | 'heartbeat' | 'close'; readonly owner: Owner }
  | { readonly kind: 'expire' };

const REGISTRY_OPS: readonly RegistryOp[] = [
  ...OWNERS.flatMap((owner): RegistryOp[] => [
    { kind: 'open', owner },
    { kind: 'heartbeat', owner },
    { kind: 'close', owner },
  ]),
  { kind: 'expire' },
];

interface Process {
  readonly owner: Owner;
  readonly registry: RoomRegistry;
  readonly clock: ManualClock;
  readonly evictions: { roomId: string; reason: EvictionReason }[];
}

function leaseProcess(
  tx: TransactionSql,
  owner: Owner,
  wrap?: (ownership: RoomOwnership) => RoomOwnership,
): Process {
  const evictions: { roomId: string; reason: EvictionReason }[] = [];
  const ownership = postgresRoomOwnership(() => tx, owner);
  const clock = createManualClock();
  const registry = new RoomRegistry({
    clock,
    metrics: new AppMetrics(),
    random: createSecureRandom(),
    store: postgresRoomStore(() => tx),
    ownership: wrap === undefined ? ownership : wrap(ownership),
  });
  registry.onEviction((roomId, reason) => evictions.push({ roomId, reason }));
  return { owner, registry, clock, evictions };
}

/** A queued release is the registry's own business; the test waits for it the way `shutdown()` does. */
async function releasesSettled(process: Process): Promise<void> {
  await (Reflect.get(process.registry, 'releaseQueue') as Promise<void>);
}

async function roomRecord(tx: TransactionSql, roomId: string): Promise<RoomRecord> {
  const row = await roomsRepository.byId(tx, roomId);
  assert.ok(row !== null);
  return recordFromRow(row);
}

describe('P15 / ADR 0013: two API processes never both deal one room', databaseOptions, () => {
  // `expire` here is a process frozen past the TTL with its timers stopped, so the other may open while
  // it still holds a table. That window is `ownership.ts`'s, and the timeline test below covers the rest.
  it('two registries over one room follow the lease, and a frozen holder is fenced at its next heartbeat (proved, exhaustive over 547 listed interleavings)', async (t) => {
    await inRollback(async (tx) => {
      const roomId = await practiceRoomRow(tx, 'Registry');
      const record = await roomRecord(tx, roomId);
      let sequences = 0;
      let refusedOpens = 0;
      let fencings = 0;
      // Up to three operations, then every two-operation continuation of an abandoned lease, a lease
      // taken over, and a closed room, which is where a fencing and a restarted fence live.
      const [openA, closeA, openB, expire] = [0, 2, 3, 6].map((index) => pick(REGISTRY_OPS, index)) as [
        RegistryOp,
        RegistryOp,
        RegistryOp,
        RegistryOp,
      ];
      const listed = [
        ...sequencesOf(REGISTRY_OPS, 3),
        ...[
          [openA, expire],
          [openA, expire, openB],
          [openA, closeA],
        ].flatMap((prefix) =>
          [...sequencesOf(REGISTRY_OPS, 2)]
            .filter((tail) => tail.length === 2)
            .map((tail) => [...prefix, ...tail]),
        ),
      ];
      for (const sequence of listed) {
        sequences += 1;
        await tx`delete from prl.room_ownership where room_id = ${roomId}`;
        const processes = new Map(OWNERS.map((owner) => [owner, leaseProcess(tx, owner)]));
        const model: LeaseModel = { holder: null };
        const serving = new Map<Owner, number | null>(OWNERS.map((owner) => [owner, null]));
        const trail: string[] = [];
        for (const op of sequence) {
          trail.push(op.kind === 'expire' ? 'expire' : `${op.kind}${op.owner === OWNERS[0] ? 'A' : 'B'}`);
          const label = trail.join(', ');
          if (op.kind === 'expire') {
            if (model.holder !== null) model.holder.renewing = false;
            await stopRenewing(tx, roomId);
          } else {
            const process = processes.get(op.owner);
            assert.ok(process !== undefined);
            const mine = serving.get(op.owner) ?? null;
            if (op.kind === 'open') {
              const expected = mine ?? modelAcquire(model, op.owner);
              const opened = await process.registry.open({ record }).then(
                () => true,
                (error: unknown) => {
                  assert.ok(
                    error instanceof AppError && error.code === 'room_owned_elsewhere',
                    String(error),
                  );
                  return false;
                },
              );
              assert.equal(opened, expected !== null, `${label}: open`);
              if (expected === null) refusedOpens += 1;
              serving.set(op.owner, expected);
            } else if (op.kind === 'heartbeat') {
              await process.registry.heartbeatLeases();
              if (mine !== null) {
                // A renewal that names this owner keeps the room; one that does not means it was fenced.
                if (model.holder?.owner === op.owner) model.holder.renewing = true;
                else {
                  serving.set(op.owner, null);
                  fencings += 1;
                }
              }
            } else {
              process.registry.close(roomId);
              await releasesSettled(process);
              if (mine !== null && model.holder?.owner === op.owner && model.holder.fence === mine) {
                model.holder = null;
              }
              serving.set(op.owner, null);
            }
          }
          const row = await leaseRow(tx, roomId);
          const holder =
            model.holder === null ? null : { owner: model.holder.owner, fence: model.holder.fence };
          assert.deepEqual(row, holder, `${label}: the lease row`);
          let confirmed = 0;
          for (const [owner, process] of processes) {
            const fence = serving.get(owner) ?? null;
            assert.equal(process.registry.get(roomId) !== null, fence !== null, `${label}: ${owner} serving`);
            assert.equal(process.registry.leaseFor(roomId)?.fence ?? null, fence, `${label}: ${owner} lease`);
            if (row !== null && fence !== null && row.owner === owner && row.fence === fence) confirmed += 1;
          }
          assert.ok(confirmed <= 1, `${label}: two processes hold the lease the database names`);
        }
        for (const process of processes.values()) await process.registry.heartbeatLeases();
        const dealing = [...processes.values()].filter((process) => process.registry.get(roomId) !== null);
        assert.ok(dealing.length <= 1, `${trail.join(', ')}: two processes deal one room after a heartbeat`);
        for (const process of processes.values()) await process.registry.shutdown();
      }
      assert.equal(sequences, 1 + 7 + 49 + 343 + 3 * 49);
      t.diagnostic(`${refusedOpens} refused opens, ${fencings} fencings`);
      assert.deepEqual({ refusedOpens, fencings }, { refusedOpens: 41, fencings: 13 }, 'both were reached');
    });
  });

  it('two opens of one room in one process build one table on one lease (example, both started before either ends)', async () => {
    await inRollback(async (tx) => {
      const record = await roomRecord(tx, await practiceRoomRow(tx, 'Twice'));
      const process = leaseProcess(tx, OWNERS[0]);
      const [first, second] = await Promise.all([
        process.registry.open({ record }),
        process.registry.open({ record }),
      ]);
      assert.equal(first, second, 'two live tables were built for one room');
      assert.deepEqual(
        await leaseRow(tx, record.id),
        { owner: OWNERS[0], fence: 1 },
        'the lease was taken twice',
      );
      await process.registry.shutdown();
    });
  });

  it('a heartbeat judges only the leases it asked about (proved, exhaustive over 3 listed interleavings in its round trip)', async () => {
    await inRollback(async (tx) => {
      const gaps = new Gaps();
      const wrap = (ownership: RoomOwnership): RoomOwnership => ({
        ...ownership,
        heartbeat: async (roomIds) => {
          const renewed = await ownership.heartbeat(roomIds);
          await gaps.at('after:heartbeat');
          return renewed;
        },
      });
      const listed = ['open another room', 'close and re-open the room', 'close the room'] as const;
      for (const interleaving of listed) {
        const first = await roomRecord(tx, await practiceRoomRow(tx, 'Beat'));
        const second = await roomRecord(tx, await practiceRoomRow(tx, 'Beat'));
        const process = leaseProcess(tx, OWNERS[0], wrap);
        await process.registry.open({ record: first });
        gaps.arm('after:heartbeat', async () => {
          if (interleaving === 'open another room') await process.registry.open({ record: second });
          else {
            process.registry.close(first.id);
            await releasesSettled(process);
            if (interleaving === 'close and re-open the room') await process.registry.open({ record: first });
          }
        });
        await process.registry.heartbeatLeases();
        assert.deepEqual(gaps.fired, ['after:heartbeat'], `${interleaving}: the gap never ran`);
        gaps.clear();
        assert.deepEqual(
          process.evictions,
          [],
          `${interleaving}: a lease the beat never asked about was judged`,
        );
        for (const record of [first, second]) {
          const row = await leaseRow(tx, record.id);
          const served = process.registry.get(record.id) !== null;
          assert.equal(
            served,
            row !== null,
            `${interleaving}: ${record.id} served without a lease, or leased unserved`,
          );
          if (served) assert.equal(process.registry.leaseFor(record.id)?.fence, row?.fence, interleaving);
        }
        // The next beat renews whatever is served, so nothing served goes unrenewed.
        await process.registry.heartbeatLeases();
        assert.deepEqual(process.evictions, [], `${interleaving}: the following beat evicted a served room`);
        await process.registry.shutdown();
      }
    });
  });

  it('with both processes running their timers, at most one serves the room at each listed instant and after the other process opens (proved, exhaustive over 21 listed timelines: 3 outages x 7 arrival times)', async (t) => {
    await inRollback(async (tx) => {
      const roomId = await practiceRoomRow(tx, 'Timeline');
      const record = await roomRecord(tx, roomId);
      const [holder, taker] = OWNERS;
      const outages = ['none', 'heartbeats', 'heartbeats and releases'] as const;
      const arrivals = [10_000, 19_999, 20_000, 29_999, 30_000, 30_001, 35_000];
      const steps = [
        5_000, 10_000, 15_000, 19_999, 20_000, 25_000, 29_999, 30_000, 30_001, 35_000, 40_000, 45_000,
      ];
      let timelines = 0;
      let selfEvictions = 0;
      let refusedOpens = 0;
      let takeovers = 0;
      let freshLeases = 0;
      for (const outage of outages) {
        for (const arrival of arrivals) {
          timelines += 1;
          await tx`delete from prl.room_ownership where room_id = ${roomId}`;
          const beats: Promise<unknown>[] = [];
          let cut = false;
          // The holder's database calls fail from the moment it has opened; the other's never do.
          const watched =
            (failing: boolean) =>
            (ownership: RoomOwnership): RoomOwnership => ({
              ...ownership,
              heartbeat: (roomIds) => {
                const beat =
                  failing && cut ? Promise.reject(new Error('unreachable')) : ownership.heartbeat(roomIds);
                beats.push(beat);
                return beat;
              },
              release: (id, fence) =>
                failing && cut && outage === 'heartbeats and releases'
                  ? Promise.reject(new Error('unreachable'))
                  : ownership.release(id, fence),
            });
          const processes = [
            leaseProcess(tx, holder, watched(outage !== 'none')),
            leaseProcess(tx, taker, watched(false)),
          ] as const;
          await processes[0].registry.open({ record });
          cut = true;

          // The rule as an operator states it, on one timeline in milliseconds since the holder opened.
          let row: { owner: Owner; fence: number; acquired: number; renewed: number } | null = {
            owner: holder,
            fence: 1,
            acquired: 0,
            renewed: 0,
          };
          const serving = new Map<Owner, boolean>([
            [holder, true],
            [taker, false],
          ]);
          const confirmed = new Map<Owner, number>([[holder, 0]]);
          const due = new Map<Owner, number | null>([
            [holder, RULE_BEAT_MS],
            [taker, null],
          ]);
          const expectedEvictions: EvictionReason[] = [];
          let now = 0;
          const check = async (label: string): Promise<void> => {
            const live = processes.filter((process) => process.registry.get(roomId) !== null);
            assert.ok(live.length <= 1, `${label}: two processes serve one room`);
            for (const process of processes) {
              assert.equal(
                process.registry.get(roomId) !== null,
                serving.get(process.owner),
                `${label}: ${process.owner} serving`,
              );
            }
            assert.deepEqual(
              processes[0].evictions.map((entry) => entry.reason),
              expectedEvictions,
              `${label}: the holder's evictions`,
            );
            assert.deepEqual(
              await leaseRow(tx, roomId),
              row === null ? null : { owner: row.owner, fence: row.fence },
              `${label}: the lease row`,
            );
          };

          for (const at of steps) {
            const label = `${outage} failing, other process opens at ${arrival} ms; ${at} ms`;
            for (const process of processes) process.clock.advance(at - now);
            now = at;
            await Promise.allSettled(beats.splice(0));
            await new Promise((resolve) => setImmediate(resolve));
            for (const process of processes) await releasesSettled(process);
            // A beat comes due 5 s after the last one ran, and only while a lease is held.
            for (const owner of OWNERS) {
              const next = due.get(owner) ?? null;
              if (next === null || next > at) continue;
              if (owner === taker || outage === 'none') {
                if (row?.owner === owner) {
                  row.renewed = at;
                  confirmed.set(owner, at);
                } else serving.set(owner, false);
              } else if (at - (confirmed.get(owner) ?? 0) >= RULE_SELF_EVICT_MS) {
                serving.set(owner, false);
                expectedEvictions.push('lease_expired');
                selfEvictions += 1;
                if (outage === 'heartbeats' && row?.owner === owner) row = null;
              }
              due.set(owner, serving.get(owner) === true ? at + RULE_BEAT_MS : null);
            }
            // A real renewal stamps `clock_timestamp()`, so the row is put back on this timeline.
            if (row !== null) {
              await ageLease(tx, roomId, { acquired: at - row.acquired, renewed: at - row.renewed });
            }
            await check(label);
            if (at !== arrival) continue;

            const free: boolean = row === null || at - row.renewed > RULE_TTL_MS;
            const opened = await processes[1].registry.open({ record }).then(
              () => true,
              (error: unknown) => {
                assert.ok(error instanceof AppError && error.code === 'room_owned_elsewhere', String(error));
                return false;
              },
            );
            assert.equal(opened, free, `${label}: the other process's open`);
            if (free) {
              if (row === null) freshLeases += 1;
              else takeovers += 1;
              row = { owner: taker, fence: row === null ? 1 : row.fence + 1, acquired: at, renewed: at };
              serving.set(taker, true);
              confirmed.set(taker, at);
              due.set(taker, at + RULE_BEAT_MS);
            } else refusedOpens += 1;
            await check(`${label}, after the other process's open`);
          }
          cut = false;
          for (const process of processes) await process.registry.shutdown();
        }
      }
      assert.equal(timelines, 3 * 7);
      t.diagnostic(
        `${selfEvictions} self-evictions, ${refusedOpens} refused opens, ${takeovers} takeovers, ${freshLeases} fresh leases`,
      );
      assert.deepEqual(
        { selfEvictions, refusedOpens, takeovers, freshLeases },
        { selfEvictions: 14, refusedOpens: 14, takeovers: 2, freshLeases: 5 },
        'eviction, refusal, takeover and a lease freed by the release were all reached',
      );
    });
  });

  it('a release queued behind a slow one never frees a lease taken after it (proved, exhaustive over 295 listed interleavings)', async (t) => {
    await inRollback(async (tx) => {
      const roomId = await practiceRoomRow(tx, 'Queued');
      const record = await roomRecord(tx, roomId);
      const blocker = await roomRecord(tx, await practiceRoomRow(tx, 'Blocker'));
      type QueueOp =
        | { readonly kind: 'open' | 'close'; readonly owner: Owner }
        | { readonly kind: 'expire' }
        | { readonly kind: 'flush' };
      const ops: readonly QueueOp[] = [
        ...OWNERS.flatMap((owner): QueueOp[] => [
          { kind: 'open', owner },
          { kind: 'close', owner },
        ]),
        { kind: 'expire' },
        { kind: 'flush' },
      ];
      const [openB, expire] = [pick(ops, 2), pick(ops, 4)];
      // Up to three operations, then every two-operation continuation of a takeover, which is where the
      // room is closed by the other process and re-opened at a restarted fence.
      const listed = [
        ...sequencesOf(ops, 3),
        ...[...sequencesOf(ops, 2)]
          .filter((tail) => tail.length === 2)
          .map((tail) => [expire, openB, ...tail]),
      ];
      let sequences = 0;
      let heldSkips = 0;
      let restartedFenceSkips = 0;
      let staleNoops = 0;
      for (const sequence of [...listed]) {
        sequences += 1;
        await tx`delete from prl.room_ownership where room_id in (${roomId}, ${blocker.id})`;
        let gateOpen = false;
        let openGate = (): void => undefined;
        const gate = new Promise<void>((resolve) => {
          openGate = resolve;
        });
        // A slow DELETE: every release waits on the gate, so a later one's callback has not started.
        const slow = (ownership: RoomOwnership): RoomOwnership => ({
          ...ownership,
          release: async (id, fence) => {
            if (!gateOpen) await gate;
            return ownership.release(id, fence);
          },
        });
        const processes = new Map<Owner, Process>([
          [OWNERS[0], leaseProcess(tx, OWNERS[0], slow)],
          [OWNERS[1], leaseProcess(tx, OWNERS[1])],
        ]);
        const a = processes.get(OWNERS[0]);
        assert.ok(a !== undefined);
        await a.registry.open({ record: blocker });
        a.registry.close(blocker.id);
        await a.registry.open({ record });
        a.registry.close(roomId);

        const model: LeaseModel = { holder: { owner: OWNERS[0], fence: 1, renewing: true } };
        const serving = new Map<Owner, number | null>(OWNERS.map((owner) => [owner, null]));
        let queued: number[] = [1];
        const trail: string[] = ['openA', 'closeA (queued)'];
        const flush = async (): Promise<void> => {
          if (gateOpen) return;
          gateOpen = true;
          openGate();
          await releasesSettled(a);
          // A queued release names one generation, and never touches a room this process holds again.
          for (const fence of queued) {
            const mine = serving.get(OWNERS[0]) ?? null;
            const named = model.holder?.owner === OWNERS[0] && model.holder.fence === fence;
            if (mine !== null) {
              heldSkips += 1;
              if (named) restartedFenceSkips += 1;
            } else if (named) model.holder = null;
            else staleNoops += 1;
          }
          queued = [];
        };
        const check = async (label: string): Promise<void> => {
          const row = await leaseRow(tx, roomId);
          const holder =
            model.holder === null ? null : { owner: model.holder.owner, fence: model.holder.fence };
          assert.deepEqual(row, holder, `${label}: the lease row`);
          for (const [owner, process] of processes) {
            const fence = serving.get(owner) ?? null;
            assert.equal(process.registry.get(roomId) !== null, fence !== null, `${label}: ${owner} serving`);
            assert.equal(process.registry.leaseFor(roomId)?.fence ?? null, fence, `${label}: ${owner} lease`);
          }
        };
        await check(trail.join(', '));
        for (const op of sequence) {
          const who = op.kind === 'open' || op.kind === 'close' ? (op.owner === OWNERS[0] ? 'A' : 'B') : '';
          trail.push(`${op.kind}${who}`);
          const label = trail.join(', ');
          if (op.kind === 'expire') {
            if (model.holder !== null) model.holder.renewing = false;
            await stopRenewing(tx, roomId);
          } else if (op.kind === 'flush') {
            await flush();
          } else {
            const process = processes.get(op.owner);
            assert.ok(process !== undefined);
            const mine = serving.get(op.owner) ?? null;
            if (op.kind === 'open') {
              const expected = mine ?? modelAcquire(model, op.owner);
              const opened = await process.registry.open({ record }).then(
                () => true,
                (error: unknown) => {
                  assert.ok(
                    error instanceof AppError && error.code === 'room_owned_elsewhere',
                    String(error),
                  );
                  return false;
                },
              );
              assert.equal(opened, expected !== null, `${label}: open`);
              serving.set(op.owner, expected);
            } else {
              process.registry.close(roomId);
              serving.set(op.owner, null);
              if (process === a && !gateOpen) {
                if (mine !== null) queued.push(mine);
              } else {
                await releasesSettled(process);
                if (mine !== null && model.holder?.owner === op.owner && model.holder.fence === mine) {
                  model.holder = null;
                }
              }
            }
          }
          await check(label);
        }
        trail.push('flush');
        await flush();
        await check(trail.join(', '));
        assert.equal(await leaseRow(tx, blocker.id), null, `${trail.join(', ')}: the slow release never ran`);
        for (const process of processes.values()) await process.registry.shutdown();
      }
      assert.equal(sequences, 1 + 6 + 36 + 216 + 36);
      t.diagnostic(
        `${heldSkips} releases skipped for a held room, ${restartedFenceSkips} at a restarted fence, ${staleNoops} stale`,
      );
      assert.deepEqual(
        { heldSkips, restartedFenceSkips, staleNoops },
        { heldSkips: 75, restartedFenceSkips: 1, staleNoops: 61 },
        'a held room, a restarted fence and a stale generation were all reached',
      );
    });
  });
});

const FRIENDS_TABLE = {
  name: 'Private table',
  maxSeats: 6,
  smallBlind: 5,
  bigBlind: 10,
  startingStack: 700,
  actionTimeoutSeconds: 60,
};

/** The shape `retirePracticeTables` treats as a practice table: every chair but one is a bot. */
const PRACTICE_TABLE = {
  ...FRIENDS_TABLE,
  maxSeats: 2,
  startingStack: 400,
  bots: [{ profile: 'nit', count: 1 }],
};

async function createTable(
  test: Harness,
  token: string,
  body: object,
): Promise<{ readonly id: string; readonly inviteCode: string }> {
  const created = await test.send(token, 'POST', '/api/v1/rooms', body);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const room = Reflect.get(created.body as object, 'room') as object;
  return {
    id: String(Reflect.get(room, 'id')),
    inviteCode: String(Reflect.get(created.body as object, 'inviteCode')),
  };
}

async function unitsOf(tx: TransactionSql, userId: string): Promise<number> {
  return (await usersRepository.readUnits(tx, userId)).units;
}

async function liveMembership(
  tx: TransactionSql,
  roomId: string,
  userId: string,
): Promise<{ seat: number | null; sat: boolean } | null> {
  const rows = await tx<{ seat: number | null; sat: boolean }[]>`
    select seat, first_seated_at is not null as sat
      from prl.room_members
     where room_id = ${roomId} and user_id = ${userId} and left_at is null
  `;
  return rows[0] === undefined ? null : { seat: rows[0].seat, sat: rows[0].sat };
}

/** The points of `sitAtTable` another tab can land between, in the order the sit reaches them. */
const SIT_POINTS = [
  'before:memberOf',
  'after:memberOf',
  'before:seatMember',
  'inside:seatMember',
  'after:seatMember',
  'before:recordFirstSit',
  'after:recordFirstSit',
] as const;

const OTHER_TAB = ['leave', 'leave and rejoin', 'stand', 'sit at another seat'] as const;

async function attempt(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

describe('P14 / P16 / invariants 18 and 20: a sit, raced by another tab', databaseOptions, () => {
  it('the durable seat, the roster and the units follow the sit that happened (proved, exhaustive over 30 listed interleavings)', async (t) => {
    await inRollback(async (rawTx) => {
      const test = await harness(rawTx);
      const tx = test.tx;
      const owner = await test.learner('Owner');
      let cases = 0;
      let refused = 0;
      let counted = 0;
      const plans: { point: string; other: string }[] = [{ point: 'none', other: 'none' }];
      for (const point of SIT_POINTS) for (const other of OTHER_TAB) plans.push({ point, other });
      for (const plan of [...plans, { point: 'held by a leaver mid-hand', other: 'none' }]) {
        cases += 1;
        const label = `${plan.other} at ${plan.point}`;
        const table = await createTable(test, owner.token, FRIENDS_TABLE);
        const learner = await test.learner('Learner');
        const principal = { userId: learner.userId, displayName: 'Learner' };
        await test.registry.joinByInviteCode(principal, table.inviteCode);
        const room = test.registry.get(table.id);
        assert.ok(room !== null);
        if (plan.point === 'held by a leaver mid-hand') {
          // A leaver keeps the live chair until the hand settles, while the durable seat is already free.
          const friend = await test.learner('Friend');
          const friendly = { userId: friend.userId, displayName: 'Friend' };
          await test.registry.joinByInviteCode(friendly, table.inviteCode);
          await test.registry.sitAtTable(table.id, { userId: owner.userId, displayName: 'Owner' }, 0);
          await test.registry.sitAtTable(table.id, friendly, 2);
          // A third player, so the hand outlives the leaver's fold.
          const third = await test.learner('Third');
          const thirdly = { userId: third.userId, displayName: 'Third' };
          await test.registry.joinByInviteCode(thirdly, table.inviteCode);
          await test.registry.sitAtTable(table.id, thirdly, 4);
          await room.table.startHand();
          await test.registry.leaveRoom(table.id, friend.userId);
          assert.ok(room.table.handInProgress && room.table.seatOf(friend.userId) === 2, `${label}: setup`);
        }
        let rejoined = false;
        const otherTab = async (): Promise<void> => {
          if (plan.other === 'leave' || plan.other === 'leave and rejoin') {
            await attempt(() => test.registry.leaveRoom(table.id, learner.userId));
            if (plan.other === 'leave and rejoin') {
              await test.registry.joinByInviteCode(principal, table.inviteCode);
              rejoined = true;
            }
          } else if (plan.other === 'stand') {
            await attempt(() => test.registry.standFromTable(table.id, learner.userId));
          } else {
            await attempt(() => test.registry.sitAtTable(table.id, principal, 3));
          }
        };
        if (plan.point !== 'none' && plan.point !== 'held by a leaver mid-hand')
          test.gaps.arm(plan.point, otherTab);
        const outcome = await attempt(() => test.registry.sitAtTable(table.id, principal, 2));
        if (plan.point !== 'none' && plan.point !== 'held by a leaver mid-hand') {
          assert.deepEqual(test.gaps.fired, [plan.point], `${label}: the other tab never ran in the gap`);
        }
        test.gaps.clear();
        if (outcome !== 'ok') refused += 1;
        if (plan.point === 'none') assert.equal(outcome, 'ok', label);
        if (plan.point === 'held by a leaver mid-hand') assert.equal(outcome, 'seat_taken', label);

        // A player's view of what happened, read from the live table, never from the rows.
        const liveSeat = room.table.seatOf(learner.userId);
        const onRoster = room.member(learner.userId) !== null;
        const readAfterTheRejoin = rejoined && plan.point !== 'before:memberOf';
        const satOnThisMembership = liveSeat !== null || (outcome === 'ok' && !readAfterTheRejoin);
        const expectedUnits = onRoster && satOnThisMembership ? FRIENDS_TABLE.startingStack : 1_000;
        if (expectedUnits !== 1_000) counted += 1;

        const row = await liveMembership(tx, table.id, learner.userId);
        assert.equal(row !== null, onRoster, `${label}: the roster and the live membership disagree`);
        assert.equal(row?.seat ?? null, liveSeat, `${label}: the durable seat is not the live one`);
        assert.equal(await unitsOf(tx, learner.userId), expectedUnits, `${label}: units`);
        if (plan.other === 'sit at another seat' && outcome === 'ok') {
          assert.ok(liveSeat === 2 || liveSeat === 3, `${label}: neither sit holds a chair`);
        }
        if (room.table.handInProgress) await drain(test);
        await room.archiveSettled();
        test.registry.close(table.id);
      }
      t.diagnostic(`${cases} interleavings: ${refused} sits refused, ${counted} counted toward units`);
      assert.equal(cases, 1 + SIT_POINTS.length * OTHER_TAB.length + 1);
      assert.deepEqual({ refused, counted }, { refused: 14, counted: 17 }, 'both were reached');
      assert.deepEqual(test.problems, [], 'nothing was reported as a failure to write');
      await test.close();
    });
  });
});

describe('P14: rooms.seatMember on its own', databaseOptions, () => {
  it('a membership that leaves between the seat write and its read back is not seated (proved, the one listed gap)', async () => {
    await inRollback(async (rawTx) => {
      // `sitAtTable` re-checks the roster, which hides this gap, so the repository is held to it directly.
      const gaps = new Gaps();
      const tx = gappedSql(rawTx, gaps);
      const owner = await usersRepository.createGuest(tx, { displayName: 'Owner' });
      const learner = await usersRepository.createGuest(tx, { displayName: 'Learner' });
      const { room } = await roomsRepository.create(tx, { ...FRIENDS_TABLE, ownerUserId: owner.id });
      await roomsRepository.addMember(tx, { roomId: room.id, userId: learner.id });
      gaps.arm('inside:seatMember', async () => {
        await roomsRepository.removeMember(tx, room.id, learner.id);
      });
      const outcome = await attempt(() => roomsRepository.seatMember(tx, room.id, learner.id, 2));
      assert.deepEqual(gaps.fired, ['inside:seatMember'], 'the leave never ran in the gap');
      assert.equal(outcome, 'not_room_member', 'a membership that had left was handed back as seated');
    });
  });
});

type UnitOp = 'new practice table' | 'new friends table' | 'sit' | 'stand' | 'leave';
const UNIT_OPS: readonly UnitOp[] = ['new practice table', 'new friends table', 'sit', 'stand', 'leave'];

interface TableModel {
  readonly id: string;
  readonly practice: boolean;
  readonly stack: number;
  open: boolean;
  member: boolean;
  seated: boolean;
  sat: boolean;
}

/** Units as the header states them: the chips at every open table the learner sat at, else the allowance. */
function unitsByTheRule(tables: readonly TableModel[]): number {
  const counted = tables.filter((table) => table.open && table.member && table.sat);
  return counted.length === 0 ? 1_000 : counted.reduce((sum, table) => sum + table.stack, 0);
}

describe('P16 / invariant 20: units are the stacks of tables the learner sat at', databaseOptions, () => {
  it('units, retirement and the live tables follow the script (proved, exhaustive over the 156 listed sequences of length <= 3 of the five seating operations; no hand is dealt, so every stack is a starting stack)', async (t) => {
    await inRollback(async (rawTx) => {
      const test = await harness(rawTx);
      let sequences = 0;
      let retired = 0;
      let countedSat = 0;
      for (const sequence of sequencesOf(UNIT_OPS, 3)) {
        sequences += 1;
        const learner = await test.learner('Learner');
        const principal = { userId: learner.userId, displayName: 'Learner' };
        const tables: TableModel[] = [];
        const trail: string[] = [];
        for (const op of sequence) {
          trail.push(op);
          const label = trail.join(', ');
          const latest = tables.at(-1);
          if (op === 'new practice table' || op === 'new friends table') {
            const practice = op === 'new practice table';
            const made = await createTable(test, learner.token, practice ? PRACTICE_TABLE : FRIENDS_TABLE);
            if (practice) {
              for (const table of tables) {
                if (table.practice && table.open) {
                  table.open = false;
                  table.seated = false;
                  retired += 1;
                }
              }
            }
            const stack = practice ? PRACTICE_TABLE.startingStack : FRIENDS_TABLE.startingStack;
            tables.push({
              id: made.id,
              practice,
              stack,
              open: true,
              member: true,
              seated: false,
              sat: false,
            });
          } else if (latest === undefined) {
            continue;
          } else {
            // The learner owns every table here, and an owner may always leave an open table again.
            const allowed =
              latest.open &&
              (op === 'sit' ? latest.member && !latest.seated : op === 'stand' ? latest.seated : true);
            const outcome = await attempt(() =>
              op === 'sit'
                ? test.registry.sitAtTable(latest.id, principal, 0)
                : op === 'stand'
                  ? test.registry.standFromTable(latest.id, learner.userId)
                  : test.registry.leaveRoom(latest.id, learner.userId),
            );
            assert.equal(outcome === 'ok', allowed, `${label}: ${outcome}`);
            if (allowed && op === 'sit') {
              latest.seated = true;
              latest.sat = true;
            }
            if (allowed && op === 'stand') latest.seated = false;
            if (allowed && op === 'leave') {
              latest.member = false;
              latest.seated = false;
            }
          }
          const expected = unitsByTheRule(tables);
          if (expected !== 1_000) countedSat += 1;
          assert.equal(await unitsOf(test.tx, learner.userId), expected, `${label}: units`);
          for (const table of tables) {
            const status = (await roomsRepository.byId(test.tx, table.id))?.status;
            assert.equal(status === 'closed', !table.open, `${label}: ${table.id} status ${status}`);
            const live = test.registry.get(table.id);
            assert.equal(
              live !== null,
              table.open,
              `${label}: a closed table is still live, or an open one gone`,
            );
            assert.equal(
              live?.table.seatOf(learner.userId) ?? null,
              table.seated ? 0 : null,
              `${label}: live seat`,
            );
            if (table.open) {
              const row = await liveMembership(test.tx, table.id, learner.userId);
              assert.equal(row?.seat ?? null, table.seated ? 0 : null, `${label}: the durable seat`);
            }
          }
        }
      }
      t.diagnostic(
        `${sequences} sequences, ${retired} tables retired, ${countedSat} steps with sat tables counted`,
      );
      assert.equal(sequences, 1 + 5 + 25 + 125);
      assert.deepEqual({ retired, countedSat }, { retired: 15, countedSat: 31 }, 'both were reached');
      assert.deepEqual(test.problems, []);
      await test.close();
    });
  });
});

/** Migration 0009's two CHECKs as the log reads them: a reason only on an automatic row, and one of two. */
async function checkAutomaticReasonCheck(tx: TransactionSql, handId: string): Promise<void> {
  let cases = 0;
  for (const automatic of [false, true]) {
    for (const reason of [null, 'timeout', 'departed', 'clock']) {
      cases += 1;
      const allowed = reason === null || (automatic && (reason === 'timeout' || reason === 'departed'));
      let stored = true;
      try {
        await inSavepoint(tx, async (sp) => {
          await sp`
            insert into prl.hand_actions (
              id, hand_id, sequence, street, seat, action_type, action_to,
              amount_paid, bet_level_after, pot_after, was_automatic, automatic_reason, action_id
            )
            values (
              ${newHandActionId()}, ${handId}, ${1_000 + cases}, 'river', 0, 'check', null,
              0, 0, 0, ${automatic}, ${reason}, null
            )
          `;
        });
      } catch (error) {
        if (!isCheckViolation(error)) throw error;
        stored = false;
      }
      assert.equal(stored, allowed, `was_automatic ${automatic}, automatic_reason ${reason}`);
    }
  }
  assert.equal(cases, 8);
}

/** The points of `retirePracticeTables` a friend's join or a re-open can land between. */
const RETIRE_POINTS = [
  'before:listForUser',
  'before:membersOfRooms',
  'before:closePracticeTable',
  'after:closePracticeTable',
] as const;

describe('P16 / P01 / invariant 21: retiring a practice table', databaseOptions, () => {
  it('never closes a table another person joined, and a refused join finds it closed (proved, exhaustive over 4 listed interleavings)', async () => {
    await inRollback(async (rawTx) => {
      const test = await harness(rawTx);
      for (const point of RETIRE_POINTS) {
        const learner = await test.learner('Learner');
        const friend = await test.learner('Friend');
        const friendly = { userId: friend.userId, displayName: 'Friend' };
        const old = await createTable(test, learner.token, PRACTICE_TABLE);
        // Leaving frees the one human chair, so a friend can take it while the table is still practice-shaped.
        await test.registry.leaveRoom(old.id, learner.userId);
        let joined = 'not run';
        test.gaps.arm(point, async () => {
          joined = await attempt(() => test.registry.joinByInviteCode(friendly, old.inviteCode));
        });
        await createTable(test, learner.token, PRACTICE_TABLE);
        assert.deepEqual(test.gaps.fired, [point], `${point}: the join never ran in the gap`);
        test.gaps.clear();
        const status = (await roomsRepository.byId(test.tx, old.id))?.status;
        const friendMember = (await liveMembership(test.tx, old.id, friend.userId)) !== null;
        if (joined === 'ok') {
          assert.equal(status, 'open', `${point}: a table with a friend at it was retired`);
          assert.ok(
            friendMember && test.registry.get(old.id) !== null,
            `${point}: the friend lost the table`,
          );
          assert.equal(await attempt(() => test.registry.sitAtTable(old.id, friendly, 0)), 'ok', point);
        } else {
          assert.equal(joined, 'room_closed', `${point}: the join was refused for another reason`);
          assert.equal(status, 'closed', `${point}: refused, yet the table is open`);
          assert.ok(!friendMember && test.registry.get(old.id) === null, point);
        }
      }
      await test.close();
    });
  });

  it('a re-open racing the retirement leaves no live table for a closed row (proved over 3 listed interleavings, plus 3 examples raced by the scheduler)', async () => {
    await inRollback(async (rawTx) => {
      const test = await harness(rawTx);
      const points = ['before:listForUser', 'before:closePracticeTable', 'after:closePracticeTable'] as const;
      for (const point of points) {
        for (const style of ['to completion', 'started, then raced'] as const) {
          const label = `re-open ${style} at ${point}`;
          const learner = await test.learner('Learner');
          const old = await createTable(test, learner.token, PRACTICE_TABLE);
          // Out of memory with its row open, as after a restart.
          test.registry.close(old.id);
          let reopening: Promise<string> = Promise.resolve('not run');
          test.gaps.arm(point, async () => {
            reopening = attempt(() => test.registry.openForMember(old.id, learner.userId));
            if (style === 'to completion') await reopening;
          });
          await createTable(test, learner.token, PRACTICE_TABLE);
          const reopened = await reopening;
          await drain(test, 1_000, 3);
          assert.deepEqual(test.gaps.fired, [point], `${label}: the re-open never ran`);
          test.gaps.clear();
          const status = (await roomsRepository.byId(test.tx, old.id))?.status;
          assert.equal(status, 'closed', `${label}: the old practice table was not retired`);
          assert.equal(
            test.registry.get(old.id),
            null,
            `${label}: a closed row has a live table (${reopened})`,
          );
          assert.ok(['ok', 'room_not_found_or_not_permitted'].includes(reopened), `${label}: ${reopened}`);
        }
      }
      assert.deepEqual(test.problems, []);
      await test.close();
    });
  });

  it('a hand in progress is played out on every street it is retired at, and the fold says why (examples, 4 streets, each reached by construction)', async () => {
    await inRollback(async (rawTx) => {
      const test = await harness(rawTx);
      const threeHanded = {
        ...PRACTICE_TABLE,
        maxSeats: 3,
        startingStack: 1_000,
        bots: [{ profile: 'calling-station', count: 2 }],
      };
      for (const street of ['preflop', 'flop', 'turn', 'river'] as const) {
        const learner = await test.learner('Learner');
        const made = await createTable(test, learner.token, threeHanded);
        const room = test.registry.get(made.id);
        assert.ok(room !== null);
        await test.registry.sitAtTable(made.id, { userId: learner.userId, displayName: 'Learner' }, 0);
        await room.table.startHand();
        // Every seat, bots included, checks or calls with the clock stopped, so the street is reached by
        // construction rather than by a bot's choice. The bots play on their own after the retire.
        for (let guard = 0; guard < 40; guard += 1) {
          const view = actorView(room.table);
          const acting = view.seats.find((seat) => seat.isSelf);
          if (acting?.playerId === learner.userId && view.street === street) break;
          const passive = view.legalActions.some((legal) => legal.type === 'check') ? 'check' : 'call';
          assert.ok(acting !== undefined);
          await room.table.submitAction(acting.playerId, {
            action: { type: passive },
            actionId: `act_${view.handId}_${view.actionSequence}`,
            expectedSequence: view.actionSequence,
          });
        }
        const before = actorView(room.table);
        const label = `retired at the learner's turn on the ${street}`;
        assert.equal(before.street, street, `${label}: not reached`);
        const stackAtRetire = before.seats.find((seat) => seat.isSelf)?.stack;
        const handId = before.handId;
        const failedBefore = test.metrics.handsFailed.get({ reason: 'room_closed' });

        await createTable(test, learner.token, PRACTICE_TABLE);
        await drain(test);
        await room.archiveSettled();

        assert.equal(test.registry.get(made.id), null, `${label}: the live table outlived its hand`);
        assert.equal(
          test.metrics.handsFailed.get({ reason: 'room_closed' }),
          failedBefore,
          `${label}: paged`,
        );
        const hand = await test.tx<{ completed: boolean; abandoned: string | null; status: string }[]>`
          select h.completed_at is not null as completed, h.result ->> 'abandoned' as abandoned, s.status
            from prl.hands h
            join prl.hand_seats s on s.hand_id = h.id and s.user_id = ${learner.userId}
           where h.id = ${handId}
        `;
        assert.deepEqual(
          hand.map((row) => ({ ...row })),
          [{ completed: true, abandoned: null, status: 'folded' }],
          label,
        );
        // The learner stood up holding cards, so the server folded for them, and the row says why.
        const folds = await test.tx<{ automatic: boolean; reason: string | null }[]>`
          select a.was_automatic as automatic, a.automatic_reason as reason
            from prl.hand_actions a
            join prl.hand_seats s on s.hand_id = a.hand_id and s.seat = a.seat
           where a.hand_id = ${handId} and s.user_id = ${learner.userId} and a.action_type = 'fold'
        `;
        assert.deepEqual(
          folds.map((row) => ({ ...row })),
          [{ automatic: true, reason: 'departed' }],
          `${label}: the fold row`,
        );
        // A fold at the learner's turn moves nothing more, and the table neither makes nor loses chips.
        const stacks = await test.tx<{ user_id: string; stack: number }[]>`
          select user_id, stack from prl.room_members where room_id = ${made.id}
        `;
        assert.equal(stacks.length, 3, label);
        assert.equal(
          stacks.find((row) => row.user_id === learner.userId)?.stack,
          stackAtRetire,
          `${label}: learner`,
        );
        assert.equal(
          stacks.reduce((sum, row) => sum + row.stack, 0),
          3 * threeHanded.startingStack,
          `${label}: chips were made or lost`,
        );
        if (street === 'river') await checkAutomaticReasonCheck(test.tx, handId);
      }
      assert.deepEqual(test.problems, []);
      await test.close();
    });
  });

  it('a units reset reaches the live seat of a busted learner (example, 1 listed case)', async () => {
    await inRollback(async (rawTx) => {
      const test = await harness(rawTx);
      const learner = await test.learner('Learner');
      const table = await createTable(test, learner.token, FRIENDS_TABLE);
      await test.registry.sitAtTable(table.id, { userId: learner.userId, displayName: 'Learner' }, 0);
      // Busted the way a restart reads it: the row holds 0 and the table is rebuilt from it.
      await roomsRepository.updateMemberStack(test.tx, table.id, learner.userId, 0);
      test.registry.close(table.id);
      await test.registry.openForMember(table.id, learner.userId);
      const live = (): number | undefined =>
        test.registry
          .get(table.id)
          ?.table.snapshot()
          .seats.find((seat) => seat.userId === learner.userId)?.stack;
      assert.equal(live(), 0, 'precondition: seated with nothing');
      const reset = await test.send(learner.token, 'POST', '/api/v1/me/units/reset');
      assert.equal(reset.status, 200, JSON.stringify(reset.body));
      assert.equal(live(), FRIENDS_TABLE.startingStack, 'the live seat kept 0 after the reset');
      assert.equal(await unitsOf(test.tx, learner.userId), FRIENDS_TABLE.startingStack);
      await test.close();
    });
  });
});

function isCheckViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && Reflect.get(error, 'code') === '23514';
}

/** The CHECK box: small enough to insert, and every cross-field edge of invariant 16 is inside it. */
function* checkBox(): Generator<CreateRoomInput> {
  for (let smallBlind = 1; smallBlind <= 3; smallBlind += 1)
    for (let bigBlind = 1; bigBlind <= 4; bigBlind += 1)
      for (let ante = 0; ante <= 5; ante += 1)
        for (let startingStack = 1; startingStack <= 9; startingStack += 1)
          yield { ...BASE, smallBlind, bigBlind, ante, startingStack };
  for (let length = 0; length <= 50; length += 1) yield { ...BASE, name: 'n'.repeat(length) };
  for (let maxSeats = 0; maxSeats <= 8; maxSeats += 1) yield { ...BASE, maxSeats };
  for (const actionTimeoutSeconds of [0, 4, 5, 6, 299, 300, 301, 310])
    yield { ...BASE, actionTimeoutSeconds };
}

describe(
  'P21 / invariant 28: the database, the API and the route refuse the same tables',
  databaseOptions,
  () => {
    it('the rooms CHECKs accept exactly what validateRoomConfig accepts (proved, exhaustive over the 716-row CHECK box)', async () => {
      await inRollback(async (tx) => {
        const owner = await usersRepository.createGuest(tx, { displayName: 'Owner' });
        let cases = 0;
        let refused = 0;
        for (const input of checkBox()) {
          cases += 1;
          const api = refusedByTheApi(input).size === 0;
          let database = true;
          try {
            await inSavepoint(tx, async (sp) => {
              await sp`
              insert into prl.rooms
                (id, name, owner_user_id, invite_code_hash, max_seats, small_blind, big_blind, ante,
                 starting_stack, action_timeout_seconds)
              values
                (${newRoomId()}, ${input.name.trim()}, ${owner.id}, ${randomBytes(32)},
                 ${input.maxSeats}, ${input.smallBlind}, ${input.bigBlind}, ${input.ante ?? 0},
                 ${input.startingStack}, ${input.actionTimeoutSeconds ?? 30})
            `;
            });
          } catch (error) {
            if (!isCheckViolation(error)) throw error;
            database = false;
          }
          assert.equal(
            database,
            api,
            `${JSON.stringify(input)}: the database says ${database}, the API ${api}`,
          );
          if (!database) refused += 1;
        }
        assert.equal(cases, 648 + 51 + 9 + 8);
        assert.equal(refused, 580, 'refused rows of the CHECK box');
      });
    });

    it('a table the route refuses is refused before the open practice table is retired (proved, exhaustive over 175 listed bodies)', async (t) => {
      await inRollback(async (rawTx) => {
        const test = await harness(rawTx);
        const learner = await test.learner('Learner');
        let current = (await createTable(test, learner.token, PRACTICE_TABLE)).id;
        const bodies: Record<string, unknown>[] = [];
        for (const name of ['', 'A', 'Ab', `A${'b'.repeat(38)}c`, `A${'b'.repeat(39)}c`, ' Ab', 'Ab ']) {
          bodies.push({ ...PRACTICE_TABLE, name });
        }
        for (let smallBlind = 1; smallBlind <= 2; smallBlind += 1)
          for (let bigBlind = 1; bigBlind <= 3; bigBlind += 1)
            for (let ante = 0; ante <= 3; ante += 1)
              for (let startingStack = 1; startingStack <= 7; startingStack += 1)
                bodies.push({ ...PRACTICE_TABLE, smallBlind, bigBlind, ante, startingStack });
        let accepted = 0;
        let crossField = 0;
        for (const body of bodies) {
          const label = JSON.stringify(body);
          const response = await test.send(learner.token, 'POST', '/api/v1/rooms', body);
          const input = { ...BASE, ...(body as object) } as CreateRoomInput;
          const status = (await roomsRepository.byId(test.tx, current))?.status;
          if (response.status === 201) {
            accepted += 1;
            assert.equal(
              refusedByTheRule(input).size,
              0,
              `${label}: the route created a table the CHECKs refuse`,
            );
            assert.equal(status, 'closed', `${label}: two practice tables are open`);
            current = String(Reflect.get(Reflect.get(response.body as object, 'room') as object, 'id'));
          } else {
            assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
            if (refusedByTheRule(input).size > 0 && withinRequestSchema(body)) crossField += 1;
            assert.equal(status, 'open', `${label}: refused after the open practice table was retired`);
            assert.ok(test.registry.get(current) !== null, `${label}: the practice table left memory`);
          }
        }
        t.diagnostic(
          `${accepted} created, ${crossField} refused only by a cross-field CHECK of migration 0001 that the ` +
            'createRoomBody request schema cannot state',
        );
        assert.equal(bodies.length, 175);
        assert.deepEqual(
          { accepted, crossField },
          { accepted: 30, crossField: 118 },
          'creations and cross-field refusals were both reached',
        );
        await test.close();
      });
    });
  },
);
