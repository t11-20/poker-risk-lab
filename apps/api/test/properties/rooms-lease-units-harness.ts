/**
 * The database half of `rooms-lease-units.test.ts`: one rolled-back transaction per property, the
 * room and auth routes over the real stores, and gaps where a listed interleaving runs another
 * actor's operation to completion.
 */

import assert from 'node:assert/strict';
import { after } from 'node:test';
import { createSecureRandom, type RandomSource } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.ts';
import type { SessionAccount } from '../../src/auth/session.ts';
import { loadConfig } from '../../src/config.ts';
import { createDatabaseClient, type Sql, type TransactionSql } from '../../src/db.ts';
import { AppError } from '../../src/errors.ts';
import { AppMetrics } from '../../src/observability/metrics.ts';
import type { ProblemDetail } from '../../src/observability/telemetry.ts';
import * as usersRepository from '../../src/repositories/users.ts';
import {
  postgresArchive,
  postgresRoomStore,
  RoomRegistry,
  type RoomStore,
} from '../../src/rooms/registry.ts';
import { createManualClock, type ManualClock } from '../../src/rooms/timers.ts';
import { type AuthStore, createAuthRoutes } from '../../src/routes/auth.ts';
import { createRoomRoutes } from '../../src/routes/rooms.ts';
import { databaseSkip, TEST_DATABASE_URL } from '../helpers/database.ts';
import { stubDatabase, testConfig } from '../helpers/hands-app.ts';
import { fixedSessionStore } from '../helpers/live-room.ts';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const CSRF_ROUTE = '/api/v1/test-csrf-rooms-lease-units';

let client: Sql | null = null;
let reason: string | false = databaseSkip('rooms, leases and units');
if (TEST_DATABASE_URL !== undefined) {
  try {
    const probe = createDatabaseClient(
      loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: TEST_DATABASE_URL,
        PUBLIC_WEB_ORIGIN: ALLOWED_ORIGIN,
        SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
        DATABASE_POOL_MAX: '2',
      }),
    );
    // `prl.room_ownership` too: a database without migration 0005 is broken, not absent.
    await probe`select 1 from prl.rooms, prl.room_ownership limit 1`;
    client = probe;
  } catch (error) {
    reason = `the prl schema is not reachable (${error instanceof Error ? error.message : 'error'})`;
  }
}
if (reason !== false) console.info(`[rooms-lease-units] skipping the database half: ${reason}`);

export const databaseOptions = { skip: reason };

after(async () => {
  if (client !== null) await client.end({ timeout: 5 });
});

const ROLLBACK = new Error('rollback: this transaction was only ever a test');

/** Every row a property writes goes in one transaction that is always rolled back. */
export async function inRollback(fn: (tx: TransactionSql) => Promise<void>): Promise<void> {
  const handle = client;
  if (handle === null) throw new Error('inRollback called without a database');
  try {
    await handle.begin(async (tx) => {
      // Bots decide on this thread with the transaction open, and a stall past the 10 s
      // idle-in-transaction limit would close the connection mid-test.
      await tx`set local idle_in_transaction_session_timeout = 0`;
      await fn(tx);
      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }
}

/** Runs `fn` in a savepoint that is always rolled back, so one case cannot leak rows into the next. */
export async function inSavepoint(
  tx: TransactionSql,
  fn: (sp: TransactionSql) => Promise<void>,
): Promise<void> {
  try {
    await tx.savepoint(async (sp) => {
      await fn(sp);
      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }
}

/** Named points where another actor may run. Each is taken at most once per arming. */
export class Gaps {
  private readonly pending = new Map<string, () => Promise<void>>();
  readonly fired: string[] = [];

  arm(point: string, op: () => Promise<void>): void {
    this.pending.set(point, op);
  }

  async at(point: string): Promise<void> {
    const op = this.pending.get(point);
    if (op === undefined) return;
    this.pending.delete(point);
    this.fired.push(point);
    await op();
  }

  clear(): void {
    this.pending.clear();
    this.fired.length = 0;
  }
}

const GAPPED: readonly (keyof RoomStore)[] = [
  'memberOf',
  'seatMember',
  'recordFirstSit',
  'listForUser',
  'membersOfRooms',
  'closePracticeTable',
  'byId',
];

/** `before:<method>` and `after:<method>` around each store call a listed interleaving splits. */
export function gappedStore(store: RoomStore, gaps: Gaps): RoomStore {
  const wrapped: Record<string, unknown> = { ...store };
  for (const name of GAPPED) {
    const real = store[name] as (...args: unknown[]) => Promise<unknown>;
    wrapped[name] = async (...args: unknown[]) => {
      await gaps.at(`before:${name}`);
      const result = await real(...args);
      await gaps.at(`after:${name}`);
      return result;
    };
  }
  return wrapped as unknown as RoomStore;
}

/** `inside:seatMember`, between the seat UPDATE and its read back, which no store wrapper can reach. */
export function gappedSql(tx: TransactionSql, gaps: Gaps): TransactionSql {
  const isSeatUpdate = (first: unknown): boolean => {
    if (!Array.isArray(first) || !('raw' in first)) return false;
    const text = first.join('?');
    return text.includes('update prl.room_members m') && text.includes('set seat = ?');
  };
  return new Proxy(tx, {
    apply: (target, self, args: unknown[]) => {
      if (!isSeatUpdate(args[0])) return Reflect.apply(target, self, args);
      return (async () => {
        const rows: unknown = await Reflect.apply(target, self, args);
        await gaps.at('inside:seatMember');
        return rows;
      })();
    },
  });
}

export interface Harness {
  readonly app: FastifyInstance;
  readonly registry: RoomRegistry;
  readonly clock: ManualClock;
  readonly metrics: AppMetrics;
  readonly gaps: Gaps;
  readonly tx: TransactionSql;
  readonly problems: { message: string; detail: ProblemDetail }[];
  /** A new guest with a session token. */
  readonly learner: (displayName: string) => Promise<{ readonly userId: string; readonly token: string }>;
  readonly send: (
    token: string,
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    payload?: object,
  ) => Promise<{ status: number; body: unknown }>;
  readonly close: () => Promise<void>;
}

/**
 * Assembled as `routes/index.ts` does, with only the session lookup replaced. `random` deals every
 * table, so a seeded source replays a property's hands.
 */
export async function harness(
  rawTx: TransactionSql,
  options: { readonly random?: RandomSource } = {},
): Promise<Harness> {
  const gaps = new Gaps();
  const tx = gappedSql(rawTx, gaps);
  const problems: { message: string; detail: ProblemDetail }[] = [];
  const clock = createManualClock();
  const metrics = new AppMetrics();
  const registry = new RoomRegistry({
    clock,
    metrics,
    random: options.random ?? createSecureRandom(),
    store: gappedStore(
      postgresRoomStore(() => tx),
      gaps,
    ),
    archive: postgresArchive(() => tx),
    botThinkingDelayMs: 5,
    onProblem: (message, detail) => problems.push({ message, detail }),
  });
  const accounts = new Map<string, { readonly sessionId: string; readonly user: SessionAccount }>();
  const sessions = fixedSessionStore(accounts);
  const refuse = (name: string): never => {
    throw new AppError('internal_error', { logDetail: `this harness has no ${name}` });
  };
  const authStore: AuthStore = {
    sessions,
    users: {
      createGuest: () => refuse('createGuest'),
      findOrCreateOidc: () => refuse('findOrCreateOidc'),
      readUnits: async (userId) => (await usersRepository.readUnits(tx, userId)).units,
      resetUnits: async (userId) => (await usersRepository.resetUnits(tx, userId)).units,
      deleteAccount: () => refuse('deleteAccount'),
    },
    oidcAttempts: { create: () => refuse('oidc create'), consume: () => refuse('oidc consume') },
  };
  const app = await buildApp({ config: testConfig(), database: stubDatabase });
  app.get(CSRF_ROUTE, async (_request, reply) => ({ token: reply.generateCsrf() }));
  await app.register(createAuthRoutes({ store: authStore, tables: registry }), { prefix: '/api/v1' });
  await app.register(createRoomRoutes({ registry, sessionStore: sessions }), { prefix: '/api/v1' });
  await app.ready();
  const seed = await app.inject({ method: 'GET', url: CSRF_ROUTE });
  const csrfToken = String(Reflect.get(seed.json() as object, 'token'));
  const csrf = seed.cookies.find((entry) => entry.name === 'prl_csrf');
  assert.ok(csrf !== undefined, 'the security plugin issued no CSRF cookie');

  let tokens = 0;
  return {
    app,
    registry,
    clock,
    metrics,
    gaps,
    tx,
    problems,
    learner: async (displayName) => {
      const user = await usersRepository.createGuest(tx, { displayName });
      tokens += 1;
      const token = `tok_rooms_lease_units_${tokens}`;
      accounts.set(token, {
        sessionId: `ses_rlu${tokens}`,
        user: { id: user.id, kind: 'guest', displayName, createdAt: '2026-12-04T00:00:00.000Z' },
      });
      return { userId: user.id, token };
    },
    send: async (token, method, url, payload) => {
      const response = await app.inject({
        method,
        url,
        headers: { origin: ALLOWED_ORIGIN, 'x-csrf-token': csrfToken },
        cookies: { prl_session: app.signCookie(token), prl_csrf: csrf.value },
        ...(payload === undefined ? {} : { payload }),
      });
      return { status: response.statusCode, body: response.json() };
    },
    close: async () => {
      await registry.shutdown();
      await app.close();
    },
  };
}

/** Lets queued table work, bot decisions and archive writes run, with time moved by `ms`. */
export async function drain(test: Harness, ms = 60_000, rounds = 20): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    test.clock.advance(ms);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
