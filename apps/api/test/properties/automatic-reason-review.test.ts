/**
 * Invariant 22 end to end: the reason stored on `hand_actions` is the reason the hand review repeats.
 * Rows go through the production action writer, are read back by the real review route, and are turned
 * into the replay's sentence by the web module that prints it. The oracle reads the sentence for its
 * claim (which cause, whose seat, and that nothing is negated), never by comparing string literals.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { AUTOMATIC_REASONS, type AutomaticReason, type HandReviewResponse } from '@prl/contracts';
import type { ActionType, SeatIndex } from '@prl/poker-engine';
import type { SessionAccount } from '../../src/auth/session.ts';
import { closeDatabase, configureDatabase, getSql } from '../../src/db.ts';
import * as handsRepository from '../../src/repositories/hands.ts';
import { newHandId, newRoomId, newUserId } from '../../src/repositories/ids.ts';
import { type PersistedHand, persistHand } from '../helpers/hand-rows.ts';
import {
  accountFor,
  announceSkipUnlessDatabase,
  buildHandsApp,
  DB_SKIP_REASON,
  deleteFixtures,
  type HandsAppHarness,
  insertGuest,
  insertHand,
  insertRoom,
  TEST_DATABASE_URL,
  testConfig,
} from '../helpers/hands-app.ts';

/** The replay as the web app builds it. Loaded by URL, because `apps/web` is not a dependency here. */
interface ReplayStepLike {
  readonly isViewerDecision: boolean;
  readonly decision: {
    readonly sequence: number;
    readonly seat: number;
    readonly wasAutomatic: boolean;
    readonly automaticReason: AutomaticReason | null;
  } | null;
}
interface ReplayModule {
  readonly buildHandReplay: (review: HandReviewResponse) => { readonly steps: readonly ReplayStepLike[] };
}
interface SentenceModule {
  readonly automaticSentence: (step: ReplayStepLike) => string;
  readonly automaticAside: (step: ReplayStepLike) => string;
}
const WEB_LIB = new URL('../../../web/src/lib/', import.meta.url);
const { buildHandReplay } = (await import(new URL('hand-replay.ts', WEB_LIB).href)) as ReplayModule;
const { automaticSentence, automaticAside } = (await import(
  new URL('replay-steps.ts', WEB_LIB).href
)) as SentenceModule;

type Stored = readonly [wasAutomatic: boolean, reason: AutomaticReason | null];
type Cause = 'none' | 'clock' | 'departure' | 'unrecorded';
interface Claim {
  readonly cause: Cause;
  readonly who: 'you' | 'they' | null;
}

/** What a reader is owed for each code, stated as the rule: who acted and why, nothing guessed. */
const CAUSE_OF: Readonly<Record<AutomaticReason, Cause>> = { timeout: 'clock', departed: 'departure' };

function expectedClaim([wasAutomatic, reason]: Stored, viewer: boolean): Claim {
  if (!wasAutomatic) return { cause: 'none', who: null };
  if (reason === null) return { cause: 'unrecorded', who: null };
  const cause = CAUSE_OF[reason];
  return { cause, who: cause === 'departure' ? (viewer ? 'you' : 'they') : null };
}

/**
 * Reads what a sentence asserts. A negation, or a sentence naming both causes, is unreadable rather
 * than a match, so "the clock did not run out" can never pass for a timeout.
 */
function claimOf(text: string, kind: 'sentence' | 'aside'): Claim | string {
  if (text === '') return { cause: 'none', who: null };
  if (/\b(not|never|no)\b|n't/iu.test(text)) return `negated: ${JSON.stringify(text)}`;
  const clock = /\bclock\b/iu.test(text);
  const departure = /\b(stood up|left)\b/iu.test(text);
  if (clock && departure) return `names two causes: ${JSON.stringify(text)}`;
  if (clock) {
    return /\bran out\b/iu.test(text) ? { cause: 'clock', who: null } : `clock, unasserted: ${text}`;
  }
  if (departure) {
    const subject = /^\s*\(?\s*(\w+)/u.exec(text)?.[1]?.toLowerCase();
    if (subject !== 'you' && subject !== 'they') return `departure with no subject: ${JSON.stringify(text)}`;
    if (kind === 'sentence') {
      const folded = /\bserver folded for (you|them)\b/iu.exec(text)?.[1]?.toLowerCase();
      if (folded !== (subject === 'you' ? 'you' : 'them')) return `departure, fold unasserted: ${text}`;
    }
    return { cause: 'departure', who: subject };
  }
  if (/\bautomatically\b/iu.test(text)) return { cause: 'unrecorded', who: null };
  return `no claim: ${JSON.stringify(text)}`;
}

/** The migration's own list, so the domain below grows when a reason is added to either side. */
function reasonsTheColumnAllows(): string[] {
  const migrations = new URL('../../../../db/migrations/', import.meta.url);
  const name = readdirSync(migrations).find((file) => file.startsWith('0009_'));
  assert.ok(name !== undefined, 'migration 0009 is missing');
  const text = readFileSync(new URL(name, migrations), 'utf8');
  const list = /automatic_reason IN \(([^)]*)\)/u.exec(text)?.[1];
  assert.ok(list !== undefined, 'the reason CHECK was not found in migration 0009');
  return [...list.matchAll(/'([^']+)'/gu)].map((match) => match[1] ?? '');
}

/** Every pair the two CHECKs admit, derived from the contract's reasons rather than listed. */
function storedPairs(): Stored[] {
  return [[false, null], [true, null], ...AUTOMATIC_REASONS.map((reason): Stored => [true, reason])];
}

/** Heads-up, checked down: each seat decides once on every street, so every cell below is reachable. */
let handNumber = 0;

function checkedDown(handId: string, roomId: string, users: readonly [string, string]): PersistedHand {
  handNumber += 1;
  const steps: { seat: SeatIndex; action: { type: 'call' | 'check' } }[] = [
    { seat: 0, action: { type: 'call' } },
    { seat: 1, action: { type: 'check' } },
  ];
  for (let street = 0; street < 3; street += 1) {
    steps.push({ seat: 1, action: { type: 'check' } }, { seat: 0, action: { type: 'check' } });
  }
  return persistHand({
    handId,
    roomId,
    handNumber,
    seats: [
      { seat: 0, userId: users[0], displayName: 'Ada', stack: 200 },
      { seat: 1, userId: users[1], displayName: 'Bo', stack: 200 },
    ],
    holeCards: { 0: 'AhKs', 1: '7c2d' },
    board: '9c8d4hJs3c',
    steps,
  });
}

announceSkipUnlessDatabase('the stored automatic reason through the review route');

const created: { readonly roomIds: string[]; readonly userIds: string[] } = { roomIds: [], userIds: [] };
let context: { readonly app: HandsAppHarness; readonly tokens: readonly [string, string] } | null = null;
let users: readonly [string, string] = ['', ''];
let roomId = '';

before(async () => {
  if (TEST_DATABASE_URL === undefined) return;
  const config = testConfig();
  const sql = configureDatabase(config);
  users = [newUserId(), newUserId()];
  roomId = newRoomId();
  created.userIds.push(...users);
  created.roomIds.push(roomId);
  await insertGuest(sql, users[0], 'Ada');
  await insertGuest(sql, users[1], 'Bo');
  await insertRoom(sql, roomId, users[0]);
  const tokens = ['ada-token-for-the-reason-property', 'bo-token-for-the-reason-property'] as const;
  const accounts = new Map<string, SessionAccount>([
    [tokens[0], accountFor(users[0], 'Ada')],
    [tokens[1], accountFor(users[1], 'Bo')],
  ]);
  context = { app: await buildHandsApp({ config, accounts }), tokens };
});

after(async () => {
  if (TEST_DATABASE_URL === undefined) return;
  await deleteFixtures(getSql(), created.roomIds, created.userIds);
  await context?.app.app.close();
  await closeDatabase(1_000);
});

/** Writes the hand without its actions, then every action through the production writer, marked. */
async function storeMarked(handId: string, stored: Stored): Promise<PersistedHand> {
  const fixture = checkedDown(handId, roomId, users);
  const sql = getSql();
  await insertHand(sql, { ...fixture, actions: [] });
  for (const action of fixture.actions) {
    const applied = await handsRepository.appendAction(sql, {
      handId,
      sequence: action.sequence,
      street: action.street as 'preflop' | 'flop' | 'turn' | 'river',
      seat: action.seat,
      actionType: action.action_type as ActionType,
      actionTo: action.action_to,
      amountPaid: action.amount_paid,
      betLevelAfter: action.bet_level_after,
      potAfter: action.pot_after,
      wasAutomatic: stored[0],
      automaticReason: stored[1],
      actionId: stored[0] ? null : `reason-${handId.slice(-6)}-${action.sequence}`,
    });
    assert.ok(applied.applied, `action ${action.sequence} was not written`);
  }
  return fixture;
}

async function reviewAs(
  harness: HandsAppHarness,
  handId: string,
  token: string,
): Promise<HandReviewResponse> {
  const response = await harness.app.inject({
    method: 'GET',
    url: `/api/v1/hands/${handId}`,
    headers: { cookie: harness.cookieFor(token) },
  });
  assert.equal(response.statusCode, 200, response.payload);
  return response.json<HandReviewResponse>();
}

describe('P18 / invariant 22: the reason the column stores is the reason the review repeats', {
  skip: DB_SKIP_REASON,
}, () => {
  it('the CHECK and the contract name the same reasons, and the column refuses everything else (proved, exhaustive over was_automatic x (reasons + null + one foreign word))', async () => {
    assert.deepEqual(reasonsTheColumnAllows().sort(), [...AUTOMATIC_REASONS].sort());
    const handId = newHandId();
    await storeMarked(handId, [false, null]);
    const sql = getSql();
    let cases = 0;
    let refused = 0;
    for (const automatic of [false, true]) {
      for (const reason of [null, ...AUTOMATIC_REASONS, 'clock'] as const) {
        cases += 1;
        const allowed =
          reason === null || (automatic && (AUTOMATIC_REASONS as readonly string[]).includes(reason));
        let stored = true;
        try {
          await handsRepository.appendAction(sql, {
            handId,
            sequence: 100 + cases,
            street: 'river',
            seat: 0,
            actionType: 'check',
            actionTo: null,
            amountPaid: 0,
            betLevelAfter: 0,
            potAfter: 4,
            wasAutomatic: automatic,
            automaticReason: reason as AutomaticReason | null,
            actionId: null,
          });
        } catch (error) {
          const constraint = String(Reflect.get(error as object, 'constraint_name'));
          assert.equal(Reflect.get(error as object, 'code'), '23514', String(error));
          assert.ok(constraint.startsWith('hand_actions_automatic_reason_'), constraint);
          stored = false;
          refused += 1;
        }
        assert.equal(stored, allowed, `was_automatic ${automatic}, automatic_reason ${String(reason)}`);
      }
    }
    assert.equal(cases, 2 * (AUTOMATIC_REASONS.length + 2));
    assert.equal(refused, AUTOMATIC_REASONS.length + 2, 'every refusal the rule names was reached');
  });

  it('every stored pair reaches the replay sentence as the claim it records (proved, exhaustive over stored pairs x 4 streets x viewer or other seat)', async (t) => {
    // The oracle's own negative control: a negated or two-cause sentence is no claim at all.
    for (const wrong of [' The clock did not run out.', ' The clock ran out after they left the table.']) {
      assert.equal(typeof claimOf(wrong, 'sentence'), 'string', wrong);
    }
    const live = context;
    assert.ok(live !== null, 'the database fixtures were not created');
    const reached = new Set<string>();
    const sentences = new Map<string, string>();
    for (const stored of storedPairs()) {
      const handId = newHandId();
      const fixture = await storeMarked(handId, stored);
      for (const [index, token] of live.tokens.entries()) {
        const review = await reviewAs(live.app, handId, token);
        assert.deepEqual(
          review.decisions.map((decision) => [decision.wasAutomatic, decision.automaticReason]),
          fixture.actions.map(() => [...stored]),
          `${handId}: the route did not carry the stored pair`,
        );
        for (const step of buildHandReplay(review).steps) {
          const decision = step.decision;
          if (decision === null) continue;
          const row = fixture.actions.find((action) => action.sequence === decision.sequence);
          assert.ok(row !== undefined, `step ${decision.sequence} has no stored row`);
          const viewer: boolean = decision.seat === index;
          assert.equal(step.isViewerDecision, viewer, `step ${decision.sequence}: whose seat`);
          const label: string = `stored ${JSON.stringify(stored)} on the ${row.street}, ${viewer ? 'viewer' : 'other'}`;
          const expected = expectedClaim(stored, viewer);
          const sentence = automaticSentence(step);
          assert.deepEqual(claimOf(sentence, 'sentence'), expected, `${label}: ${JSON.stringify(sentence)}`);
          const aside = automaticAside(step);
          assert.deepEqual(claimOf(aside, 'aside'), expected, `${label}: ${JSON.stringify(aside)}`);
          reached.add(`${JSON.stringify(stored)} ${row.street} ${viewer}`);
          sentences.set(`${JSON.stringify(stored[1])} ${stored[0]} ${viewer}`, sentence);
        }
      }
    }
    t.diagnostic(`${reached.size} cells reached`);
    assert.equal(reached.size, storedPairs().length * 4 * 2, 'every cell was reached');
    // A new code falling through to the generic sentence would repeat another code's words.
    for (const viewer of [true, false]) {
      const automatic = [null, ...AUTOMATIC_REASONS].map((reason) =>
        sentences.get(`${JSON.stringify(reason)} true ${viewer}`),
      );
      assert.equal(new Set(automatic).size, automatic.length, `two codes share a sentence: ${automatic}`);
    }
  });
});
