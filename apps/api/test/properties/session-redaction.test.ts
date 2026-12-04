/**
 * Hidden cards and ended sessions at the API boundary. The engine half (`redactFor`, the deck, the reveal)
 * is `packages/poker-engine/test/properties/deck-and-redact.test.ts`; this file checks what leaves the
 * process: the frames each socket actually received, the log scrub, and the audit table. Who may see a
 * card is derived from the deal and the folds this script drove, never from `viewFor` or `HandResult`.
 * Every frame is an allowlist of keys and value shapes per type, so a card under an innocent name fails.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type CoachReport, ERROR_CODES, ERROR_MESSAGES, WS_CLOSE } from '@prl/contracts';
import { PROFILES, type StrategyProfile } from '@prl/poker-ai';
import { parseCards } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import type { TransactionSql } from 'postgres';
import { noteSessionRevoked } from '../../src/auth/session.ts';
import { scrubLogObject } from '../../src/logging.ts';
import { record, redactDetail } from '../../src/repositories/audit.ts';
import { newAuditEventId } from '../../src/repositories/ids.ts';
import type { Db } from '../../src/repositories/sql.ts';
import {
  durableProfile,
  MAX_BOT_SEED,
  PERSISTABLE_BOT_PROFILES,
  rehydrateBotSeat,
  UNRECOVERABLE_BOT_PROFILE,
} from '../../src/rooms/bot-profile.ts';
import { compareProfilesOnSpot } from '../../src/rooms/bots.ts';
import { databaseSkip, TEST_DATABASE_URL, testClientFor } from '../helpers/database.ts';
import {
  arrayOf,
  BOARD_COUNT,
  conform,
  type Entitlement,
  gate,
  gatedStore,
  type HubClient,
  hello,
  hubHarness,
  lastState,
  type Member,
  matching,
  nullable,
  oneOf,
  requestId,
  type Shape,
  settle,
  stream,
  type Tab,
  type TableHarness,
  tableHarness,
  until,
  validatorApp,
} from './session-redaction-harness.ts';

let app: FastifyInstance;
before(async () => {
  app = await validatorApp();
});
after(async () => {
  await app.close();
});

function reach(actual: number, floor: number, rule: string): void {
  assert.ok(actual >= floor, `${rule}: reached ${actual}, expected at least ${floor}`);
}

const escapeName = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const POT = {
  fields: {
    amount: 'nonNegative',
    eligibleSeats: arrayOf('seat'),
    capPerSeat: 'nonNegative',
    index: 'nonNegative',
  },
} as const satisfies Shape;
const FORCED_BET = {
  fields: {
    kind: oneOf('ante', 'smallBlind', 'bigBlind'),
    seat: 'seat',
    amount: 'nonNegative',
    wasShort: 'boolean',
  },
} as const satisfies Shape;
const ACTION = {
  fields: {
    type: oneOf('fold', 'check', 'call', 'bet', 'raise'),
    to: 'nonNegative',
  },
  optional: ['to'],
} as const satisfies Shape;
const LOGGED_ACTION = {
  fields: {
    sequence: 'nonNegative',
    seat: 'seat',
    playerId: 'string',
    street: oneOf('preflop', 'flop', 'turn', 'river'),
    action: ACTION,
    amountPaid: 'nonNegative',
    betLevelAfter: 'nonNegative',
    potAfter: 'nonNegative',
    wasAutomatic: 'boolean',
    actionId: nullable('string'),
  },
} as const satisfies Shape;
const PAIR = arrayOf('card');

/** A reveal names a deck position, its card and that card's salt; the card leaf gates the salt. */
const RESULT: Shape = {
  fields: {
    showdowns: arrayOf({
      fields: {
        seat: 'seat',
        playerId: 'string',
        holeCards: PAIR,
        score: 'int',
        description: 'string',
        bestFive: arrayOf('card'),
      },
    }),
    pots: arrayOf(POT),
    awards: arrayOf({
      fields: {
        potIndex: 'nonNegative',
        amount: 'nonNegative',
        seat: 'seat',
        playerId: 'string',
        wasSplit: 'boolean',
        oddChips: 'nonNegative',
      },
    }),
    netBySeat: { bySeat: 'int' },
    endedByFold: 'boolean',
    reveal: {
      fields: {
        commitment: {
          fields: {
            algorithm: oneOf('sha256'),
            version: oneOf('prl-deck-v2'),
            root: 'digest',
            context: 'string',
          },
        },
        cards: arrayOf({
          fields: { index: 'nonNegative', card: 'card', saltHex: 'salt', proof: arrayOf('digest') },
        }),
        complete: oneOf(false),
      },
    },
  },
};
const PLAYER_VIEW: Shape = {
  fields: {
    handId: 'string',
    roomId: 'string',
    handNumber: 'nonNegative',
    config: {
      fields: {
        smallBlind: 'nonNegative',
        bigBlind: 'nonNegative',
        ante: 'nonNegative',
        maxSeats: 'nonNegative',
        actionTimeoutSeconds: 'nonNegative',
      },
    },
    street: oneOf('preflop', 'flop', 'turn', 'river', 'showdown', 'complete'),
    board: arrayOf('card'),
    buttonSeat: 'seat',
    seats: arrayOf({
      fields: {
        seat: 'seat',
        playerId: 'string',
        stack: 'nonNegative',
        committedThisStreet: 'nonNegative',
        committedTotal: 'nonNegative',
        status: oneOf('active', 'folded', 'allIn', 'sittingOut'),
        position: nullable(oneOf('BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'HJ', 'CO', 'BTN/SB')),
        holeCards: nullable(PAIR),
        isSelf: 'boolean',
        isButton: 'boolean',
        isToAct: 'boolean',
      },
    }),
    toAct: nullable('seat'),
    betLevel: 'nonNegative',
    minimumRaiseTo: 'nonNegative',
    potTotal: 'nonNegative',
    pots: arrayOf(POT),
    forcedBets: arrayOf(FORCED_BET),
    actions: arrayOf(LOGGED_ACTION),
    actionSequence: 'nonNegative',
    legalActions: arrayOf({
      fields: {
        type: oneOf('fold', 'check', 'call', 'bet', 'raise'),
        minTo: 'nonNegative',
        maxTo: 'nonNegative',
        costAtMin: 'nonNegative',
        allInAtMax: 'boolean',
        note: 'string',
      },
      optional: ['minTo', 'maxTo', 'costAtMin', 'allInAtMax', 'note'],
    }),
    amountToCall: 'nonNegative',
    commitmentRoot: 'digest',
    commitmentContext: 'string',
    result: nullable(RESULT),
    viewerSeat: nullable('seat'),
    randomSourceKind: oneOf('deterministic-test-only'),
  },
};

const NONCE = /^[A-Za-z0-9_-]{8,64}$/;

/** Every frame type a client may receive, keyed and shaped; `names` are the room's display names. */
function frameShapes(names: readonly string[]): Readonly<Record<string, Shape>> {
  const name = `(?:${names.map(escapeName).join('|')})`;
  const chips = '\\d{1,3}(?:,\\d{3})*';
  const room: Shape = {
    fields: {
      id: 'string',
      name: 'string',
      ownerUserId: nullable('string'),
      maxSeats: 'nonNegative',
      smallBlind: 'nonNegative',
      bigBlind: 'nonNegative',
      ante: 'nonNegative',
      startingStack: 'nonNegative',
      actionTimeoutSeconds: 'nonNegative',
      status: oneOf('open', 'playing', 'closed'),
      visibility: oneOf('invite_only'),
      members: arrayOf({
        fields: {
          userId: 'string',
          displayName: oneOf(...names),
          seat: nullable('seat'),
          stack: 'nonNegative',
          isBot: oneOf(false),
          botProfile: oneOf(null),
          botDifficulty: oneOf(null),
          connected: 'boolean',
          awaitingBigBlind: 'boolean',
        },
      }),
      createdAt: 'string',
    },
  };
  const forced = `${name} posts (?:an ante|the small blind|the big blind), ${chips}(?:, which is all they had)?\\.`;
  const event = (kind: string, fields: Readonly<Record<string, Shape>>): Shape => ({
    fields: { kind: oneOf(kind), ...fields },
  });
  return {
    welcome: {
      fields: {
        type: oneOf('welcome'),
        protocolVersion: oneOf(1),
        clientNonce: matching(NONCE),
        userId: 'string',
        room,
        seat: nullable('seat'),
        serverTimeMs: 'nonNegative',
      },
    },
    state: {
      fields: {
        type: oneOf('state'),
        view: nullable(PLAYER_VIEW),
        room,
        deadlineMs: nullable('nonNegative'),
        serverTimeMs: 'nonNegative',
        revision: 'nonNegative',
      },
    },
    'event:handStarted': event('handStarted', { handId: 'string', commitmentRoot: 'digest' }),
    'event:forcedBets': event('forcedBets', {
      detail: matching(new RegExp(`^(?:No forced bets\\.|${forced}(?: ${forced})*)$`)),
    }),
    'event:action': event('action', {
      seat: 'seat',
      description: matching(
        new RegExp(`^${name} (?:folds|checks|calls ${chips}|bets to ${chips}|raises to ${chips})$`),
      ),
      wasAutomatic: 'boolean',
    }),
    'event:street': event('street', {
      street: oneOf('flop', 'turn', 'river'),
      newCards: arrayOf('cardName'),
    }),
    'event:showdown': event('showdown', {
      summaries: arrayOf(matching(new RegExp(`^${name} shows [A-Za-z][A-Za-z ,'()-]*\\.$`))),
    }),
    'event:handComplete': event('handComplete', {
      summaries: arrayOf(
        matching(
          new RegExp(
            `^(?:No chips changed hands\\.|${name} (?:wins ${chips} from (?:the pot|the main pot|side pot \\d+)` +
              `(?:, split)?|gets back ${chips} that nobody still in the hand matched)\\.)$`,
          ),
        ),
      ),
    }),
    'event:playerJoined': event('playerJoined', { displayName: oneOf(...names) }),
    'event:playerLeft': event('playerLeft', { displayName: oneOf(...names) }),
    'event:seatTimedOut': event('seatTimedOut', { seat: 'seat' }),
    ack: {
      fields: {
        type: oneOf('ack'),
        requestId: matching(NONCE),
        appliedSequence: 'nonNegative',
        deduplicated: 'boolean',
      },
      optional: ['appliedSequence', 'deduplicated'],
    },
    error: {
      fields: {
        type: oneOf('error'),
        requestId: nullable(matching(NONCE)),
        error: {
          fields: {
            code: oneOf(...ERROR_CODES),
            message: oneOf(...Object.values(ERROR_MESSAGES)),
            requestId: oneOf('req-error'),
            retryAfterSeconds: 'nonNegative',
          },
          optional: ['retryAfterSeconds'],
        },
      },
    },
    pong: { fields: { type: oneOf('pong'), nonce: matching(NONCE), serverTimeMs: 'nonNegative' } },
  };
}

type Ending = 'fold-out' | 'showdown' | 'one-folded' | 'all-in';
const ENDINGS: readonly Ending[] = ['fold-out', 'showdown', 'one-folded', 'all-in'];
const STREETS = ['preflop', 'flop', 'turn', 'river'] as const;

/** One dealt hand as the script saw it: who holds what, who folded and when it ended. */
interface HandRecord {
  readonly handId: string;
  readonly startedAt: number;
  readonly pairs: ReadonlyMap<string, readonly number[]>;
  readonly seatOf: ReadonlyMap<string, number>;
  readonly folded: Set<string>;
  completedAt: number | null;
  finalBoard: readonly number[];
  endedByFold: boolean;
}

/** Kept whole: a frame is checked against the hand that was live when it was sent. */
function handAt(hands: readonly HandRecord[], at: number): HandRecord | null {
  let found: HandRecord | null = null;
  for (const hand of hands) if (hand.startedAt < at) found = hand;
  return found;
}

/** The rule as a player states it: your own cards, the board, and at a showdown the pairs still in. */
function entitlementFor(userId: string, hand: HandRecord | null, at: number, maxSeats: number): Entitlement {
  const cards = new Set<number>();
  if (hand !== null) {
    for (const card of hand.pairs.get(userId) ?? []) cards.add(card);
    for (const card of hand.finalBoard) cards.add(card);
    if (hand.completedAt !== null && hand.completedAt < at && !hand.endedByFold) {
      for (const [owner, pair] of hand.pairs)
        if (!hand.folded.has(owner)) for (const card of pair) cards.add(card);
    }
  }
  return { cards, maxSeats };
}

interface Choice {
  readonly action: Record<string, unknown>;
  readonly folds: boolean;
}

/** Picks from the actor's OWN view's legal actions, steered toward the ending this hand was given. */
function choose(
  view: Record<string, unknown>,
  ending: Ending,
  pivot: (typeof STREETS)[number],
  live: number,
  alreadyFolded: number,
  draw: () => number,
): Choice {
  const legal = view['legalActions'] as readonly { type: string; minTo?: number; maxTo?: number }[];
  const has = (type: string) => legal.find((entry) => entry.type === type);
  const street = view['street'] as string;
  const reached = STREETS.indexOf(street as (typeof STREETS)[number]) >= STREETS.indexOf(pivot);
  const passive = (): Choice => ({ action: { type: has('check') ? 'check' : 'call' }, folds: false });
  if (ending === 'fold-out' && reached && live > 1 && has('fold') && !has('check')) {
    return { action: { type: 'fold' }, folds: true };
  }
  if (ending === 'fold-out' && reached && live > 1 && has('bet')) {
    const bet = has('bet');
    return { action: { type: 'bet', to: bet?.minTo ?? 0 }, folds: false };
  }
  if (ending === 'one-folded' && reached && alreadyFolded === 0 && has('fold') && !has('check')) {
    return { action: { type: 'fold' }, folds: true };
  }
  if (ending === 'one-folded' && reached && alreadyFolded === 0 && has('bet')) {
    return { action: { type: 'bet', to: has('bet')?.minTo ?? 0 }, folds: false };
  }
  if (ending === 'all-in' && reached) {
    const shove = has('raise') ?? has('bet');
    if (shove !== undefined) return { action: { type: shove.type, to: shove.maxTo ?? 0 }, folds: false };
  }
  if (ending === 'showdown' && draw() < 0.2 && has('bet')) {
    return { action: { type: 'bet', to: has('bet')?.minTo ?? 0 }, folds: false };
  }
  return passive();
}

interface Played {
  readonly harness: TableHarness;
  readonly hands: HandRecord[];
  readonly names: readonly string[];
  readonly maxSeats: number;
  readonly departures: Map<Tab, number>;
  readonly coachedTabs: Map<Tab, { readonly requestId: string; readonly pair: readonly number[] }>;
  readonly endings: Ending[];
}

const SEEDS = Array.from({ length: 40 }, (_, index) => index + 1);
const SEED_LABEL = `seeds 1..${SEEDS.length}, two hands each`;

async function playSeed(seed: number): Promise<Played> {
  const draw = stream(seed);
  const players = 2 + (seed % 4);
  const maxSeats = 6;
  const seated: Member[] = Array.from({ length: players }, (_, index) => ({
    userId: `usr_p${index}`,
    // Two people share a name, so a frame for "you" must come from the seat, not the name.
    displayName: index === 1 ? 'Alex' : index === 2 ? 'Alex' : `Player ${index}`,
  }));
  const spectator: Member = { userId: 'usr_watch', displayName: 'Watcher' };
  const newcomer: Member = { userId: 'usr_late', displayName: 'Late' };
  const members = [...seated, spectator, newcomer];
  const names = [...new Set(members.map((member) => member.displayName))];
  const harness = await tableHarness({
    app,
    seed,
    roomId: `room_prop_${seed}`,
    owner: 'usr_p0',
    members,
    maxSeats,
    startingStack: 400 + 100 * (seed % 5),
  });
  const room = harness.registry.get(harness.roomId);
  assert.ok(room);
  for (const [seat, member] of seated.entries()) {
    await room.table.sit({
      userId: member.userId,
      displayName: member.displayName,
      seat,
      stack: room.record.startingStack,
    });
  }
  const tabs = new Map<string, Tab[]>();
  const openTab = (member: Member): Tab => {
    const tab = harness.open(
      member.userId,
      member.displayName,
      `ses_${member.userId}_${(tabs.get(member.userId) ?? []).length}`,
    );
    tabs.set(member.userId, [...(tabs.get(member.userId) ?? []), tab]);
    hello(harness, tab);
    return tab;
  };
  for (const member of members) openTab(member);
  // A second tab of the same person, on its own session.
  if (seed % 2 === 0) openTab(seated[0] as Member);
  await settle();

  const hands: HandRecord[] = [];
  const departures = new Map<Tab, number>();
  const leavers = new Set<string>();
  // Observed, not changed: the tick at which a membership actually ends is when frames must stop.
  const removeMember = room.removeMember.bind(room);
  room.removeMember = (userId: string) => {
    const at = harness.order.next();
    for (const tab of tabs.get(userId) ?? []) departures.set(tab, at);
    removeMember(userId);
  };
  const coachedTabs: Played['coachedTabs'] = new Map();
  const endings: Ending[] = [];
  const owner = tabs.get('usr_p0')?.[0];
  assert.ok(owner);

  for (let handIndex = 0; handIndex < 2; handIndex += 1) {
    const ending = ENDINGS[(seed + handIndex) % ENDINGS.length] as Ending;
    endings.push(ending);
    const pivot = STREETS[Math.floor(draw() * STREETS.length)] as (typeof STREETS)[number];
    const startedAt = harness.order.now();
    harness.send(owner, { type: 'startHand', requestId: requestId('start') });
    await settle();
    const deal = room.table.archivedDeal();
    assert.ok(deal, `seed ${seed}: hand ${handIndex + 1} was not dealt`);
    const hand: HandRecord = {
      handId: deal.handId,
      startedAt,
      pairs: new Map(
        deal.seats
          .filter((seat) => seat.holeCards !== null)
          .map((seat) => [seat.userId, seat.holeCards ?? []]),
      ),
      seatOf: new Map(deal.seats.map((seat) => [seat.userId, seat.seat])),
      folded: new Set(),
      completedAt: null,
      finalBoard: [],
      endedByFold: false,
    };
    hands.push(hand);
    let coached = handIndex > 0;
    const leaver = handIndex === 1 && seed % 3 === 0 ? seated[players - 1] : undefined;

    for (let step = 0; step < 80 && room.table.archivedResult() === null; step += 1) {
      if (leaver !== undefined && step === 1 && !leavers.has(leaver.userId)) {
        // A seated member leaves mid-hand; the exit completes at settlement and frames stop there.
        leavers.add(leaver.userId);
        await harness.registry.leaveRoom(harness.roomId, leaver.userId);
        if (hand.pairs.has(leaver.userId)) hand.folded.add(leaver.userId);
        await settle();
        continue;
      }
      const watcher = tabs.get('usr_watch')?.[0];
      assert.ok(watcher);
      // The script steers from the table, not from the frames, so a wrong frame cannot stall it and
      // is judged by the checks below instead.
      const view = room.table.viewFor('usr_watch') as unknown as Record<string, unknown> | null;
      assert.ok(view, `seed ${seed}: no hand in progress`);
      const toAct = view['toAct'] as number | null;
      if (toAct === null) break;
      const actorId = [...hand.seatOf].find(([, seat]) => seat === toAct)?.[0];
      assert.ok(actorId !== undefined, `seed ${seed}: nobody holds seat ${toAct}`);
      const actorTab = (tabs.get(actorId) ?? []).find((tab) => !departures.has(tab));
      assert.ok(actorTab, `seed ${seed}: ${actorId} has no tab`);
      const own = room.table.viewFor(actorId) as unknown as Record<string, unknown> | null;
      assert.ok(own, `seed ${seed}: ${actorId} has no view`);
      if (!coached) {
        coached = true;
        const id = requestId('coach');
        coachedTabs.set(actorTab, { requestId: id, pair: hand.pairs.get(actorId) ?? [] });
        harness.send(actorTab, { type: 'requestCoach', requestId: id });
        // A spectator asking gets a refusal and nothing about anyone's cards.
        harness.send(watcher, { type: 'requestCoach', requestId: requestId('coach') });
        await settle();
        const call = harness.coach.calls.at(-1);
        if (call !== undefined) call.resolve(fakeReport(id));
        await settle();
      }
      if (seed % 5 === 2 && step === 2) {
        // The actor lets the clock run out: a free check is checked for them, a price is folded.
        const legal = own['legalActions'] as readonly { type: string }[];
        const freeCheck = legal.some((entry) => entry.type === 'check');
        const sentAt = harness.order.next();
        harness.clock.advance(10 * 60_000);
        await settle();
        if (!freeCheck) hand.folded.add(actorId);
        if (room.table.archivedResult() !== null) hand.completedAt = sentAt;
        continue;
      }
      const live = [...hand.pairs.keys()].filter((user) => !hand.folded.has(user)).length;
      const choice = choose(own, ending, pivot, live, hand.folded.size, draw);
      harness.send(actorTab, {
        type: 'action',
        actionId: requestId('act'),
        expectedSequence: own['actionSequence'],
        action: choice.action,
        requestId: requestId('req'),
      });
      const sentAt = harness.order.now();
      await settle();
      if (choice.folds) hand.folded.add(actorId);
      if (room.table.archivedResult() !== null) hand.completedAt = sentAt;
    }
    const result = room.table.archivedResult();
    assert.ok(result, `seed ${seed}: hand ${handIndex + 1} (${ending}) never completed`);
    hand.finalBoard = [...result.board];
    hand.endedByFold = [...hand.pairs.keys()].filter((user) => !hand.folded.has(user)).length === 1;
    if (hand.completedAt === null) hand.completedAt = harness.order.now();

    if (handIndex === 0) {
      const between = seed % 3 === 1 ? seated[players - 1] : undefined;
      if (between !== undefined) {
        leavers.add(between.userId);
        await harness.registry.leaveRoom(harness.roomId, between.userId);
        await settle();
      }
      // A newcomer takes a chair between hands, the leaver's when there is one, so a retained hand
      // must not open to them.
      const chair =
        between !== undefined
          ? (hand.seatOf.get(between.userId) as number)
          : Array.from({ length: maxSeats }, (_, seat) => seat).find((seat) => room.table.isSeatFree(seat));
      const late = tabs.get('usr_late')?.[0];
      assert.ok(late && chair !== undefined);
      harness.send(late, { type: 'sit', seat: chair, requestId: requestId('sit') });
      await settle();
    }
  }
  for (const tab of harness.tabs)
    if (!departures.has(tab)) harness.send(tab, { type: 'ping', nonce: requestId('ping') });
  await settle();
  for (const userId of leavers) {
    assert.equal(room.member(userId), null, `seed ${seed}: ${userId} left and is still a member`);
  }
  return { harness, hands, names, maxSeats, departures, coachedTabs, endings };
}

function fakeReport(id: string): CoachReport {
  return { requestId: id } as unknown as CoachReport;
}

test(`every frame each socket received is an allowed shape holding only cards that socket may see — property-tested (${SEEDS.length} cases, ${SEED_LABEL})`, async (t) => {
  const counts = {
    frames: 0,
    cardsChecked: 0,
    cardNamesChecked: 0,
    saltsChecked: 0,
    foldOutsCompleted: 0,
    showdownsCompleted: 0,
    sealedAfterFoldOut: 0,
    folderSealedAtShowdown: 0,
    spectatorFrames: 0,
    secondTabFrames: 0,
    newcomerRetainedFrames: 0,
    departed: 0,
    coachReplies: 0,
    coachRefusals: 0,
    sameNameSelf: 0,
  };
  const types = new Map<string, number>();
  for (const seed of SEEDS) {
    const played = await playSeed(seed);
    const { harness, hands, names, maxSeats } = played;
    const shapes = frameShapes(names);
    for (const hand of hands) {
      if (hand.endedByFold) counts.foldOutsCompleted += 1;
      else counts.showdownsCompleted += 1;
    }
    const firstTab = new Map<string, Tab>();
    for (const tab of harness.tabs) if (!firstTab.has(tab.userId)) firstTab.set(tab.userId, tab);
    for (const tab of harness.tabs) {
      const label = `seed ${seed}, ${tab.userId} (${tab.name})`;
      const departedAt = played.departures.get(tab);
      let revision = 0;
      for (const { at, frame } of tab.received) {
        counts.frames += 1;
        const type = String(frame['type']);
        const key =
          type === 'event' ? `event:${String((frame['event'] as Record<string, unknown>)['kind'])}` : type;
        types.set(key, (types.get(key) ?? 0) + 1);
        const where = `${label}, frame ${at} (${key})`;
        assert.ok(
          departedAt === undefined || at < departedAt,
          `${where}: sent after the member left the room`,
        );
        const hand = handAt(hands, at);
        const entitled = entitlementFor(tab.userId, hand, at, maxSeats);
        if (key === 'coach') {
          const coached = played.coachedTabs.get(tab);
          assert.ok(coached, `${where}: a coach report reached a socket that did not ask`);
          assert.deepEqual(
            frame,
            { type: 'coach', requestId: coached.requestId, report: fakeReport(coached.requestId) },
            where,
          );
          counts.coachReplies += 1;
          continue;
        }
        const shape = shapes[key];
        assert.ok(shape, `${where}: no rule allows a "${key}" frame`);
        const walked = conform(
          frame,
          type === 'event'
            ? { fields: { type: oneOf('event'), event: shape, serverTimeMs: 'nonNegative' } }
            : shape,
          where,
          entitled,
        );
        counts.cardsChecked += walked.cards;
        counts.cardNamesChecked += walked.cardNames;
        counts.saltsChecked += walked.salts;
        if (type === 'ack' || (type === 'error' && frame['requestId'] !== null)) {
          assert.ok(
            tab.requests.has(String(frame['requestId'])),
            `${where}: a reply to somebody else's request`,
          );
          if (type === 'error' && String(frame['requestId']).startsWith('coach')) counts.coachRefusals += 1;
        }
        if (type === 'welcome')
          assert.equal(frame['userId'], tab.userId, `${where}: welcomed as someone else`);
        if (type === 'state') {
          assert.ok((frame['revision'] as number) > revision, `${where}: revision did not increase`);
          revision = frame['revision'] as number;
          const view = frame['view'] as Record<string, unknown> | null;
          if (view !== null && hand !== null) {
            const own = hand.seatOf.get(tab.userId) ?? null;
            assert.equal(view['viewerSeat'], own, `${where}: the view is not this person's seat`);
            const seats = view['seats'] as readonly {
              seat: number;
              isSelf: boolean;
              holeCards: number[] | null;
            }[];
            for (const seat of seats)
              assert.equal(seat.isSelf, seat.seat === own, `${where}: isSelf on seat ${seat.seat}`);
            if (own !== null && tab.name === 'Alex') counts.sameNameSelf += 1;
            const board = view['board'] as readonly number[];
            const street = view['street'] as string;
            assert.deepEqual(
              board,
              hand.finalBoard.slice(0, board.length),
              `${where}: board is not the dealt board`,
            );
            if (street !== 'complete' && street !== 'showdown') {
              assert.equal(board.length, BOARD_COUNT[street], `${where}: board ahead of ${street}`);
            }
            const complete = street === 'complete';
            if (complete && hand.endedByFold) {
              for (const seat of seats)
                if (seat.seat !== own && seat.holeCards === null) counts.sealedAfterFoldOut += 1;
            }
            if (complete && !hand.endedByFold) {
              for (const [user, seatIndex] of hand.seatOf) {
                if (
                  hand.folded.has(user) &&
                  user !== tab.userId &&
                  seats.find((s) => s.seat === seatIndex)?.holeCards === null
                ) {
                  counts.folderSealedAtShowdown += 1;
                }
              }
            }
            if (tab.userId === 'usr_late' && own === null && complete) counts.newcomerRetainedFrames += 1;
          }
        }
        if (key === 'event:showdown' && hand !== null) {
          const shown = (frame['event'] as { summaries: string[] }).summaries.length;
          const stillIn = [...hand.pairs.keys()].filter((user) => !hand.folded.has(user)).length;
          assert.equal(hand.endedByFold, false, `${where}: a showdown event for a hand won by a fold`);
          assert.equal(
            shown,
            stillIn,
            `${where}: showdown named a different number of hands than are still in`,
          );
        }
        if (tab.userId === 'usr_watch') counts.spectatorFrames += 1;
        if (tab !== firstTab.get(tab.userId)) counts.secondTabFrames += 1;
      }
      if (departedAt !== undefined) {
        counts.departed += 1;
        assert.equal(
          tab.closes.at(-1)?.code,
          WS_CLOSE.forbidden,
          `${label}: a departed member's socket stayed open`,
        );
      }
    }
  }
  reach(counts.frames, 8000, 'frames received');
  reach(counts.cardsChecked, 15000, 'card leaves checked');
  reach(counts.cardNamesChecked, 300, 'card names in street events');
  reach(counts.saltsChecked, 300, 'salts in reveals');
  reach(counts.foldOutsCompleted, 20, 'hands won by a fold');
  reach(counts.showdownsCompleted, 30, 'hands that reached a showdown');
  reach(counts.sealedAfterFoldOut, 400, 'pairs kept sealed after a fold-out');
  reach(counts.folderSealedAtShowdown, 40, "a folder's pair kept sealed at a showdown");
  reach(counts.spectatorFrames, 800, 'spectator frames');
  reach(counts.secondTabFrames, 400, 'second-tab frames');
  reach(counts.newcomerRetainedFrames, 20, 'frames of a retained hand to a newcomer in the chair');
  reach(counts.departed, 10, 'sockets of members who left mid-hand');
  reach(counts.coachReplies, 30, 'coach replies');
  reach(counts.coachRefusals, 30, 'coach refusals to a spectator');
  reach(counts.sameNameSelf, 100, 'views for one of two players named Alex');
  for (const key of Object.keys(frameShapes(['x']))) reach(types.get(key) ?? 0, 1, `${key} frames`);
  reach(types.get('event:seatTimedOut') ?? 0, 40, 'seats that ran out of time');
  reach(types.get('pong') ?? 0, 150, 'pongs');
  t.diagnostic(`${JSON.stringify(counts)} ${JSON.stringify(Object.fromEntries(types))}`);
});

type Intent = 'hello' | 'sit' | 'stand' | 'action' | 'startHand' | 'requestCoach' | 'ping';
const INTENTS: readonly Intent[] = ['hello', 'sit', 'stand', 'action', 'startHand', 'requestCoach', 'ping'];
type ClosePoint = 'before the frame' | 'while it awaits' | 'after it settled';
const CLOSE_POINTS: readonly ClosePoint[] = ['before the frame', 'while it awaits', 'after it settled'];

const ADA: Member = { userId: 'usr_ada', displayName: 'Ada' };
const BO: Member = { userId: 'usr_bo', displayName: 'Bo' };

function intentFrame(
  intent: Intent,
  harness: TableHarness,
  view: Record<string, unknown> | null,
): Record<string, unknown> {
  switch (intent) {
    case 'hello':
      return { type: 'hello', protocolVersion: 1, roomId: harness.roomId, clientNonce: requestId('nonce') };
    case 'sit':
      return { type: 'sit', seat: 2, requestId: requestId('sit') };
    case 'stand':
      return { type: 'stand', requestId: requestId('stand') };
    case 'startHand':
      return { type: 'startHand', requestId: requestId('start') };
    case 'requestCoach':
      return { type: 'requestCoach', requestId: requestId('coach') };
    case 'ping':
      return { type: 'ping', nonce: requestId('ping') };
    case 'action': {
      const legal = (view?.['legalActions'] ?? []) as readonly { type: string }[];
      return {
        type: 'action',
        actionId: requestId('act'),
        expectedSequence: view?.['actionSequence'],
        action: { type: legal.some((entry) => entry.type === 'check') ? 'check' : 'call' },
        requestId: requestId('req'),
      };
    }
  }
}

test(`a socket closed with 4401 (the call a revocation makes) receives no frame afterwards, whatever it had in flight — proved (exhaustive over ${INTENTS.length} intents × ${CLOSE_POINTS.length} close points)`, async (t) => {
  let cases = 0;
  let heldMidAwait = 0;
  let controlFrames = 0;
  for (const intent of INTENTS) {
    for (const point of CLOSE_POINTS) {
      const label = `${intent}, closed ${point}`;
      const held = gate();
      const harness = await tableHarness({
        app,
        seed: 11,
        roomId: 'room_close_race',
        owner: ADA.userId,
        members: [ADA, BO],
        maxSeats: 3,
        startingStack: 1_000,
        store: gatedStore({ roomId: 'room_close_race', owner: ADA.userId, members: [ADA, BO], held }),
        live: intent !== 'hello',
      });
      const owner = harness.open(ADA.userId, ADA.displayName, 'ses_ada_control');
      const control = harness.open(BO.userId, BO.displayName, 'ses_bo_control');
      let subjectUser = BO;
      let view: Record<string, unknown> | null = null;
      if (intent !== 'hello') {
        const room = harness.registry.get(harness.roomId);
        assert.ok(room);
        await room.table.sit({ userId: ADA.userId, displayName: ADA.displayName, seat: 0, stack: 1_000 });
        if (intent !== 'sit') {
          await room.table.sit({ userId: BO.userId, displayName: BO.displayName, seat: 1, stack: 1_000 });
        }
        hello(harness, owner);
        hello(harness, control);
        await settle();
        if (intent === 'action' || intent === 'requestCoach') {
          harness.send(owner, { type: 'startHand', requestId: requestId('start') });
          await settle();
          const deal = room.table.archivedDeal();
          const ownerView = lastState(owner)?.['view'] as Record<string, unknown> | undefined;
          const toAct = ownerView?.['toAct'];
          const actor = deal?.seats.find((seat) => seat.seat === toAct)?.userId;
          subjectUser = actor === ADA.userId ? ADA : BO;
        }
        if (intent === 'startHand') subjectUser = ADA;
      }
      const subject = harness.open(
        subjectUser.userId,
        subjectUser.displayName,
        `ses_${subjectUser.userId}_subject`,
      );
      const peer = subjectUser === ADA ? owner : control;
      if (intent !== 'hello') {
        hello(harness, subject);
        await settle();
        view = (lastState(subject)?.['view'] as Record<string, unknown> | null | undefined) ?? null;
      }
      const frame = intentFrame(intent, harness, view);
      let closedAt = 0;
      const close = () => {
        closedAt = harness.order.next();
        harness.router.closeConnection(subject.connection, WS_CLOSE.unauthenticated, 'session ended');
      };
      if (point === 'before the frame') {
        close();
        harness.send(subject, frame);
      } else if (point === 'while it awaits') {
        // The store-backed intents are held at their await; the coach at the analyser; the table's own
        // queue is closed over in the same tick.
        held.armed = intent === 'hello' || intent === 'sit' || intent === 'stand';
        harness.send(subject, frame);
        if (held.armed || intent === 'requestCoach') await settle();
        if (held.waiting.length > 0 || (intent === 'requestCoach' && harness.coach.calls.length > 0)) {
          heldMidAwait += 1;
        }
        close();
        held.release();
      } else {
        harness.send(subject, frame);
        await settle();
        close();
      }
      await settle();
      for (const call of harness.coach.calls.splice(0)) call.resolve(fakeReport('late'));
      await settle();
      if (intent === 'hello') {
        hello(harness, owner);
        hello(harness, control);
        await settle();
      }
      const before = new Map([owner, control].map((tab) => [tab, tab.received.length]));
      harness.router.broadcast(harness.roomId);
      await settle();

      const late = subject.received.filter(({ at }) => at > closedAt);
      assert.deepEqual(
        late.map(({ text }) => text),
        [],
        `${label}: frames reached a closed socket`,
      );
      assert.equal(subject.closes.length, 1, `${label}: closed ${subject.closes.length} times`);
      assert.equal(
        harness.router.socketsIn(harness.roomId).includes(subject.connection),
        false,
        `${label}: the closed socket is still in the room`,
      );
      const room = harness.registry.get(harness.roomId);
      assert.ok(room);
      assert.equal(
        room.member(subjectUser.userId)?.sockets,
        1,
        `${label}: the room counts a closed socket as connected`,
      );
      for (const tab of [owner, control]) {
        assert.ok(
          tab.received.length > (before.get(tab) ?? 0),
          `${label}: ${tab.name}'s open socket heard nothing`,
        );
        controlFrames += tab.received.length - (before.get(tab) ?? 0);
      }
      assert.ok(peer.received.length > 0);
      cases += 1;
    }
  }
  assert.equal(cases, INTENTS.length * CLOSE_POINTS.length);
  reach(heldMidAwait, 4, 'intents held mid-await while the socket closed');
  reach(controlFrames, cases * 2, 'frames to the sockets left open');
  t.diagnostic(`cases ${cases}, held mid-await ${heldMidAwait}, control frames ${controlFrames}`);
});

const VI: Member = { userId: 'usr_vi', displayName: 'Vi' };
const HUB_SESSIONS = [
  { label: 'Ada, session 1', token: 'token-ada-1', sessionId: 'ses_ada_1', userId: ADA.userId },
  { label: 'Ada, session 1, second tab', token: 'token-ada-1', sessionId: 'ses_ada_1', userId: ADA.userId },
  { label: 'Ada, session 2', token: 'token-ada-2', sessionId: 'ses_ada_2', userId: ADA.userId },
  { label: 'Bo', token: 'token-bo', sessionId: 'ses_bo', userId: BO.userId },
  { label: 'Vi, watching', token: 'token-vi', sessionId: 'ses_vi', userId: VI.userId },
] as const;

/** Each payload class the bus can carry, including near misses of every real id. */
const REVOCATIONS: readonly {
  readonly name: string;
  readonly payload: { sessionId?: string; userId?: string };
}[] = [
  { name: 'one session', payload: { sessionId: 'ses_ada_1' } },
  { name: 'one user', payload: { userId: ADA.userId } },
  { name: 'neither id', payload: {} },
  { name: 'both ids undefined', payload: { sessionId: undefined, userId: undefined } as never },
  { name: 'session id with a trailing space', payload: { sessionId: 'ses_ada_1 ' } },
  { name: 'session id in another case', payload: { sessionId: 'SES_ADA_1' } },
  { name: 'a prefix of a session id', payload: { sessionId: 'ses_ada' } },
  { name: 'empty session id', payload: { sessionId: '' } },
  { name: 'user id with a trailing space', payload: { userId: `${ADA.userId} ` } },
  { name: 'empty user id', payload: { userId: '' } },
  {
    name: 'a session of one user and the id of another',
    payload: { sessionId: 'ses_ada_2', userId: BO.userId },
  },
  { name: 'a real session with an unknown user', payload: { sessionId: 'ses_bo', userId: 'usr_nobody' } },
];

test(`a revocation closes exactly the sockets whose session or user it names, 4401, and no other — examples (${REVOCATIONS.length} listed payloads, each against ${HUB_SESSIONS.length} sockets)`, async (t) => {
  let closedChecked = 0;
  let openChecked = 0;
  for (const revocation of REVOCATIONS) {
    const harness = await hubHarness({
      sessions: HUB_SESSIONS.map((session) => ({ ...session, expiresAt: new Date(Date.now() + 3_600_000) })),
      members: [ADA, BO, VI],
    });
    try {
      const clients: HubClient[] = [];
      for (const session of HUB_SESSIONS) clients.push(await harness.connect(session.label, session.token));
      // A socket delivers in order, so a pong means every frame sent to it before has arrived.
      for (const [index, client] of clients.entries()) {
        client.socket.send(JSON.stringify({ type: 'ping', nonce: `nonce-quiet-${index}` }));
      }
      await until(
        () =>
          clients.every((client, index) =>
            client.frames.some(({ frame }) => frame['nonce'] === `nonce-quiet-${index}`),
          ),
        'every socket quiescent',
      );
      // The rule as stated: an exact match on either id, and a payload with neither matches nothing.
      const { sessionId, userId } = revocation.payload;
      const expected = new Set(
        clients.filter(
          (client) =>
            (sessionId !== undefined && client.sessionId === sessionId) ||
            (userId !== undefined && client.userId === userId),
        ),
      );
      const counts = new Map(clients.map((client) => [client, client.frames.length]));
      noteSessionRevoked(revocation.payload);
      harness.router.broadcast(harness.roomId);
      await until(
        () =>
          clients.every((client) =>
            expected.has(client)
              ? client.closes.length > 0
              : client.frames.length > (counts.get(client) ?? 0),
          ),
        `${revocation.name}: every socket closed or answered`,
      );
      for (const client of clients) {
        const label = `${revocation.name}, ${client.label}`;
        if (expected.has(client)) {
          assert.equal(client.closes[0]?.code, WS_CLOSE.unauthenticated, `${label}: not closed 4401`);
          closedChecked += 1;
        } else {
          assert.equal(client.closes.length, 0, `${label}: a socket the revocation does not name was closed`);
          openChecked += 1;
        }
      }
    } finally {
      await harness.close();
    }
  }
  reach(closedChecked, 8, 'revoked sockets checked');
  reach(openChecked, 52, 'sockets a revocation must leave open');
  t.diagnostic(`closed ${closedChecked}, left open ${openChecked}`);
});

test('a session closes its socket at the instant it expires, on a frame and on the sweep — examples (the two sides of the boundary, each path)', async (t) => {
  const start = 1_800_000_000_000;
  const expiresAt = start + 60_000;
  for (const path of ['frame', 'sweep'] as const) {
    t.mock.timers.enable({ apis: ['Date'], now: start });
    const harness = await hubHarness({
      sessions: [
        { token: 'token-ada', sessionId: 'ses_ada', userId: ADA.userId, expiresAt: new Date(expiresAt) },
      ],
      members: [ADA, BO],
      ...(path === 'sweep' ? { heartbeatIntervalMs: 40 } : {}),
    });
    try {
      const client = await harness.connect('Ada', 'token-ada');
      t.mock.timers.setTime(expiresAt - 1);
      if (path === 'frame') {
        client.socket.send(JSON.stringify({ type: 'ping', nonce: 'nonce-before-expiry' }));
        await until(
          () => client.frames.some(({ frame }) => frame['nonce'] === 'nonce-before-expiry'),
          'pong before expiry',
        );
      } else {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.equal(client.closes.length, 0, `${path}: closed a millisecond before the session expired`);
      t.mock.timers.setTime(expiresAt);
      const expiredAt = harness.order.next();
      if (path === 'frame') client.socket.send(JSON.stringify({ type: 'ping', nonce: 'nonce-at-expiry' }));
      await until(() => client.closes.length > 0, `${path}: close at expiry`);
      assert.equal(client.closes[0]?.code, WS_CLOSE.unauthenticated, path);
      assert.equal(client.closes[0]?.reason, 'session expired', path);
      assert.deepEqual(
        client.frames.filter(({ at }) => at > expiredAt).map(({ frame }) => frame['type']),
        [],
        `${path}: an expired session was answered`,
      );
    } finally {
      await harness.close();
      t.mock.timers.reset();
    }
  }
});

/** The catalog's card, deck and salt names as words, plus 0001's and 0007's, so every style can be built. */
const SECRET_NAMES: readonly (readonly string[])[] = [
  ['hole', 'cards'],
  ['hole', 'card'],
  ['cards'],
  ['board'],
  ['reveal'],
  ['deck'],
  ['deck', 'salts'],
  ['deck', 'cursor'],
  ['deck', 'order'],
  ['hole', 'card', 'positions'],
  ['board', 'positions'],
  ['salt'],
  ['salts'],
];
const capital = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
/** The spellings JSON and SQL in this repository use, and their case-folds. */
const SPELLINGS: Readonly<Record<string, (words: readonly string[]) => string>> = {
  camelCase: (words) => `${words[0]}${words.slice(1).map(capital).join('')}`,
  PascalCase: (words) => words.map(capital).join(''),
  snake_case: (words) => words.join('_'),
  SCREAMING_SNAKE: (words) => words.join('_').toUpperCase(),
  lowerjoined: (words) => words.join(''),
  UPPERJOINED: (words) => words.join('').toUpperCase(),
};

/** A secret, as the value each kind of field would hold, tagged so its survival is visible anywhere. */
function secretValue(tag: string, kind: number): unknown {
  const salt = `${tag
    .toLowerCase()
    .replace(/[^0-9a-f]/g, 'a')
    .padEnd(64, 'f')
    .slice(0, 64)}`;
  switch (kind % 5) {
    case 0:
      return tag;
    case 1:
      return [tag, 51, 47];
    case 2:
      return { card: 12, saltHex: salt, note: tag };
    case 3:
      return [{ index: 4, card: 33, label: tag }];
    default:
      return { cards: [tag], positions: [0, 9] };
  }
}

/** The secret at `depth`, inside objects or arrays of objects, with a public sibling at every level. */
function nest(
  key: string,
  value: unknown,
  depth: number,
  inArrays: boolean,
  publicTag: string,
): Record<string, unknown> {
  let node: Record<string, unknown> = { [key]: value, handId: publicTag };
  for (let level = 1; level < depth; level += 1) {
    node = { [`level${level}`]: inArrays ? [node] : node, roomId: publicTag };
  }
  return node;
}

interface ScrubCase {
  readonly key: string;
  readonly style: string;
  readonly depth: number;
  readonly inArrays: boolean;
  readonly kind: number;
}

function scrubCases(depths: readonly number[], styles: readonly string[]): ScrubCase[] {
  const cases: ScrubCase[] = [];
  for (const words of SECRET_NAMES) {
    for (const style of styles) {
      const key = SPELLINGS[style]?.(words);
      assert.ok(key !== undefined);
      for (const depth of depths) {
        for (const inArrays of [false, true]) {
          cases.push({ key, style, depth, inArrays, kind: cases.length });
        }
      }
    }
  }
  return cases;
}

const AUDIT_DEPTHS = [1, 2, 3, 4];
const AUDIT_CASES = scrubCases(AUDIT_DEPTHS, Object.keys(SPELLINGS));

test(`an audit detail keeps no card, deck or salt under the six listed spellings at any depth up to four — proved (exhaustive over ${SECRET_NAMES.length} names × ${Object.keys(SPELLINGS).length} spellings × ${AUDIT_DEPTHS.length} depths × 2 containers)`, (t) => {
  let survivedPublic = 0;
  for (const scrubCase of AUDIT_CASES) {
    const secret = `SECRET${scrubCase.kind}X`;
    const publicTag = `PUBLIC${scrubCase.kind}X`;
    const detail = nest(
      scrubCase.key,
      secretValue(secret, scrubCase.kind),
      scrubCase.depth,
      scrubCase.inArrays,
      publicTag,
    );
    const stored = JSON.stringify(redactDetail(detail));
    const label = `${scrubCase.key} (${scrubCase.style}) at depth ${scrubCase.depth}${scrubCase.inArrays ? ' in arrays' : ''}`;
    assert.ok(!stored.includes(secret), `${label}: survived into the audit detail: ${stored}`);
    // The oracle can see a value: a public sibling at the deepest kept level is still there.
    if (stored.includes(publicTag)) survivedPublic += 1;
  }
  reach(AUDIT_CASES.length, 624, 'audit spellings, depths and containers');
  reach(survivedPublic, 624, 'public siblings that survived, so the check could see a value');
  t.diagnostic(`cases ${AUDIT_CASES.length}, public siblings kept ${survivedPublic}`);
});

/**
 * The names the log scrub refuses in every spelling today. `cards`, `board`, `reveal` and
 * `board_positions` are not among them, and that is reported, not tested here.
 */
const LOG_NAMES: readonly (readonly string[])[] = SECRET_NAMES.filter(
  (words) => !['cards', 'board', 'reveal'].includes(words.join('')) && words.join('') !== 'boardpositions',
);
const LOG_DEPTHS = [1, 2, 3, 4, 5];

test(`a log line keeps no hole card, deck or salt field under the six listed spellings at any depth up to five — proved (exhaustive over ${LOG_NAMES.length} names × ${Object.keys(SPELLINGS).length} spellings × ${LOG_DEPTHS.length} depths × 2 containers)`, (t) => {
  const cases = scrubCases(LOG_DEPTHS, Object.keys(SPELLINGS)).filter((scrubCase) =>
    LOG_NAMES.some((words) => Object.values(SPELLINGS).some((spell) => spell(words) === scrubCase.key)),
  );
  let survivedPublic = 0;
  for (const scrubCase of cases) {
    const secret = `SECRET${scrubCase.kind}X`;
    const publicTag = `PUBLIC${scrubCase.kind}X`;
    const line = nest(
      scrubCase.key,
      secretValue(secret, scrubCase.kind),
      scrubCase.depth,
      scrubCase.inArrays,
      publicTag,
    );
    const logged = JSON.stringify(scrubLogObject(line));
    const label = `${scrubCase.key} (${scrubCase.style}) at depth ${scrubCase.depth}${scrubCase.inArrays ? ' in arrays' : ''}`;
    assert.ok(!logged.includes(secret), `${label}: survived into a log line: ${logged}`);
    if (logged.includes(publicTag)) survivedPublic += 1;
  }
  // A salt held as bytes is walked as an object by a recursive scrub, which would print it byte by byte.
  const bytes = scrubLogObject({ hand: { deckSalts: new Uint8Array([208, 81, 117]) } });
  assert.ok(!JSON.stringify(bytes).includes('208'), 'deckSalts as a Uint8Array reached a log line');
  reach(cases.length, 540, 'log spellings, depths and containers');
  reach(survivedPublic, 540, 'public siblings that survived, so the check could see a value');
  t.diagnostic(`cases ${cases.length}, public siblings kept ${survivedPublic}`);
});

const DATABASE_SKIP = databaseSkip('the audit table is exercised against the live schema');

/** Rolled back on purpose: `prl_app` may not delete from the append-only audit log, and nothing is kept. */
class RolledBack extends Error {}

async function inRolledBackTransaction(use: (tx: Db) => Promise<void>): Promise<void> {
  assert.ok(TEST_DATABASE_URL !== undefined);
  const client = testClientFor(TEST_DATABASE_URL);
  try {
    await client.begin(async (tx) => {
      await use(tx);
      throw new RolledBack();
    });
    assert.fail('the transaction committed');
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  } finally {
    await client.end({ timeout: 5 });
  }
}

/** camelCase and snake_case of every name, the two spellings the CHECKs were written in. */
const DATABASE_KEYS = [
  ...new Set(
    SECRET_NAMES.flatMap((words) => [SPELLINGS['camelCase']?.(words), SPELLINGS['snake_case']?.(words)]),
  ),
].filter((key): key is string => key !== undefined);

test(`the audit table alone refuses each card, deck and salt key at the top level — proved (exhaustive over ${DATABASE_KEYS.length} camelCase and snake_case keys)`, {
  skip: DATABASE_SKIP,
}, async () => {
  let refused = 0;
  await inRolledBackTransaction(async (tx) => {
    const insert = (detail: Record<string, unknown>) =>
      (tx as TransactionSql).savepoint(
        (sp) =>
          sp`insert into prl.audit_log (id, user_id, event, detail)
             values (${newAuditEventId()}, null, 'property.audit_probe', ${sp.json(detail as never)})`,
      );
    for (const key of DATABASE_KEYS) {
      await assert.rejects(
        insert({ [key]: 'SECRET' }),
        (error: { code?: string }) => error.code === '23514',
        `the database stored a top-level "${key}"`,
      );
      refused += 1;
    }
    // Controls: a public key is stored, and the CHECK is top-level by design, so a nested card is not
    // its business; `record` is what removes that one (next test).
    await insert({ handId: 'hand_public' });
    await insert({ outer: { holeCards: 'NESTED' } });
  });
  reach(refused, DATABASE_KEYS.length, 'keys refused by the database');
  reach(refused, 20, 'distinct keys');
});

test(`an audit row written through record() holds no secret under the six listed spellings at any depth up to four — proved (exhaustive over the ${AUDIT_CASES.length} audit cases above)`, {
  skip: DATABASE_SKIP,
}, async (t) => {
  let stored = 0;
  await inRolledBackTransaction(async (tx) => {
    for (const scrubCase of AUDIT_CASES) {
      const secret = `SECRET${scrubCase.kind}X`;
      const publicTag = `PUBLIC${scrubCase.kind}X`;
      const event = `property.audit_case_${scrubCase.kind}`;
      await record(tx, {
        event,
        detail: nest(
          scrubCase.key,
          secretValue(secret, scrubCase.kind),
          scrubCase.depth,
          scrubCase.inArrays,
          publicTag,
        ),
      });
      const [row] = await tx<{ detail: unknown }[]>`select detail from prl.audit_log where event = ${event}`;
      const text = JSON.stringify(row?.detail);
      const label = `${scrubCase.key} (${scrubCase.style}) at depth ${scrubCase.depth}`;
      assert.ok(
        text.includes(publicTag),
        `${label}: the row did not keep its public sibling, so nothing was read`,
      );
      assert.ok(!text.includes(secret), `${label}: stored in prl.audit_log: ${text}`);
      stored += 1;
    }
  });
  reach(stored, AUDIT_CASES.length, 'audit rows written and read back');
  t.diagnostic(`rows ${stored}, all rolled back`);
});

/** The Legends this build carries; twelve, so a dropped profile fails here rather than shrinking both sides. */
const RUNTIME_PROFILE_IDS = (PROFILES as readonly StrategyProfile[]).map((profile) => profile.naming.id);
assert.equal(RUNTIME_PROFILE_IDS.length, 12, 'the build no longer carries twelve Legends');

/** One spot per clause: a price to pay, a free check, and the nuts facing a bet, across streets. */
const COMPARE_SPOTS = [
  {
    name: 'a flush draw facing a bet on the flop',
    hero: 'Ah Jh',
    board: 'Kd 7h 2h',
    street: 'flop',
    pot: 210,
    toCall: 84,
    difficulty: 'educational',
  },
  {
    name: 'a free check on the turn',
    hero: 'Qc Jd',
    board: 'Ks 7h 2c 3d',
    street: 'turn',
    pot: 120,
    toCall: 0,
    difficulty: 'realistic',
  },
  {
    name: 'a royal flush facing a bet on the flop',
    hero: 'Js Ts',
    board: 'As Ks Qs',
    street: 'flop',
    pot: 300,
    toCall: 150,
    difficulty: 'expert',
  },
  {
    name: 'a middle pair facing a bet on the river',
    hero: '9c 9d',
    board: 'Kd 7h 2h 3c Ts',
    street: 'river',
    pot: 400,
    toCall: 200,
    difficulty: 'realistic',
  },
] as const;
const COMPARE_TRIALS = 8;

test(`the compare page explains the action its bar marks, never funds a fold a free check or the nuts rules out, and counts trials honestly — property-tested (${COMPARE_SPOTS.length * 12} columns: 12 profiles × ${COMPARE_SPOTS.length} spots, ${COMPARE_TRIALS} seeded trials each)`, (t) => {
  let columns = 0;
  let mixed = 0;
  let foldsRuledOut = 0;
  for (const spot of COMPARE_SPOTS) {
    const response = compareProfilesOnSpot({
      spot: {
        heroCards: parseCards(spot.hero),
        board: parseCards(spot.board),
        street: spot.street,
        pot: spot.pot,
        toCall: spot.toCall,
        heroStack: 900,
        opponentStack: 900,
        bigBlind: 10,
      },
      profileIds: RUNTIME_PROFILE_IDS,
      difficulty: spot.difficulty,
      trials: COMPARE_TRIALS,
      namingMode: 'attributed',
    });
    assert.deepEqual(
      response.entries.map((entry) => entry.profileId),
      RUNTIME_PROFILE_IDS,
      spot.name,
    );
    for (const entry of response.entries) {
      const label = `${entry.profileId} on ${spot.name} (${spot.difficulty})`;
      columns += 1;
      const shares = entry.actionDistribution.map((row) => row.probability);
      // Each share is a count of trials, they partition the trials, and the bar is the largest.
      for (const share of shares) {
        assert.ok(
          Number.isInteger(Math.round(share * COMPARE_TRIALS * 1e9) / 1e9),
          `${label}: ${share} is not a count`,
        );
      }
      assert.equal(
        Math.round(shares.reduce((sum, share) => sum + share, 0) * COMPARE_TRIALS),
        COMPARE_TRIALS,
        label,
      );
      assert.equal(
        entry.modalAction,
        entry.actionDistribution[0]?.action,
        `${label}: the bar is not the most frequent action`,
      );
      assert.ok(
        shares.every((share) => share <= (shares[0] ?? 0)),
        `${label}: a later action outnumbers the bar`,
      );
      const named = /prefers to (fold|check|call|bet|raise)\b/u.exec(entry.reasoning.modelPreference)?.[1];
      assert.equal(
        named,
        entry.modalAction,
        `${label}: the sentence explains "${named}" under a "${entry.modalAction}" bar`,
      );
      if (shares.length > 1) mixed += 1;
      if (spot.toCall === 0 || spot.hero === 'Js Ts') {
        assert.ok(
          !entry.actionDistribution.some((row) => row.action === 'fold'),
          `${label}: folded where folding is ruled out`,
        );
        foldsRuledOut += 1;
      }
    }
  }
  reach(columns, 48, 'columns compared');
  reach(mixed, 12, 'columns with more than one action, so the bar and the last trial can differ');
  reach(foldsRuledOut, 24, 'columns where a fold is ruled out');
  t.diagnostic(`columns ${columns}, mixed ${mixed}, folds ruled out ${foldsRuledOut}`);
});

const SEEDS_AT_EDGES = [null, -1, 0, 1, 1.5, MAX_BOT_SEED, MAX_BOT_SEED + 1, Number.NaN] as const;
const DIFFICULTY_SPELLINGS = [null, 'educational', 'realistic', 'expert', 'Expert', 'unknown', ''] as const;
const PROFILE_SPELLINGS = [
  null,
  ...RUNTIME_PROFILE_IDS,
  UNRECOVERABLE_BOT_PROFILE,
  ...RUNTIME_PROFILE_IDS.map((id) => id.toUpperCase()),
  ...RUNTIME_PROFILE_IDS.map((id) => `${id} `),
  'constructor',
  '',
];

test(`a stored bot seat comes back as the same Legend, or is refused for the reason it has — examples (${PROFILE_SPELLINGS.length} listed profile ids × ${DIFFICULTY_SPELLINGS.length} difficulties × ${SEEDS_AT_EDGES.length} boundary seeds)`, (t) => {
  let restored = 0;
  let refused = 0;
  const runtime = new Set(RUNTIME_PROFILE_IDS);
  const difficulties = new Set(['educational', 'realistic', 'expert']);
  for (const botProfile of PROFILE_SPELLINGS) {
    for (const botDifficulty of DIFFICULTY_SPELLINGS) {
      for (const botSeed of SEEDS_AT_EDGES) {
        const outcome = rehydrateBotSeat({ botProfile, botDifficulty, botSeed });
        const label = `${JSON.stringify(botProfile)} / ${JSON.stringify(botDifficulty)} / ${botSeed}`;
        const knownProfile = botProfile !== null && runtime.has(botProfile);
        const goodDifficulty = botDifficulty !== null && difficulties.has(botDifficulty);
        const goodSeed =
          botSeed !== null && Number.isInteger(botSeed) && botSeed >= 0 && botSeed <= 2 ** 32 - 1;
        if (knownProfile && goodDifficulty && goodSeed) {
          assert.ok(outcome.ok, `${label}: a complete row was refused`);
          assert.deepEqual(
            outcome.seat,
            { profileId: botProfile, difficulty: botDifficulty, seed: botSeed },
            label,
          );
          assert.equal(outcome.profile.naming.id, botProfile, `${label}: rehydrated as another Legend`);
          restored += 1;
          continue;
        }
        assert.equal(outcome.ok, false, `${label}: an incomplete or unknown row became a bot`);
        if (outcome.ok) continue;
        const expected =
          botProfile === null || botProfile === 'unknown'
            ? 'unrecoverable-profile'
            : !knownProfile
              ? 'unknown-profile'
              : 'incomplete-configuration';
        assert.equal(outcome.refusal.kind, expected, `${label}: refused for the wrong reason`);
        refused += 1;
      }
    }
  }
  // Every Legend can be persisted as itself, and a persisted id is one the runtime can rehydrate; the
  // placeholder is the only exception, and it is refused.
  assert.deepEqual(
    [...PERSISTABLE_BOT_PROFILES].sort(),
    [...RUNTIME_PROFILE_IDS, UNRECOVERABLE_BOT_PROFILE].sort(),
    'the persistable ids are not the twelve Legends plus the placeholder',
  );
  for (const id of PERSISTABLE_BOT_PROFILES) {
    assert.equal(
      runtime.has(id) || id === UNRECOVERABLE_BOT_PROFILE,
      true,
      `${id} is persistable and unknown`,
    );
    if (id === UNRECOVERABLE_BOT_PROFILE) assert.throws(() => durableProfile(id));
    else assert.equal(durableProfile(id), id);
  }
  reach(restored, 12 * 3 * 3, 'rows restored');
  reach(
    refused,
    PROFILE_SPELLINGS.length * DIFFICULTY_SPELLINGS.length * SEEDS_AT_EDGES.length - 108,
    'rows refused',
  );
  t.diagnostic(`restored ${restored}, refused ${refused}`);
});
