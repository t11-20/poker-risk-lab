import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { API_PATHS, type CoachReport } from '@prl/contracts';
import { createDeterministicRandomForTests } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { buildApp, registerRoutes } from '../../src/app.ts';
import type { SessionAccount, SessionStore, StoredSession } from '../../src/auth/session.ts';
import { type AppConfig, loadConfig } from '../../src/config.ts';
import type { DatabaseHandle } from '../../src/db.ts';
import { appMetrics } from '../../src/observability/metrics.ts';
import { sessionCookieName } from '../../src/plugins/security.ts';
import { RoomRegistry, type RoomStore } from '../../src/rooms/registry.ts';
import { createManualClock, type ManualClock } from '../../src/rooms/timers.ts';
import type { CoachTask } from '../../src/workers/equity-worker.ts';
import { compileFrameValidator, createWsHub } from '../../src/ws/hub.ts';
import { type CoachAnalyser, type WsConnection, WsRouter } from '../../src/ws/router.ts';
import { seatingOnlyStore } from '../helpers/live-room.ts';

export const ALLOWED_ORIGIN = 'http://localhost:3000';
export const TEST_SECRET = 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA';

export function testConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:5432/unused',
    PUBLIC_WEB_ORIGIN: ALLOWED_ORIGIN,
    SESSION_COOKIE_SECRET: TEST_SECRET,
    RATE_LIMIT_MAX: '5000',
  });
}

export const stubDatabase: DatabaseHandle = {
  ping: () => Promise.resolve({ ok: true }),
  close: () => Promise.resolve(),
};

/** Fastify's own Ajv exists only once a route carries a schema. */
export async function validatorApp(): Promise<FastifyInstance> {
  const app = await buildApp({ config: testConfig(), database: stubDatabase });
  app.get(
    '/api/v1/test-frame-schema',
    { schema: { querystring: { type: 'object', additionalProperties: false, properties: {} } } },
    async () => ({ ok: true }),
  );
  await app.ready();
  return app;
}

/** Card ids are rank-major: rank = id >> 2 over 2..A, suit = id & 3 over c, d, h, s. */
export function cardName(card: number): string {
  return `${'23456789TJQKA'[card >> 2]}${'cdhs'[card & 3]}`;
}

export const BOARD_COUNT: Readonly<Record<string, number>> = {
  preflop: 0,
  flop: 3,
  turn: 4,
  river: 5,
  showdown: 5,
  complete: 5,
};

/** Every frame any sink received, in one order shared by all sinks, so a script can say "after". */
export interface Received {
  readonly at: number;
  readonly text: string;
  readonly frame: Record<string, unknown>;
}

export class Clockwork {
  private tick = 0;
  next(): number {
    this.tick += 1;
    return this.tick;
  }
  now(): number {
    return this.tick;
  }
}

export interface Tab {
  readonly name: string;
  readonly userId: string;
  readonly connection: WsConnection;
  readonly received: Received[];
  readonly closes: { readonly at: number; readonly code: number; readonly reason: string }[];
  /** Request ids this tab itself sent; an ack or error for any other id is somebody else's reply. */
  readonly requests: Set<string>;
}

export interface CoachCall {
  readonly task: CoachTask;
  resolve(report: CoachReport): void;
}

/** A stand-in for the worker pool: records each task and resolves only when the script says so. */
export function scriptedCoach(): { readonly analyser: CoachAnalyser; readonly calls: CoachCall[] } {
  const calls: CoachCall[] = [];
  const analyser: CoachAnalyser = (task) =>
    new Promise<CoachReport>((resolve) => {
      calls.push({ task, resolve });
    });
  return { analyser, calls };
}

export interface TableHarness {
  readonly registry: RoomRegistry;
  readonly router: WsRouter;
  readonly clock: ManualClock;
  readonly order: Clockwork;
  readonly roomId: string;
  readonly tabs: Tab[];
  readonly coach: ReturnType<typeof scriptedCoach>;
  open(userId: string, name: string, sessionId?: string): Tab;
  send(tab: Tab, message: Record<string, unknown>): void;
}

export interface Member {
  readonly userId: string;
  readonly displayName: string;
}

let requestCounter = 0;
export function requestId(prefix: string): string {
  requestCounter += 1;
  return `${prefix}-${String(requestCounter).padStart(6, '0')}`;
}

export async function tableHarness(options: {
  readonly app: FastifyInstance;
  readonly seed: number;
  readonly roomId: string;
  readonly owner: string;
  readonly members: readonly Member[];
  readonly maxSeats: number;
  readonly startingStack: number;
  readonly store?: RoomStore;
  /** False leaves the room for `openForMember` to build from the store, as after a restart. */
  readonly live?: boolean;
}): Promise<TableHarness> {
  const clock = createManualClock();
  const order = new Clockwork();
  let hand = 0;
  const registry = new RoomRegistry({
    clock,
    random: createDeterministicRandomForTests(options.seed),
    store: options.store ?? seatingOnlyStore(),
    nextHandId: () => {
      hand += 1;
      return `hand_${options.roomId}_${hand}`;
    },
    botThinkingDelayMs: 0,
    metrics: appMetrics(),
  });
  if (options.live !== false)
    await registry.open({
      record: {
        id: options.roomId,
        name: 'Property table',
        ownerUserId: options.owner,
        config: {
          smallBlind: 5,
          bigBlind: 10,
          ante: 0,
          maxSeats: options.maxSeats,
          actionTimeoutSeconds: 30,
        },
        startingStack: options.startingStack,
        createdAt: '2026-08-17T12:00:00.000Z',
        closed: false,
      },
      members: options.members.map((member) => ({ ...member, isBot: false, botProfile: null })),
    });
  const coach = scriptedCoach();
  const router = new WsRouter({
    registry,
    clock,
    validate: compileFrameValidator(options.app),
    config: options.app.appConfig,
    nextRequestId: () => 'req-error',
    analyseCoach: coach.analyser,
    metrics: appMetrics(),
  });
  const tabs: Tab[] = [];
  const harness: TableHarness = {
    registry,
    router,
    clock,
    order,
    roomId: options.roomId,
    tabs,
    coach,
    open(userId, name, sessionId = `ses_${userId}`) {
      const received: Received[] = [];
      const closes: Tab['closes'][number][] = [];
      const connection = router.open(
        {
          send: (text) => {
            const frame: unknown = JSON.parse(text);
            assert.ok(typeof frame === 'object' && frame !== null && !Array.isArray(frame));
            received.push({ at: order.next(), text, frame: frame as Record<string, unknown> });
          },
          close: (code, reason) => closes.push({ at: order.next(), code, reason }),
        },
        { userId, displayName: name, sessionId },
      );
      const tab: Tab = { name, userId, connection, received, closes, requests: new Set() };
      tabs.push(tab);
      return tab;
    },
    send(tab, message) {
      const id = message['requestId'];
      if (typeof id === 'string') tab.requests.add(id);
      router.handleFrame(tab.connection, JSON.stringify(message));
    },
  };
  return harness;
}

/** Drains the table queue, the registry's awaits and the router's guards. */
export async function settle(turns = 8): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

export function hello(harness: TableHarness, tab: Tab): void {
  harness.send(tab, {
    type: 'hello',
    protocolVersion: 1,
    roomId: harness.roomId,
    clientNonce: requestId('nonce'),
  });
}

export function lastState(tab: Tab): Record<string, unknown> | null {
  for (let index = tab.received.length - 1; index >= 0; index -= 1) {
    const frame = tab.received[index]?.frame;
    if (frame?.['type'] === 'state') return frame;
  }
  return null;
}

/** A small xorshift, so the scripts are reproducible from the seed alone. */
export function stream(seed: number): () => number {
  let word = (seed * 2654435761) >>> 0 || 1;
  return () => {
    word ^= word << 13;
    word ^= word >>> 17;
    word ^= word << 5;
    return (word >>> 0) / 4294967296;
  };
}

type Leaf = 'int' | 'nonNegative' | 'string' | 'boolean' | 'digest' | 'salt' | 'card' | 'cardName' | 'seat';
export type Shape =
  | Leaf
  | { readonly oneOf: readonly (string | number | boolean | null)[] }
  | { readonly nullable: Shape }
  | { readonly array: Shape }
  | { readonly pattern: RegExp }
  | { readonly bySeat: Shape }
  | { readonly fields: Readonly<Record<string, Shape>>; readonly optional?: readonly string[] };

export const oneOf = (...values: readonly (string | number | boolean | null)[]): Shape => ({ oneOf: values });
export const nullable = (shape: Shape): Shape => ({ nullable: shape });
export const arrayOf = (shape: Shape): Shape => ({ array: shape });
export const matching = (pattern: RegExp): Shape => ({ pattern });

/** A card written as a token inside free text, where only a `cardName` leaf may carry one. */
const CARD_IN_TEXT = /(?<![A-Za-z0-9])[2-9TJQKA][cdhs](?![A-Za-z0-9])/;

/** What one recipient may be shown at one moment. */
export interface Entitlement {
  readonly cards: ReadonlySet<number>;
  readonly maxSeats: number;
}

export interface Walk {
  readonly cards: number;
  readonly cardNames: number;
  readonly salts: number;
}

/**
 * Fails on any key, type or value outside `shape`: nothing is allowed by default. A card, a card's
 * name or a salt is checked against `entitled`. A salt is only accepted beside a card the recipient
 * may see, which the caller enforces by giving `reveal` entries their own shape.
 */
export function conform(value: unknown, shape: Shape, label: string, entitled: Entitlement): Walk {
  const counted = { cards: 0, cardNames: 0, salts: 0 };
  const path: (string | number)[] = [];
  const fail = (why: string): never =>
    assert.fail(
      `${label}: ${path.map((step) => (typeof step === 'number' ? `[${step}]` : `.${step}`)).join('')} ${why}`,
    );
  const isInt = (node: unknown, low: number, high: number): boolean =>
    typeof node === 'number' && Number.isSafeInteger(node) && node >= low && node < high;
  const nameToCard = new Map(Array.from({ length: 52 }, (_, card) => [cardName(card), card]));
  const walk = (node: unknown, at: Shape): void => {
    if (typeof at === 'string') {
      switch (at) {
        case 'int':
          if (!isInt(node, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))
            fail(`is not an int: ${String(node)}`);
          return;
        case 'nonNegative':
          if (!isInt(node, 0, Number.MAX_SAFE_INTEGER)) fail(`is not a non-negative int: ${String(node)}`);
          return;
        case 'seat':
          if (!isInt(node, 0, entitled.maxSeats)) fail(`is not a seat: ${String(node)}`);
          return;
        case 'boolean':
          if (typeof node !== 'boolean') fail('is not a boolean');
          return;
        case 'string':
          if (typeof node !== 'string') fail('is not a string');
          if (/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i.test(node as string)) fail('carries 32 bytes of hex');
          if (CARD_IN_TEXT.test(node as string)) fail(`spells a card in text: ${JSON.stringify(node)}`);
          return;
        case 'digest':
          if (typeof node !== 'string' || !/^[0-9a-f]{64}$/.test(node)) fail('is not a digest');
          return;
        case 'salt':
          if (typeof node !== 'string' || !/^[0-9a-f]{64}$/.test(node)) fail('is not a salt');
          counted.salts += 1;
          return;
        case 'card':
          if (!isInt(node, 0, 52)) fail(`is not a card: ${String(node)}`);
          counted.cards += 1;
          if (!entitled.cards.has(node as number))
            fail(`shows ${cardName(node as number)}, not visible to this recipient`);
          return;
        case 'cardName': {
          const card = nameToCard.get(node as string);
          if (card === undefined) fail(`is not a card name: ${String(node)}`);
          counted.cardNames += 1;
          if (!entitled.cards.has(card as number))
            fail(`names ${String(node)}, not visible to this recipient`);
          return;
        }
      }
    }
    if ('oneOf' in at) {
      if (!at.oneOf.includes(node as string))
        fail(`is not one of ${at.oneOf.join('|')}: ${JSON.stringify(node)}`);
      return;
    }
    if ('pattern' in at) {
      if (typeof node !== 'string' || !at.pattern.test(node))
        fail(`does not match ${at.pattern}: ${JSON.stringify(node)}`);
      if (CARD_IN_TEXT.test(node as string)) fail(`spells a card in text: ${JSON.stringify(node)}`);
      return;
    }
    if ('nullable' in at) {
      if (node !== null) walk(node, at.nullable);
      return;
    }
    if ('array' in at) {
      if (!Array.isArray(node)) fail('is not an array');
      (node as unknown[]).forEach((entry, index) => {
        path.push(index);
        walk(entry, at.array);
        path.pop();
      });
      return;
    }
    if (node === null || typeof node !== 'object' || Array.isArray(node)) fail('is not an object');
    const record = node as Record<string, unknown>;
    if ('bySeat' in at) {
      for (const [key, entry] of Object.entries(record)) {
        if (!/^\d+$/.test(key) || Number(key) >= entitled.maxSeats) fail(`is keyed by ${key}, not a seat`);
        path.push(key);
        walk(entry, at.bySeat);
        path.pop();
      }
      return;
    }
    for (const key of Object.keys(at.fields)) {
      if (!(key in record) && !(at.optional ?? []).includes(key)) fail(`is missing ${key}`);
    }
    for (const [key, entry] of Object.entries(record)) {
      const field = at.fields[key];
      if (field === undefined) fail(`carries "${key}", which no rule allows`);
      path.push(key);
      walk(entry, field as Shape);
      path.pop();
    }
  };
  walk(value, shape);
  return counted;
}

/** A promise the script resolves, so an intent can be held mid-await while a socket closes. */
export interface Gate {
  armed: boolean;
  readonly waiting: (() => void)[];
  release(): void;
}

export function gate(): Gate {
  const waiting: (() => void)[] = [];
  return {
    armed: false,
    waiting,
    release() {
      this.armed = false;
      for (const go of waiting.splice(0)) go();
    },
  };
}

function through<T>(held: Gate, value: () => Promise<T>): Promise<T> {
  if (!held.armed) return value();
  return new Promise<T>((resolve, reject) => {
    held.waiting.push(() => {
      value().then(resolve, reject);
    });
  });
}

/** `seatingOnlyStore` with the room's rows readable, and every await behind one gate. */
export function gatedStore(options: {
  readonly roomId: string;
  readonly owner: string;
  readonly members: readonly Member[];
  readonly held: Gate;
}): RoomStore {
  const base = seatingOnlyStore();
  const row = {
    id: options.roomId,
    name: 'Property table',
    owner_user_id: options.owner,
    max_seats: 3,
    small_blind: 5,
    big_blind: 10,
    ante: 0,
    starting_stack: 1_000,
    action_timeout_seconds: 30,
    visibility: 'invite_only' as const,
    status: 'open' as const,
    closed_at: null,
    created_at: new Date('2026-08-17T12:00:00.000Z'),
  };
  const memberRow = (member: Member) => ({
    id: `mem_${member.userId}`,
    room_id: options.roomId,
    user_id: member.userId,
    display_name: member.displayName,
    seat: null,
    stack: 1_000,
    is_bot: false,
    bot_profile: null,
    bot_difficulty: null,
    bot_seed: null,
    joined_at: new Date('2026-08-17T12:00:00.000Z'),
    left_at: null,
  });
  return {
    ...base,
    byId: (roomId) => through(options.held, () => Promise.resolve(roomId === options.roomId ? row : null)),
    membersOfRooms: () => Promise.resolve(options.members.map(memberRow)),
    memberOf: (roomId, userId) => {
      const member = options.members.find((entry) => entry.userId === userId);
      return Promise.resolve(roomId === options.roomId && member !== undefined ? memberRow(member) : null);
    },
    seatMember: (roomId, userId, seat) => through(options.held, () => base.seatMember(roomId, userId, seat)),
    unseatMember: (roomId, userId) => through(options.held, () => base.unseatMember(roomId, userId)),
  };
}

export interface SessionRow {
  readonly sessionId: string;
  readonly user: SessionAccount;
  expiresAt: Date;
}

/** Refuses an expired row the way the SQL does; revocation reaches sockets only through the bus. */
export function mutableSessionStore(rows: ReadonlyMap<string, SessionRow>): SessionStore {
  return {
    findValidByToken: (token) => {
      const row = rows.get(token);
      if (row === undefined || row.expiresAt.getTime() <= Date.now()) return Promise.resolve(null);
      const stored: StoredSession = { sessionId: row.sessionId, expiresAt: row.expiresAt, user: row.user };
      return Promise.resolve(stored);
    },
    create: () => Promise.reject(new Error('not in this fake')),
    extendExpiry: () => Promise.resolve(null),
    revoke: () => Promise.resolve(false),
    touchLastSeen: () => Promise.resolve(true),
  };
}

export interface HubClient {
  readonly label: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly socket: WebSocket;
  readonly frames: { readonly at: number; readonly frame: Record<string, unknown> }[];
  readonly closes: { readonly at: number; readonly code: number; readonly reason: string }[];
}

export interface HubHarness {
  readonly app: FastifyInstance;
  readonly router: WsRouter;
  readonly roomId: string;
  readonly order: Clockwork;
  readonly rows: Map<string, SessionRow>;
  connect(label: string, token: string): Promise<HubClient>;
  close(): Promise<void>;
}

/** The real hub, cookies, upgrade and socket over loopback. Only the stores are fakes. */
export async function hubHarness(options: {
  readonly sessions: readonly {
    readonly token: string;
    readonly sessionId: string;
    readonly userId: string;
    readonly expiresAt: Date;
  }[];
  readonly members: readonly Member[];
  readonly heartbeatIntervalMs?: number;
}): Promise<HubHarness> {
  const config = testConfig();
  const app = await buildApp({ config, database: stubDatabase });
  const roomId = 'room_hub_prop';
  const registry = new RoomRegistry({
    clock: createManualClock(),
    random: createDeterministicRandomForTests(7),
    store: seatingOnlyStore(),
    nextHandId: () => 'hand_hub_prop',
    botThinkingDelayMs: 0,
  });
  const [owner] = options.members;
  assert.ok(owner);
  const room = await registry.open({
    record: {
      id: roomId,
      name: 'Hub table',
      ownerUserId: owner.userId,
      config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
      startingStack: 1_000,
      createdAt: '2026-08-17T12:00:00.000Z',
      closed: false,
    },
    members: options.members.map((member) => ({ ...member, isBot: false, botProfile: null })),
  });
  for (const [seat, member] of options.members.slice(0, 2).entries()) {
    await room.table.sit({ userId: member.userId, displayName: member.displayName, seat, stack: 1_000 });
  }
  const names = new Map(options.members.map((member) => [member.userId, member.displayName]));
  const rows = new Map<string, SessionRow>(
    options.sessions.map((session) => [
      session.token,
      {
        sessionId: session.sessionId,
        user: {
          id: session.userId,
          kind: 'guest',
          displayName: names.get(session.userId) ?? session.userId,
          createdAt: '2026-08-17T12:00:00.000Z',
        },
        expiresAt: session.expiresAt,
      },
    ]),
  );
  let router: WsRouter | null = null;
  await registerRoutes(app, [
    createWsHub({
      registry,
      sessionStore: mutableSessionStore(rows),
      onRouterReady: (ready) => {
        router = ready;
      },
      ...(options.heartbeatIntervalMs === undefined
        ? {}
        : { heartbeatIntervalMs: options.heartbeatIntervalMs }),
    }),
  ]);
  // Port 0: the kernel picks a free ephemeral port, so no fixed port is touched.
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}${API_PATHS.ws()}`;
  assert.ok(router !== null, 'the hub never built its router');
  const order = new Clockwork();
  const clients: HubClient[] = [];
  return {
    app,
    router,
    roomId,
    order,
    rows,
    async connect(label, token) {
      const row = rows.get(token);
      assert.ok(row);
      const frames: HubClient['frames'][number][] = [];
      const closes: HubClient['closes'][number][] = [];
      const socket = new WebSocket(url, {
        headers: { cookie: `${sessionCookieName(config)}=${app.signCookie(token)}`, origin: ALLOWED_ORIGIN },
      });
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
      });
      socket.on('message', (data: Buffer) => {
        frames.push({
          at: order.next(),
          frame: JSON.parse(data.toString('utf8')) as Record<string, unknown>,
        });
      });
      socket.on('close', (code: number, reason: Buffer) => {
        closes.push({ at: order.next(), code, reason: reason.toString('utf8') });
      });
      const client: HubClient = {
        label,
        userId: row.user.id,
        sessionId: row.sessionId,
        socket,
        frames,
        closes,
      };
      clients.push(client);
      socket.send(
        JSON.stringify({ type: 'hello', protocolVersion: 1, roomId, clientNonce: requestId('nonce') }),
      );
      await until(() => frames.some((entry) => entry.frame['type'] === 'welcome'), `${label} welcomed`);
      return client;
    },
    async close() {
      for (const client of clients) client.socket.terminate();
      await app.close();
    },
  };
}

/** Polls on real time; the frames cross a stream pair, so they arrive a few ticks after they are sent. */
export async function until(condition: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!condition()) {
    if (performance.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
