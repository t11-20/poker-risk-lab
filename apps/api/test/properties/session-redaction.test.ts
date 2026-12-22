/**
 * Hidden cards and ended sessions at the API boundary. The engine half (`redactFor`, the deck, the reveal)
 * is `packages/poker-engine/test/properties/deck-and-redact.test.ts`; this file checks what leaves the
 * process: the frames each socket actually received, the log scrub, and the audit table. Who may see a
 * card is derived from the deal and the folds this script drove, never from `viewFor` or `HandResult`.
 * Every frame is an allowlist of keys and value shapes per type, so a card under an innocent name fails.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import type { CoachTask } from '../../src/workers/equity-worker.ts';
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

/** The ids and names one seed's table can carry; every string a frame holds is one of these or a grammar. */
interface Known {
  readonly names: readonly string[];
  readonly userIds: readonly string[];
  readonly roomId: string;
  readonly handIds: readonly string[];
  readonly contexts: readonly string[];
}

/** Every note `legalActions` in `packages/poker-engine/src/betting.ts` can attach, word for word. */
const LEGAL_NOTES = [
  'Give up the hand and lose what you have already put in.',
  'Legal, but checking costs nothing.',
  'Stay in the hand for free.',
  'Calling puts your whole remaining stack in.',
  'Match the bet to see the next card.',
  'Your stack only reaches an all-in, which counts as a raise even if it is short of the minimum.',
  'Open the betting.',
  'Increase the bet. Opponents must match the new total or fold.',
] as const;

const RANK = '(?:deuce|three|four|five|six|seven|eight|nine|ten|jack|queen|king|ace)';
const RANKS = '(?:deuces|threes|fours|fives|sixes|sevens|eights|nines|tens|jacks|queens|kings|aces)';
const KICKERS = `${RANK}(?: ${RANK})* kickers?`;
/** A made hand as a player says it: a category and rank words, never a card. */
const HAND_DESCRIPTION = [
  'royal flush',
  `straight flush, ${RANK} high`,
  `four of a kind, ${RANKS}(?:, ${KICKERS})?`,
  `full house, ${RANKS} full of ${RANKS}`,
  `flush, ${RANK}(?:-${RANK})* high`,
  'straight, five high \\(the wheel\\)',
  `straight, ${RANK} high`,
  `three of a kind, ${RANKS}(?:, ${KICKERS})?`,
  `two pair, ${RANKS} and ${RANKS}(?:, ${KICKERS})?`,
  `pair of ${RANKS}, ${KICKERS}`,
  `high card ${RANK}, ${KICKERS}`,
]
  .map((form) => `(?:${form})`)
  .join('|');

const RANK_WORDS = RANK.slice(3, -1).split('|');
const RANKS_WORDS = RANKS.slice(3, -1).split('|');

/** A made hand: category 0 (high card) to 8 (straight flush), then its ranks in order of significance. */
interface Made {
  readonly category: number;
  readonly ranks: readonly number[];
}

const beats = (left: Made, right: Made): boolean => {
  const a = [left.category, ...left.ranks];
  const b = [right.category, ...right.ranks];
  const at = a.findIndex((value, index) => value !== b[index]);
  return at >= 0 && (a[at] as number) > (b[at] as number);
};

/** Five cards ranked by the rules of hold'em, counting ranks and suits; a card is rank × 4 + suit. */
function rankFive(five: readonly number[]): Made {
  const ranks = five.map((card) => Math.floor(card / 4));
  const flush = new Set(five.map((card) => card % 4)).size === 1;
  const counts = new Map<number, number>();
  for (const rank of ranks) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  const groups = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const byGroup = groups.map(([rank]) => rank);
  const shape = groups.map(([, count]) => count).join('');
  const distinct = [...counts.keys()].sort((a, b) => b - a);
  const wheel = distinct.join(',') === '12,3,2,1,0';
  const straightHigh =
    distinct.length === 5 && ((distinct[0] as number) - (distinct[4] as number) === 4 || wheel)
      ? wheel
        ? 3
        : (distinct[0] as number)
      : null;
  if (straightHigh !== null && flush) return { category: 8, ranks: [straightHigh] };
  if (shape === '41') return { category: 7, ranks: byGroup };
  if (shape === '32') return { category: 6, ranks: byGroup };
  if (flush) return { category: 5, ranks: distinct };
  if (straightHigh !== null) return { category: 4, ranks: [straightHigh] };
  if (shape === '311') return { category: 3, ranks: byGroup };
  if (shape === '221') return { category: 2, ranks: byGroup };
  if (shape === '2111') return { category: 1, ranks: byGroup };
  return { category: 0, ranks: distinct };
}

/** The best of every five-card choice from the seven, by enumeration rather than the engine's bit masks. */
function bestHand(cards: readonly number[]): Made {
  let best: Made | null = null;
  for (let skipA = 0; skipA < cards.length; skipA += 1) {
    for (let skipB = skipA + 1; skipB < cards.length; skipB += 1) {
      const made = rankFive(cards.filter((_, index) => index !== skipA && index !== skipB));
      if (best === null || beats(made, best)) best = made;
    }
  }
  assert.ok(best, 'no five cards to rank');
  return best;
}

/** The score as `evaluate.ts` documents it: category in bits 20..23, a nibble per rank, unused 0. */
const scoreOf = (hand: Made): number =>
  [0, 1, 2, 3, 4].reduce((score, at) => score * 16 + (hand.ranks[at] ?? 0), hand.category);

/** A description read back into its category and the ranks it names; null outside the grammar. */
function readDescription(text: string): Made | null {
  const one = (word: string | undefined) => RANK_WORDS.indexOf(word ?? '');
  const many = (word: string | undefined) => RANKS_WORDS.indexOf(word ?? '');
  const kickers = (list: string | undefined) => (list === undefined ? [] : list.split(' ').map(one));
  const forms: readonly (readonly [RegExp, (match: RegExpExecArray) => Made])[] = [
    [/^royal flush$/, () => ({ category: 8, ranks: [12] })],
    [/^straight flush, (\w+) high$/, (m) => ({ category: 8, ranks: [one(m[1])] })],
    [
      /^four of a kind, (\w+)(?:, (\w+) kicker)?$/,
      (m) => ({ category: 7, ranks: [many(m[1]), ...kickers(m[2])] }),
    ],
    [/^full house, (\w+) full of (\w+)$/, (m) => ({ category: 6, ranks: [many(m[1]), many(m[2])] })],
    [/^flush, ([\w-]+) high$/, (m) => ({ category: 5, ranks: (m[1] ?? '').split('-').map(one) })],
    [/^straight, five high \(the wheel\)$/, () => ({ category: 4, ranks: [3] })],
    [/^straight, (\w+) high$/, (m) => ({ category: 4, ranks: [one(m[1])] })],
    [
      /^three of a kind, (\w+)(?:, ([\w ]+) kickers?)?$/,
      (m) => ({ category: 3, ranks: [many(m[1]), ...kickers(m[2])] }),
    ],
    [
      /^two pair, (\w+) and (\w+)(?:, (\w+) kicker)?$/,
      (m) => ({ category: 2, ranks: [many(m[1]), many(m[2]), ...kickers(m[3])] }),
    ],
    [/^pair of (\w+), ([\w ]+) kickers?$/, (m) => ({ category: 1, ranks: [many(m[1]), ...kickers(m[2])] })],
    [/^high card (\w+), ([\w ]+) kickers?$/, (m) => ({ category: 0, ranks: [one(m[1]), ...kickers(m[2])] })],
  ];
  for (const [form, read] of forms) {
    const match = form.exec(text);
    if (match === null) continue;
    const made = read(match);
    return made.ranks.every((rank) => rank >= 0) ? made : null;
  }
  return null;
}

/**
 * How many ranks a description of `hand` names among the `shown` hands, by the rule `describeAmong`
 * states: up to the rank that splits it from a shown hand of its category, never fewer than the floor.
 */
function namedRanks(hand: Made, shown: readonly Made[]): number {
  let depth = 0;
  for (const other of shown) {
    if (other.category !== hand.category) continue;
    const at = hand.ranks.findIndex((rank, index) => rank !== other.ranks[index]);
    if (at >= 0) depth = Math.max(depth, at + 1);
  }
  const byCategory = [
    1 + Math.max(depth - 1, 2),
    1 + Math.max(depth - 1, 1),
    depth > 2 ? 3 : 2,
    depth > 1 ? depth : 1,
    1,
    Math.max(depth, 1),
    2,
    depth > 1 ? 2 : 1,
    1,
  ];
  return byCategory[hand.category] ?? 0;
}

/**
 * A description is true of a hand when it names its category and a leading run of its ranks, in order.
 * Given the hands shown with it, the run must be exactly as long as they require: a longer one tells the
 * table about ranks no shown hand explains, such as a folded hand's.
 */
function describes(text: string, hand: Made, shown?: readonly Made[]): boolean {
  const said = readDescription(text);
  return (
    said !== null &&
    said.category === hand.category &&
    said.ranks.length >= 1 &&
    said.ranks.every((rank, index) => rank === hand.ranks[index]) &&
    (shown === undefined || said.ranks.length === namedRanks(hand, shown))
  );
}

const NONCE = /^[A-Za-z0-9_-]{8,64}$/;
const ACTION_ID = /^act-\d{6}$/;

/** Every frame type a client may receive, keyed and shaped, for one seed's table. */
function frameShapes(known: Known): Readonly<Record<string, Shape>> {
  const { names, userIds } = known;
  const name = `(?:${names.map(escapeName).join('|')})`;
  const chips = '\\d{1,3}(?:,\\d{3})*';
  const user = oneOf(...userIds);
  const handId = oneOf(...known.handIds);
  const context = oneOf(...known.contexts);
  const pot: Shape = {
    fields: {
      amount: 'nonNegative',
      eligibleSeats: arrayOf('seat'),
      capPerSeat: 'nonNegative',
      index: 'nonNegative',
    },
  };
  const pair = arrayOf('card');
  /** A reveal names a deck position, its card and that card's salt; the test ties all three to the root. */
  const result: Shape = {
    fields: {
      showdowns: arrayOf({
        fields: {
          seat: 'seat',
          playerId: user,
          holeCards: pair,
          score: 'int',
          description: matching(new RegExp(`^(?:${HAND_DESCRIPTION})$`)),
          bestFive: arrayOf('card'),
        },
      }),
      pots: arrayOf(pot),
      awards: arrayOf({
        fields: {
          potIndex: 'nonNegative',
          amount: 'nonNegative',
          seat: 'seat',
          playerId: user,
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
              context,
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
  const view: Shape = {
    fields: {
      handId,
      roomId: oneOf(known.roomId),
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
          playerId: user,
          // Never absent, so a client cannot fall back to whoever holds the chair now. A retained finished
          // hand can name a player who has since left, whose playerId the same view already carries.
          displayName: oneOf(...names),
          stack: 'nonNegative',
          committedThisStreet: 'nonNegative',
          committedTotal: 'nonNegative',
          status: oneOf('active', 'folded', 'allIn', 'sittingOut'),
          position: nullable(oneOf('BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'HJ', 'CO', 'BTN/SB')),
          holeCards: nullable(pair),
          isSelf: 'boolean',
          isButton: 'boolean',
          isToAct: 'boolean',
        },
      }),
      toAct: nullable('seat'),
      betLevel: 'nonNegative',
      minimumRaiseTo: 'nonNegative',
      potTotal: 'nonNegative',
      pots: arrayOf(pot),
      forcedBets: arrayOf({
        fields: {
          kind: oneOf('ante', 'smallBlind', 'bigBlind'),
          seat: 'seat',
          amount: 'nonNegative',
          wasShort: 'boolean',
        },
      }),
      actions: arrayOf({
        fields: {
          sequence: 'nonNegative',
          seat: 'seat',
          playerId: user,
          street: oneOf('preflop', 'flop', 'turn', 'river'),
          action: {
            fields: { type: oneOf('fold', 'check', 'call', 'bet', 'raise'), to: 'nonNegative' },
            optional: ['to'],
          },
          amountPaid: 'nonNegative',
          betLevelAfter: 'nonNegative',
          potAfter: 'nonNegative',
          wasAutomatic: 'boolean',
          actionId: nullable(matching(ACTION_ID)),
        },
      }),
      actionSequence: 'nonNegative',
      legalActions: arrayOf({
        fields: {
          type: oneOf('fold', 'check', 'call', 'bet', 'raise'),
          minTo: 'nonNegative',
          maxTo: 'nonNegative',
          costAtMin: 'nonNegative',
          allInAtMax: 'boolean',
          note: oneOf(...LEGAL_NOTES),
        },
        optional: ['minTo', 'maxTo', 'costAtMin', 'allInAtMax', 'note'],
      }),
      amountToCall: 'nonNegative',
      commitmentRoot: 'digest',
      commitmentContext: context,
      result: nullable(result),
      viewerSeat: nullable('seat'),
      randomSourceKind: oneOf('deterministic-test-only'),
    },
  };
  const room: Shape = {
    fields: {
      id: oneOf(known.roomId),
      name: oneOf('Property table'),
      ownerUserId: nullable(user),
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
          userId: user,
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
      createdAt: oneOf('2026-08-17T12:00:00.000Z'),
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
        userId: user,
        room,
        seat: nullable('seat'),
        serverTimeMs: 'nonNegative',
      },
    },
    state: {
      fields: {
        type: oneOf('state'),
        view: nullable(view),
        room,
        deadlineMs: nullable('nonNegative'),
        serverTimeMs: 'nonNegative',
        revision: 'nonNegative',
      },
    },
    'event:handStarted': event('handStarted', { handId, commitmentRoot: 'digest' }),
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
      summaries: arrayOf(matching(new RegExp(`^${name} shows (?:${HAND_DESCRIPTION})\\.$`))),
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

/** What the analyser may be handed: the requester's pair, the board so far, and opponents only as ranges. */
function coachTaskShape(names: readonly string[]): Shape {
  return {
    fields: {
      kind: oneOf('coach'),
      spec: {
        fields: {
          heroLabel: oneOf('you'),
          heroCards: arrayOf('card'),
          board: arrayOf('card'),
          opponents: arrayOf({
            fields: {
              kind: oneOf('topPercent'),
              // A shared name carries its 1-based seat, as the seat plates show it.
              label: matching(new RegExp(`^(?:${names.map(escapeName).join('|')})(?: \\(seat [1-6]\\))?$`)),
              percent: oneOf(40),
              rangeName: oneOf('the strongest 40%'),
            },
          }),
        },
      },
      street: oneOf('preflop', 'flop', 'turn', 'river'),
      pot: 'nonNegative',
      contestablePot: 'nonNegative',
      toCall: 'nonNegative',
      heroCommittedThisStreet: 'nonNegative',
      heroStack: 'nonNegative',
      opponentStacks: arrayOf({ fields: { behind: 'nonNegative', committedThisStreet: 'nonNegative' } }),
      bigBlind: 'nonNegative',
      minimumRaiseTo: 'nonNegative',
      legalActions: arrayOf(oneOf('fold', 'check', 'call', 'bet', 'raise')),
      samples: 'nonNegative',
      seed: 'nonNegative',
      preflopGuide: oneOf(true),
    },
    optional: ['minimumRaiseTo'],
  };
}

/**
 * The root a reveal entry proves, from `commitment.ts`'s published formula, written again here:
 * leaf = SHA256(0x00 ‖ version ‖ len(context) ‖ context ‖ index ‖ salt ‖ card), node = SHA256(0x01 ‖ l ‖ r).
 * A salt from another position, or anything but sibling hashes in the proof, folds to another root.
 */
function provenRoot(
  context: string,
  entry: { index: number; card: number; saltHex: string; proof: readonly string[] },
): string {
  const u32 = (value: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value, 0);
    return bytes;
  };
  const contextBytes = Buffer.from(context, 'utf8');
  let node = createHash('sha256')
    .update(
      Buffer.concat([
        Buffer.from([0]),
        Buffer.from('prl-deck-v2', 'utf8'),
        u32(contextBytes.length),
        contextBytes,
        u32(entry.index),
        Buffer.from(entry.saltHex, 'hex'),
        Buffer.from([entry.card]),
      ]),
    )
    .digest();
  let position = entry.index;
  for (const sibling of entry.proof) {
    const other = Buffer.from(sibling, 'hex');
    const [left, right] = position % 2 === 0 ? [node, other] : [other, node];
    node = createHash('sha256')
      .update(Buffer.concat([Buffer.from([1]), left, right]))
      .digest();
    position = Math.floor(position / 2);
  }
  return entry.proof.length === 6 ? node.toString('hex') : '';
}

type Ending = 'fold-out' | 'showdown' | 'one-folded' | 'all-in';
const ENDINGS: readonly Ending[] = ['fold-out', 'showdown', 'one-folded', 'all-in'];
const STREETS = ['preflop', 'flop', 'turn', 'river'] as const;

/** One dealt hand as the script saw it: who holds what, who folded and when it ended. */
interface HandRecord {
  readonly handId: string;
  readonly number: number;
  readonly root: string;
  readonly context: string;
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
  readonly displayNames: ReadonlyMap<string, string>;
  readonly maxSeats: number;
  readonly departures: Map<Tab, number>;
  readonly coachedTabs: Map<Tab, Coached>;
  readonly endings: Ending[];
  readonly known: Known;
}

/** One live coach request: who asked, during which hand and street, and the task the analyser got. */
interface Coached {
  readonly requestId: string;
  readonly userId: string;
  readonly hand: HandRecord;
  readonly street: string;
  readonly task: CoachTask;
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
    // The harness mints the id and the engine documents the context, so neither is read off the deal.
    const number = handIndex + 1;
    const handId = `hand_${harness.roomId}_${number}`;
    const hand: HandRecord = {
      handId,
      number,
      root: deal.commitmentRoot,
      context: `${harness.roomId}:${number}:${handId}`,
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
        const before = harness.coach.calls.length;
        harness.send(actorTab, { type: 'requestCoach', requestId: id });
        await settle();
        const call = harness.coach.calls[before];
        assert.ok(call, `seed ${seed}: the actor's coach request never reached the analyser`);
        // A spectator asking gets a refusal and nothing about anyone's cards.
        harness.send(watcher, { type: 'requestCoach', requestId: requestId('coach') });
        await settle();
        assert.equal(
          harness.coach.calls.length,
          before + 1,
          `seed ${seed}: the analyser ran for a spectator`,
        );
        const street = view['street'] as string;
        coachedTabs.set(actorTab, { requestId: id, userId: actorId, hand, street, task: call.task });
        call.resolve(fakeReport(id));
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
  const known: Known = {
    names,
    userIds: members.map((member) => member.userId),
    roomId: harness.roomId,
    handIds: hands.map((hand) => hand.handId),
    contexts: hands.map((hand) => hand.context),
  };
  const displayNames = new Map(members.map((member) => [member.userId, member.displayName]));
  return { harness, hands, names, displayNames, maxSeats, departures, coachedTabs, endings, known };
}

interface Shown {
  readonly seat: number;
  readonly playerId: string;
  readonly holeCards: readonly number[];
  readonly score: number;
  readonly description: string;
  readonly bestFive: readonly number[];
}

interface Reveal {
  readonly commitment: { readonly root: string; readonly context: string };
  readonly cards: readonly { index: number; card: number; saltHex: string; proof: readonly string[] }[];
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
    coachTasks: 0,
    sameNameSelf: 0,
    rootsTied: 0,
    namesTied: 0,
    descriptionsTied: 0,
    summariesTied: 0,
    revealCardsProven: 0,
    revealControls: 0,
    noncesEchoed: 0,
  };
  const handsWithReveal = new Set<string>();
  const handsWithoutReveal = new Set<string>();
  const categoriesDescribed = new Set<number>();
  const types = new Map<string, number>();
  for (const seed of SEEDS) {
    const played = await playSeed(seed);
    const { harness, hands, names, maxSeats } = played;
    const made = new Map<string, Made>();
    const madeBy = (hand: HandRecord, user: string): Made => {
      const key = `${hand.handId} ${user}`;
      const found = made.get(key) ?? bestHand([...(hand.pairs.get(user) ?? []), ...hand.finalBoard]);
      made.set(key, found);
      return found;
    };
    const shapes = frameShapes(played.known);
    for (const [tab, coached] of played.coachedTabs) {
      const where = `seed ${seed}, ${tab.userId}'s coach task`;
      const pair = coached.hand.pairs.get(coached.userId) ?? [];
      const boardSoFar = coached.hand.finalBoard.slice(0, BOARD_COUNT[coached.street]);
      conform(coached.task, coachTaskShape(names), where, {
        cards: new Set([...pair, ...boardSoFar]),
        maxSeats,
      });
      assert.deepEqual(
        coached.task.spec.heroCards,
        pair,
        `${where}: analysed another pair than the requester's`,
      );
      assert.deepEqual(
        coached.task.spec.board,
        boardSoFar,
        `${where}: analysed another board than the dealt one`,
      );
      assert.equal(coached.task.street, coached.street, `${where}: analysed another street`);
      counts.coachTasks += 1;
    }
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
          // The report is the stand-in's; what was analysed is checked against the requester above.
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
        if (type === 'welcome' || type === 'pong') {
          const echoed = String(frame[type === 'welcome' ? 'clientNonce' : 'nonce']);
          assert.ok(tab.nonces.has(echoed), `${where}: echoed ${echoed}, a nonce this tab never sent`);
          counts.noncesEchoed += 1;
        }
        if (key === 'event:handStarted' && hand !== null) {
          const started = frame['event'] as Record<string, unknown>;
          assert.equal(started['handId'], hand.handId, `${where}: started another hand`);
          assert.equal(
            started['commitmentRoot'],
            hand.root,
            `${where}: announced another root than the deal's`,
          );
          counts.rootsTied += 1;
        }
        if (type === 'state') {
          assert.ok((frame['revision'] as number) > revision, `${where}: revision did not increase`);
          revision = frame['revision'] as number;
          const view = frame['view'] as Record<string, unknown> | null;
          if (view !== null && hand !== null) {
            const own = hand.seatOf.get(tab.userId) ?? null;
            assert.equal(view['viewerSeat'], own, `${where}: the view is not this person's seat`);
            assert.equal(view['handId'], hand.handId, `${where}: a view of another hand`);
            assert.equal(view['handNumber'], hand.number, `${where}: a view numbered as another hand`);
            assert.equal(view['commitmentRoot'], hand.root, `${where}: another root than the deal's`);
            assert.equal(
              view['commitmentContext'],
              hand.context,
              `${where}: another context than the deal's`,
            );
            counts.rootsTied += 1;
            // The shape allows any known name, so the pairing with the seat's own player is checked here.
            for (const seat of view['seats'] as readonly { playerId: string; displayName: string }[]) {
              assert.equal(
                seat.displayName,
                played.displayNames.get(seat.playerId),
                `${where}: ${seat.playerId}'s seat carries another member's name`,
              );
              counts.namesTied += 1;
            }
            const reveal = (view['result'] as { reveal?: Reveal } | null)?.reveal;
            if (reveal !== undefined) {
              assert.equal(reveal.commitment.root, hand.root, `${where}: the reveal names another root`);
              assert.equal(
                reveal.commitment.context,
                hand.context,
                `${where}: the reveal names another hand`,
              );
              for (const entry of reveal.cards) {
                assert.equal(
                  provenRoot(hand.context, entry),
                  hand.root,
                  `${where}: reveal of position ${entry.index} does not prove its card with its salt`,
                );
                counts.revealCardsProven += 1;
              }
              (reveal.cards.length > 0 ? handsWithReveal : handsWithoutReveal).add(hand.handId);
              const [first, second] = reveal.cards;
              if (counts.revealControls === 0 && first !== undefined && second !== undefined) {
                // Negative controls: the fold detects a neighbour's salt, a salt as a proof, another hand.
                const forged = [
                  { ...first, saltHex: second.saltHex },
                  { ...first, proof: [first.saltHex, ...first.proof.slice(1)] },
                  { ...first, index: second.index },
                ];
                for (const entry of forged) assert.notEqual(provenRoot(hand.context, entry), hand.root);
                assert.notEqual(provenRoot(`${hand.context}x`, first), hand.root);
                counts.revealControls += 1;
              }
            }
            const showdowns = (view['result'] as { showdowns?: readonly Shown[] } | null)?.showdowns ?? [];
            for (const shown of showdowns) {
              const user: string | undefined = [...hand.seatOf].find(([, seat]) => seat === shown.seat)?.[0];
              assert.ok(
                user !== undefined && hand.pairs.has(user) && !hand.folded.has(user),
                `${where}: seat ${shown.seat} was shown and is not still in`,
              );
              assert.equal(shown.playerId, user, `${where}: seat ${shown.seat} shown under another player`);
              const pair: readonly number[] = hand.pairs.get(user) ?? [];
              assert.deepEqual(shown.holeCards, pair, `${where}: seat ${shown.seat} shown with another pair`);
              const truth = madeBy(hand, user);
              assert.ok(
                describes(
                  shown.description,
                  truth,
                  showdowns.map((entry) => {
                    const who = [...hand.seatOf].find(([, seat]) => seat === entry.seat)?.[0] ?? '';
                    return madeBy(hand, who);
                  }),
                ),
                `${where}: seat ${shown.seat} described as "${shown.description}", not its own hand`,
              );
              assert.ok(
                shown.bestFive.length === 5 &&
                  shown.bestFive.every((card) => pair.includes(card) || hand.finalBoard.includes(card)),
                `${where}: seat ${shown.seat}'s best five are not from its pair and the board`,
              );
              assert.equal(shown.score, scoreOf(truth), `${where}: seat ${shown.seat}'s score`);
              assert.deepEqual(rankFive(shown.bestFive), truth, `${where}: seat ${shown.seat}'s best five`);
              counts.descriptionsTied += 1;
              categoriesDescribed.add(truth.category);
            }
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
          const summaries = (frame['event'] as { summaries: string[] }).summaries;
          const fits = (summary: string, user: string): boolean => {
            const said = /^(.+?) shows (.+)\.$/.exec(summary);
            return (
              said !== null &&
              said[1] === played.displayNames.get(user) &&
              describes(
                said[2] ?? '',
                madeBy(hand, user),
                [...hand.pairs.keys()]
                  .filter((other) => !hand.folded.has(other))
                  .map((other) => madeBy(hand, other)),
              )
            );
          };
          // Two players share a name, so each summary is matched to a distinct seat still in.
          const assign = (rest: readonly string[], free: readonly string[]): boolean =>
            rest.length === 0 ||
            free.some(
              (user) =>
                fits(rest[0] as string, user) &&
                assign(
                  rest.slice(1),
                  free.filter((other) => other !== user),
                ),
            );
          const inHand = [...hand.pairs.keys()].filter((user) => !hand.folded.has(user));
          assert.ok(
            assign(summaries, inHand),
            `${where}: ${JSON.stringify(summaries)} do not each name a seat still in and its own hand`,
          );
          counts.summariesTied += summaries.length;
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
  reach(
    counts.coachTasks,
    30,
    'preflop coach tasks checked against the requester (no board yet: every request is on the first step)',
  );
  reach(counts.rootsTied, 4000, 'roots and contexts tied to the deal');
  reach(counts.namesTied, 10000, "display names tied to their seat's own player");
  reach(counts.descriptionsTied, 2000, "showdown entries described as their own seat's hand");
  reach(categoriesDescribed.size, 5, 'hand categories described at a showdown');
  reach(counts.summariesTied, 700, 'showdown summaries naming a seat still in and its own hand');
  reach(counts.revealCardsProven, 300, 'revealed cards folded through their proof to the root');
  reach(handsWithReveal.size, 30, 'hands whose reveal proved at least one card');
  reach(handsWithoutReveal.size, 5, 'hands with an empty reveal, pinned by the root alone');
  reach(counts.revealControls, 1, 'forged reveal entries refused');
  reach(counts.noncesEchoed, 400, 'welcomes and pongs echoing a nonce the tab sent');
  reach(counts.coachRefusals, 30, 'coach refusals to a spectator');
  reach(counts.sameNameSelf, 100, 'views for one of two players named Alex');
  const anyTable: Known = { names: ['x'], userIds: ['x'], roomId: 'x', handIds: ['x'], contexts: ['x'] };
  for (const key of Object.keys(frameShapes(anyTable))) reach(types.get(key) ?? 0, 1, `${key} frames`);
  reach(types.get('event:seatTimedOut') ?? 0, 40, 'seats that ran out of time');
  reach(types.get('pong') ?? 0, 150, 'pongs');
  t.diagnostic(
    `${JSON.stringify({ ...counts, handsWithReveal: handsWithReveal.size, handsWithoutReveal: handsWithoutReveal.size, categoriesDescribed: [...categoriesDescribed].sort() })} ${JSON.stringify(Object.fromEntries(types))}`,
  );
});

/** Seven cards, then descriptions true of them and descriptions that name another hand. */
const DESCRIBED: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  [
    '9h 9c Th 8d 4s 2c 3h',
    [
      'pair of nines, ten kicker',
      'pair of nines, ten eight kickers',
      'pair of nines, ten eight four kickers',
    ],
    ['pair of nines, ten six four kickers', 'pair of tens, nine kicker', 'two pair, nines and tens'],
  ],
  [
    'Ah 2d 3c 4s 5h Kd Kc',
    ['straight, five high (the wheel)'],
    ['straight, ace high', 'pair of kings, ace kicker'],
  ],
  ['2c 2d 2h Ks Kd 7c 4h', ['full house, deuces full of kings'], ['full house, kings full of deuces']],
  ['Ah 9h Kh 7h 2h 3c 4d', ['flush, ace high', 'flush, ace-king-nine high'], ['flush, ace-king-eight high']],
  ['Ah Kh Qh Jh Th 2c 3d', ['royal flush'], ['flush, ace high', 'straight, ace high']],
  ['5d 6d 7d 8d 9d Td 2c', ['straight flush, ten high'], ['straight flush, nine high', 'flush, ten high']],
  [
    '7c 7d 7h 7s Kd 2c 3h',
    ['four of a kind, sevens', 'four of a kind, sevens, king kicker'],
    ['four of a kind, sevens, three kicker', 'full house, sevens full of kings'],
  ],
  ['Kh Qd 9c 7s 5h 3d 2c', ['high card king, queen nine kickers'], ['high card king, queen eight kickers']],
];

test(`a hand description is read back against the seven cards it was made from, and another hand's ranks are refused — examples (${DESCRIBED.length} hands)`, () => {
  for (const [cards, truths, others] of DESCRIBED) {
    const hand = bestHand(parseCards(cards));
    for (const text of truths) assert.ok(describes(text, hand), `${cards}: "${text}" was refused`);
    for (const text of others) assert.ok(!describes(text, hand), `${cards}: "${text}" was accepted`);
    for (const text of truths)
      assert.match(text, new RegExp(`^(?:${HAND_DESCRIPTION})$`), `${text}: outside the grammar`);
  }
  // The documented layout, read off one hand by hand: a pair of nines with ten, eight and four.
  assert.equal(scoreOf(bestHand(parseCards('9h 9c Th 8d 4s 2c 3h'))), 0x178620);
});

/** Follows `fields`, `nullable` and `array` down to one leaf's shape, as `conform` would reach it. */
function shapeAt(shape: Shape, path: readonly string[]): Shape {
  let at = shape;
  for (const step of path) {
    while (typeof at === 'object' && ('nullable' in at || 'array' in at))
      at = 'nullable' in at ? at.nullable : at.array;
    assert.ok(typeof at === 'object' && 'fields' in at, `no fields at ${step}`);
    const next = at.fields[step];
    assert.ok(next, `no ${step}`);
    at = next;
  }
  while (typeof at === 'object' && ('nullable' in at || 'array' in at))
    at = 'nullable' in at ? at.nullable : at.array;
  return at;
}

/** Strings a card or hex denylist let through, each in the field where it was shown to pass. */
const SMUGGLED: readonly (readonly [string, readonly string[], string])[] = [
  ['a pair with no separator', ['view', 'legalActions', 'note'], 'Open the betting. AhKd'],
  ['a pair in lower case', ['view', 'legalActions', 'note'], 'Open the betting. ah kd'],
  ['a ten as 10', ['view', 'legalActions', 'note'], 'Open the betting. 10h'],
  ['a unicode suit', ['view', 'legalActions', 'note'], 'Open the betting. A♠'],
  ['a showdown naming cards', ['view', 'result', 'showdowns', 'description'], 'pair of aces, AhKd kicker'],
  ['a showdown in lower case', ['view', 'result', 'showdowns', 'description'], 'pair of aces, ah kd kickers'],
  ['two salts run together', ['view', 'commitmentContext'], 'ab'.repeat(64)],
  ['a salt as a hand id', ['view', 'handId'], 'cd'.repeat(32)],
  ['a pair after a player id', ['view', 'seats', 'playerId'], 'usr_p0 AhKd'],
  ['a salt as an action id', ['view', 'actions', 'actionId'], 'ef'.repeat(32)],
];

test(`a frame string is one of the table's own values or a grammar, so a card or salt spelled any way is refused — examples (${SMUGGLED.length + 4} probes and their controls)`, () => {
  const known: Known = {
    names: ['Alex', 'Player 0'],
    userIds: ['usr_p0', 'usr_p1'],
    roomId: 'room_prop_1',
    handIds: ['hand_room_prop_1_1'],
    contexts: ['room_prop_1:1:hand_room_prop_1_1'],
  };
  const shapes = frameShapes(known);
  const state = shapes['state'] as Shape;
  const everyone: Entitlement = {
    cards: new Set(Array.from({ length: 52 }, (_, card) => card)),
    maxSeats: 6,
  };
  const refused = (value: unknown, shape: Shape) => {
    assert.throws(() => conform(value, shape, 'probe', everyone), /probe/);
  };
  for (const [what, path, value] of SMUGGLED) {
    const leaf = shapeAt(state, path);
    assert.throws(
      () => conform(value, leaf, what, everyone),
      new RegExp(escapeName(what)),
      `${what} was accepted`,
    );
  }
  // Controls: the same leaves accept what the table really sends.
  conform('Open the betting.', shapeAt(state, ['view', 'legalActions', 'note']), 'note', everyone);
  conform(
    'pair of aces, king queen kickers',
    shapeAt(state, ['view', 'result', 'showdowns', 'description']),
    'description',
    everyone,
  );
  conform(
    'room_prop_1:1:hand_room_prop_1_1',
    shapeAt(state, ['view', 'commitmentContext']),
    'context',
    everyone,
  );
  conform('act-000009', shapeAt(state, ['view', 'actions', 'actionId']), 'action id', everyone);
  const showdown = shapeAt(shapes['event:showdown'] as Shape, ['summaries']);
  for (const summary of ['Alex shows AhKd.', 'Alex shows ah kd.', 'Alex shows 10h.', 'Alex shows A♠.'])
    refused(summary, showdown);
  conform('Alex shows straight, five high (the wheel).', showdown, 'summary', everyone);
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
/** The spellings JSON, SQL and HTTP headers in this repository use, and their case-folds. */
const SPELLINGS: Readonly<Record<string, (words: readonly string[]) => string>> = {
  camelCase: (words) => `${words[0]}${words.slice(1).map(capital).join('')}`,
  PascalCase: (words) => words.map(capital).join(''),
  snake_case: (words) => words.join('_'),
  SCREAMING_SNAKE: (words) => words.join('_').toUpperCase(),
  lowerjoined: (words) => words.join(''),
  UPPERJOINED: (words) => words.join('').toUpperCase(),
  'kebab-case': (words) => words.join('-'),
};

/** A secret, as the value each kind of field would hold, tagged so its survival is visible anywhere. */
function secretValue(tag: string, kind: number): unknown {
  const salt = `${tag
    .toLowerCase()
    .replace(/[^0-9a-f]/g, 'a')
    .padEnd(64, 'f')
    .slice(0, 64)}`;
  switch (kind) {
    case 0:
      return tag;
    case 1:
      return [tag, 51, 47];
    case 2:
      return { card: 12, saltHex: salt, note: tag };
    case 3:
      return [{ index: 4, card: 33, label: tag }];
    default:
      return { entries: [tag], at: [0, 9] };
  }
}
const VALUE_KINDS = [0, 1, 2, 3, 4];

/** The secret at `depth`, inside objects or arrays of objects, beside `deepTag`; every wrapper holds `outerTag`. */
function nest(
  key: string,
  value: unknown,
  place: Place,
  deepTag: string,
  outerTag: string,
): Record<string, unknown> {
  let node: Record<string, unknown> = { [key]: value, handId: deepTag };
  for (let level = 1; level < place.depth; level += 1) {
    node = { [`level${level}`]: place.inArrays ? [node] : node, roomId: outerTag };
  }
  return node;
}

/** Where a value sits: how deep, whether each level is an array of one object, and what kind it is. */
interface Place {
  readonly depth: number;
  readonly inArrays: boolean;
  readonly kind: number;
}

/**
 * Every place in depths 1..7 where `scrub` keeps a value under a key no rule names. Deeper the scrub
 * truncates, so a secret there vanishes whatever its key and a case there could not fail. Each test
 * pins its list and checks it against this measurement last, so a leak fails as a leak first.
 */
function keptPlaces(scrub: (value: Record<string, unknown>) => unknown): Place[] {
  const kept: Place[] = [];
  for (let depth = 1; depth <= 7; depth += 1) {
    // At depth 1 there is no wrapper, so the array row would repeat the object row.
    for (const inArrays of depth === 1 ? [false] : [false, true]) {
      for (const kind of VALUE_KINDS) {
        const place = { depth, inArrays, kind };
        const out = JSON.stringify(scrub(nest('innocentField', secretValue('KEPTX', kind), place, 'D', 'O')));
        if (out.includes('KEPTX')) kept.push(place);
      }
    }
  }
  return kept;
}

/** Rows of [depth, in arrays, last value kind kept]; kinds run from a bare string to nested containers. */
const placesFrom = (rows: readonly (readonly [number, boolean, number])[]): Place[] =>
  rows
    .flatMap(([depth, inArrays, lastKind]) =>
      VALUE_KINDS.filter((kind) => kind <= lastKind).map((kind) => ({ depth, inArrays, kind })),
    )
    .sort(
      (left, right) =>
        left.depth - right.depth || Number(left.inArrays) - Number(right.inArrays) || left.kind - right.kind,
    );

const describePlaces = (places: readonly Place[]): string =>
  [false, true]
    .map((inArrays) => {
      const rows = places.filter((place) => place.inArrays === inArrays);
      const deepest = Math.max(...rows.map((place) => place.depth));
      const kinds = rows.filter((place) => place.depth === deepest).length;
      return `${inArrays ? 'arrays' : 'objects'} to depth ${deepest} (${kinds} of ${VALUE_KINDS.length} value kinds there)`;
    })
    .join(', ');

interface ScrubCase {
  readonly key: string;
  readonly style: string;
  readonly place: Place;
  readonly id: number;
}

function scrubCases(names: readonly (readonly string[])[], places: readonly Place[]): ScrubCase[] {
  const cases: ScrubCase[] = [];
  for (const words of names) {
    for (const [style, spell] of Object.entries(SPELLINGS)) {
      for (const place of places) cases.push({ key: spell(words), style, place, id: cases.length });
    }
  }
  return cases;
}

const caseLabel = ({ key, style, place }: ScrubCase): string =>
  `${key} (${style}) at depth ${place.depth}${place.inArrays ? ' in arrays' : ''}, value kind ${place.kind}`;

/**
 * One case against one scrub: the secret is gone, the same value under an innocent key survives (so the
 * case can fail), and the public sibling beside the secret survives (so the scrub did not drop the level).
 */
function checkScrubCase(
  scrubCase: ScrubCase,
  scrub: (value: Record<string, unknown>) => unknown,
  layer: string,
) {
  const secret = `SECRET${scrubCase.id}X`;
  const deepTag = `DEEP${scrubCase.id}X`;
  const outerTag = `OUTER${scrubCase.id}X`;
  const value = secretValue(secret, scrubCase.place.kind);
  const label = caseLabel(scrubCase);
  const control = JSON.stringify(scrub(nest('innocentField', value, scrubCase.place, deepTag, outerTag)));
  assert.ok(control.includes(secret), `${label}: under an innocent key the value is gone too: ${control}`);
  const out = JSON.stringify(scrub(nest(scrubCase.key, value, scrubCase.place, deepTag, outerTag)));
  assert.ok(!out.includes(secret), `${label}: survived into ${layer}: ${out}`);
  assert.ok(out.includes(deepTag), `${label}: the public sibling beside it is gone: ${out}`);
}

const AUDIT_PLACES = placesFrom([
  [1, false, 4],
  [2, false, 4],
  [3, false, 2],
  [4, false, 0],
  [2, true, 2],
]);
/** Names on no list, refused only by the substring families, so a scrub that matches exactly fails. */
const UNLISTED_NAMES: readonly (readonly string[])[] = [
  ['commitment', 'salt'],
  ['deck', 'seed'],
  ['hole', 'cards', 'shown'],
];
const SCRUB_NAMES = [...SECRET_NAMES, ...UNLISTED_NAMES];
const AUDIT_CASES = scrubCases(SCRUB_NAMES, AUDIT_PLACES);

test(`an audit detail keeps no card, board, reveal, deck or salt field under the seven listed spellings anywhere it keeps a value — proved (exhaustive over ${SECRET_NAMES.length} listed and ${UNLISTED_NAMES.length} unlisted names × ${Object.keys(SPELLINGS).length} spellings × the ${AUDIT_PLACES.length} (depth, container, value kind) places it keeps one: ${describePlaces(AUDIT_PLACES)})`, (t) => {
  for (const scrubCase of AUDIT_CASES)
    checkScrubCase(scrubCase, (value) => redactDetail(value), 'the audit detail');
  assert.equal(AUDIT_CASES.length, SCRUB_NAMES.length * Object.keys(SPELLINGS).length * AUDIT_PLACES.length);
  // Exhaustive means every place it keeps a value: a deeper or shallower cut must change this list.
  assert.deepEqual(
    keptPlaces((value) => redactDetail(value)),
    AUDIT_PLACES,
    'the audit redactor keeps values elsewhere now',
  );
  t.diagnostic(`cases ${AUDIT_CASES.length}, places ${JSON.stringify(AUDIT_PLACES)}`);
});

/** One key rule serves both layers, so a log line refuses every name an audit detail does. */
const LOG_NAMES = SCRUB_NAMES;
const LOG_PLACES = placesFrom([
  [1, false, 4],
  [2, false, 4],
  [3, false, 4],
  [4, false, 4],
  [5, false, 2],
  [6, false, 0],
  [2, true, 4],
  [3, true, 2],
]);

test(`a log line keeps no card, board, reveal, deck or salt field under the seven listed spellings anywhere it keeps a value — proved (exhaustive over ${SECRET_NAMES.length} listed and ${UNLISTED_NAMES.length} unlisted names × ${Object.keys(SPELLINGS).length} spellings × the ${LOG_PLACES.length} (depth, container, value kind) places it keeps one: ${describePlaces(LOG_PLACES)})`, (t) => {
  const cases = scrubCases(LOG_NAMES, LOG_PLACES);
  for (const scrubCase of cases) checkScrubCase(scrubCase, (value) => scrubLogObject(value), 'a log line');
  assert.equal(cases.length, LOG_NAMES.length * Object.keys(SPELLINGS).length * LOG_PLACES.length);
  assert.deepEqual(
    keptPlaces((value) => scrubLogObject(value)),
    LOG_PLACES,
    'the log scrub keeps values elsewhere now',
  );
  // A salt held as bytes is walked as an object by a recursive scrub, which would print it byte by byte.
  const bytes = scrubLogObject({ hand: { deckSalts: new Uint8Array([208, 81, 117]) } });
  assert.ok(!JSON.stringify(bytes).includes('208'), 'deckSalts as a Uint8Array reached a log line');
  t.diagnostic(`cases ${cases.length}, places ${JSON.stringify(LOG_PLACES)}`);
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

test(`an audit row written through record() holds no secret under the seven listed spellings anywhere it keeps a value — proved (exhaustive over the ${AUDIT_CASES.length} audit cases above)`, {
  skip: DATABASE_SKIP,
}, async (t) => {
  let stored = 0;
  await inRolledBackTransaction(async (tx) => {
    const readBack = async (event: string, detail: Record<string, unknown>) => {
      await record(tx, { event, detail });
      const [row] = await tx<{ detail: unknown }[]>`select detail from prl.audit_log where event = ${event}`;
      return JSON.stringify(row?.detail);
    };
    for (const scrubCase of AUDIT_CASES) {
      const secret = `SECRET${scrubCase.id}X`;
      const deepTag = `DEEP${scrubCase.id}X`;
      const outerTag = `OUTER${scrubCase.id}X`;
      const value = secretValue(secret, scrubCase.place.kind);
      const label = caseLabel(scrubCase);
      const control = await readBack(
        `property.audit_control_${scrubCase.id}`,
        nest('innocentField', value, scrubCase.place, deepTag, outerTag),
      );
      assert.ok(
        control.includes(secret),
        `${label}: the row drops it under an innocent key too, so nothing was read`,
      );
      const text = await readBack(
        `property.audit_case_${scrubCase.id}`,
        nest(scrubCase.key, value, scrubCase.place, deepTag, outerTag),
      );
      assert.ok(!text.includes(secret), `${label}: stored in prl.audit_log: ${text}`);
      assert.ok(text.includes(deepTag), `${label}: the row lost the public sibling beside it: ${text}`);
      stored += 1;
    }
  });
  assert.equal(stored, AUDIT_CASES.length, 'audit rows written and read back');
  t.diagnostic(`rows ${stored} and as many controls, all rolled back`);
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
      const named = /(?:prefers to|sampled action here was to) (fold|check|call|bet|raise)\b/u.exec(
        entry.reasoning.modelPreference,
      )?.[1];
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
