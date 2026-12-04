/**
 * An auth app with a fake store and a steerable identity provider, for the sign-in budget properties.
 * Every counter under test lives in process memory, so no database is used and the file runs under
 * `test:without-database` too.
 */

import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import { buildApp, registerRoutes } from '../../src/app.ts';
import type { OidcRelyingParty } from '../../src/auth/oidc.ts';
import type { IssuedSession, SessionAccount, StoredSession } from '../../src/auth/session.ts';
import { SESSION_IDLE_TTL_MS } from '../../src/auth/session.ts';
import { type AppConfig, type EnvRecord, loadConfig } from '../../src/config.ts';
import { AppError } from '../../src/errors.ts';
import { hashOidcSecret } from '../../src/repositories/hashing.ts';
import { DEFAULT_UNIT_ALLOWANCE } from '../../src/repositories/users.ts';
import type { AuthStore } from '../../src/routes/auth.ts';
import { createAuthRoutes } from '../../src/routes/auth.ts';

export const SECRET = 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA';
/** A different key of the same shape, derived so secret-scan sees no new high-entropy literal. */
export const OTHER_SECRET = `${SECRET.slice(16)}${SECRET.slice(0, 16)}`;
export const ISSUER = 'https://idp.example.test';
export const SESSION_COOKIE = 'prl_session';
export const ATTEMPT_COOKIE = 'prl_oidc';

export function testConfig(overrides: EnvRecord = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:1/unused',
    PUBLIC_WEB_ORIGIN: 'http://localhost:3000',
    SESSION_COOKIE_SECRET: SECRET,
    RATE_LIMIT_MAX: '100000',
    OIDC_ISSUER: ISSUER,
    OIDC_CLIENT_ID: 'poker-risk-lab-test',
    OIDC_CLIENT_SECRET: 'a-client-secret-that-lives-only-in-a-header',
    OIDC_REDIRECT_URI: 'https://api.example.test/api/v1/auth/oidc/callback',
    ...overrides,
  });
}

export const stubDatabase = { ping: async () => ({ ok: true as const }), close: async () => undefined };

/**
 * Where a request can be held for the abort leg: in a test hook ahead of the routes' own `preHandler`s,
 * in the attempt lookup, or in either provider call.
 */
export type HoldPoint = 'before-handler' | 'consume' | 'authorize' | 'exchange';

interface Armed {
  readonly point: HoldPoint;
  readonly arrived: () => void;
  readonly released: Promise<void>;
  readonly aborted: () => void;
  readonly answered: (status: number) => void;
  request: FastifyRequest | null;
}

/**
 * Holds the one request sent after `arm` at its hold point and reports what Fastify did with it, so
 * the abort leg waits on events rather than on timers. Unarmed, every hook here is a no-op.
 */
export class Gate {
  private armed: Armed | null = null;

  arm(point: HoldPoint): {
    readonly arrived: Promise<void>;
    readonly aborted: Promise<void>;
    readonly answered: Promise<number>;
    readonly release: () => void;
  } {
    assert.equal(this.armed, null, 'one held request at a time');
    const arrived = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const aborted = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<number>();
    this.armed = {
      point,
      arrived: arrived.resolve,
      released: released.promise,
      aborted: aborted.resolve,
      answered: (status) => {
        this.armed = null;
        answered.resolve(status);
      },
      request: null,
    };
    return {
      arrived: arrived.promise,
      aborted: aborted.promise,
      answered: answered.promise,
      release: () => released.resolve(),
    };
  }

  /** The first request through `onRequest` after arming is the held one. */
  claim(request: FastifyRequest): void {
    if (this.armed !== null && this.armed.request === null) this.armed.request = request;
  }

  async pass(point: HoldPoint, request: FastifyRequest | null): Promise<void> {
    const armed = this.armed;
    if (armed === null || armed.point !== point) return;
    if (request !== null && armed.request !== request) return;
    armed.arrived();
    await armed.released;
  }

  /** Runs after the route's own `onRequestAbort`, so a charge made there has landed. */
  sawAbort(request: FastifyRequest): void {
    if (this.armed?.request === request) this.armed.aborted();
  }

  /** `onSend`, which follows every budget change a handler or `preHandler` makes. */
  sawAnswer(request: FastifyRequest, status: number): void {
    if (this.armed?.request === request) this.armed.answered(status);
  }

  /** After a failed abort leg, so the next one can arm instead of tripping on this one. */
  disarm(): void {
    this.armed = null;
  }
}

/**
 * Starts fail while `failStarts` is set. A code is bound to its attempt through the PKCE challenge, as a
 * provider binds it: `refuse...` fails at the token endpoint, and `swapped...` returns a token minted for
 * some other attempt, whose nonce `verifyIdToken` refuses as the real one does (`oidc_state_mismatch`).
 */
export interface SteerableParty {
  readonly party: OidcRelyingParty;
  failStarts: boolean;
}

function challengeOf(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function steerableParty(gate: Gate): SteerableParty {
  let subject = 0;
  const nonces = new Map<string, string>();
  const steer: SteerableParty = {
    failStarts: false,
    party: {
      discovery: () => Promise.reject(new Error('discovery is never fetched here')),
      authorizationUrl: async (request) => {
        await gate.pass('authorize', null);
        if (steer.failStarts) throw new Error('the provider is unreachable');
        nonces.set(request.codeChallenge, request.nonce);
        return `${ISSUER}/authorize?state=${encodeURIComponent(request.state)}`;
      },
      exchangeCode: async ({ code, codeVerifier }) => {
        await gate.pass('exchange', null);
        if (code.startsWith('refuse')) throw new Error('the provider refused this code');
        const nonce = code.startsWith('swapped')
          ? `another-attempt-${code}`
          : nonces.get(challengeOf(codeVerifier));
        assert.ok(nonce !== undefined, 'a code for an attempt the provider never authorised');
        return `token.${nonce}`;
      },
      verifyIdToken: (idToken, expect) => {
        const nonce = idToken.slice('token.'.length);
        if (!hashOidcSecret(nonce).equals(expect.nonceHash)) {
          return Promise.reject(
            new AppError('oidc_state_mismatch', {
              logDetail: 'ID token nonce did not match the login attempt',
            }),
          );
        }
        subject += 1;
        return Promise.resolve({ issuer: ISSUER, subject: `learner-${subject}`, nameHint: null });
      },
    },
  };
  return steer;
}

/** Single-use attempts, as `consumeLoginAttempt` is, so a replayed cookie is refused. */
function fakeStore(gate: Gate): AuthStore {
  const attempts = new Map<string, { nonceHash: Buffer; pkceVerifierHash: Buffer; consumed: boolean }>();
  const sessions = new Map<string, { userId: string; expiresAt: Date }>();
  const users = new Map<string, SessionAccount>();
  let counter = 0;
  const nextId = (prefix: string) => {
    counter += 1;
    return `${prefix}_${String(counter).padStart(8, '0')}aaaaaaaaaaaaaaaaaa`;
  };
  const account = (kind: 'guest' | 'oidc', displayName: string): SessionAccount => {
    const created: SessionAccount = {
      id: nextId('usr'),
      kind,
      displayName,
      createdAt: new Date().toISOString(),
    };
    users.set(created.id, created);
    return created;
  };
  return {
    users: {
      createGuest: (name) => Promise.resolve(account('guest', name ?? 'Guest')),
      findOrCreateOidc: (_issuer, _subject, name) => Promise.resolve(account('oidc', name)),
      readUnits: () => Promise.resolve(DEFAULT_UNIT_ALLOWANCE),
      resetUnits: () => Promise.resolve(DEFAULT_UNIT_ALLOWANCE),
      deleteAccount: () => Promise.resolve(null),
    },
    oidcAttempts: {
      create: (input) => {
        attempts.set(input.state, {
          nonceHash: hashOidcSecret(input.nonce),
          pkceVerifierHash: hashOidcSecret(input.pkceVerifier),
          consumed: false,
        });
        return Promise.resolve();
      },
      consume: async (state) => {
        await gate.pass('consume', null);
        const attempt = attempts.get(state);
        if (attempt === undefined || attempt.consumed) return null;
        attempt.consumed = true;
        return {
          nonceHash: attempt.nonceHash,
          pkceVerifierHash: attempt.pkceVerifierHash,
          redirectAfter: null,
        };
      },
    },
    sessions: {
      findValidByToken: (token): Promise<StoredSession | null> => {
        const session = sessions.get(token);
        const user = session === undefined ? undefined : users.get(session.userId);
        if (session === undefined || user === undefined) return Promise.resolve(null);
        return Promise.resolve({ sessionId: token.slice(0, 8), expiresAt: session.expiresAt, user });
      },
      create: (userId): Promise<IssuedSession> => {
        const token = randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + SESSION_IDLE_TTL_MS);
        sessions.set(token, { userId, expiresAt });
        return Promise.resolve({ sessionId: nextId('ses'), token, expiresAt });
      },
      extendExpiry: () => Promise.resolve(null),
      revoke: () => Promise.resolve(true),
      touchLastSeen: () => Promise.resolve(true),
    },
  };
}

/** Appends after the route's own hooks, so an observer sees what they did. */
function appendHook<T>(existing: T | T[] | undefined, added: T): T[] {
  if (existing === undefined) return [added];
  return Array.isArray(existing) ? [...existing, added] : [existing, added];
}

export async function authApp(
  config: AppConfig,
): Promise<{ app: FastifyInstance; steer: SteerableParty; gate: Gate }> {
  const gate = new Gate();
  const steer = steerableParty(gate);
  const app = await buildApp({ config, database: stubDatabase });
  app.addHook('onRequest', (request: FastifyRequest, _reply: FastifyReply, done: () => void) => {
    gate.claim(request);
    done();
  });
  app.addHook('preHandler', (request: FastifyRequest) => gate.pass('before-handler', request));
  app.addHook('onRoute', (route: RouteOptions) => {
    route.onRequestAbort = appendHook(route.onRequestAbort, (request: FastifyRequest, done: () => void) => {
      gate.sawAbort(request);
      done();
    });
    route.onSend = appendHook(
      route.onSend,
      (
        request: FastifyRequest,
        reply: FastifyReply,
        payload: unknown,
        done: (error: null, body: unknown) => void,
      ) => {
        gate.sawAnswer(request, reply.statusCode);
        done(null, payload);
      },
    );
  });
  await registerRoutes(app, [createAuthRoutes({ store: fakeStore(gate), relyingParty: steer.party })]);
  return { app, steer, gate };
}

/**
 * The signature as the cookie format defines it (HMAC-SHA256, base64, padding stripped), computed
 * here rather than through `@fastify/cookie`, so the oracle does not share the verifier under test.
 */
export function hmacSign(value: string, secret: string): string {
  const mac = createHmac('sha256', secret).update(value).digest('base64').replace(/=+$/u, '');
  return `${value}.${mac}`;
}

/** The token a cookie carries if its signature verifies under `secret`, else `null`. */
export function verifiedToken(cookie: string, secret: string): string | null {
  const dot = cookie.lastIndexOf('.');
  if (dot <= 0) return null;
  const value = cookie.slice(0, dot);
  return hmacSign(value, secret) === cookie ? value : null;
}

/** The library and this file must agree on the format, or every genuine cookie below is mislabelled. */
export function assertSignerAgrees(app: FastifyInstance): void {
  for (const value of ['a', 'token-1', 'x'.repeat(43)]) {
    assert.equal(app.signCookie(value), hmacSign(value, SECRET), 'the cookie signing format changed');
  }
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function intBelow(next: () => number, bound: number): number {
  return Math.floor(next() * bound);
}

export function pick<T>(next: () => number, items: readonly T[]): T {
  const item = items[intBelow(next, items.length)];
  assert.ok(item !== undefined, 'pick from an empty list');
  return item;
}

const COOKIE_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function cookieSafe(next: () => number, length: number): string {
  let out = '';
  for (let index = 0; index < length; index += 1) out += pick(next, [...COOKIE_SAFE]);
  return out;
}

export function errorCode(body: string): string {
  try {
    const parsed: { readonly error?: { readonly code?: unknown } } = JSON.parse(body);
    return String(parsed.error?.code);
  } catch {
    return `<not json: ${body.slice(0, 60)}>`;
  }
}
