/**
 * `POST /legends/compare` runs on a calculation thread. Inline, the page's request
 * held the event loop 0.27 to 1.38 s while this process also ran every live table. The thread must
 * answer the bytes the in-process comparison does, since the page and its fixtures were built on them.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { PROFILES } from '@prl/poker-ai';
import { createSecureRandom, parseCards } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { type CompareRequest, compareProfilesOnSpot } from '../src/rooms/bots.ts';
import { RoomRegistry } from '../src/rooms/registry.ts';
import { createManualClock } from '../src/rooms/timers.ts';
import { createRoomRoutes } from '../src/routes/rooms.ts';
import { closeSharedPool, peekSharedPool } from '../src/workers/pool.ts';
import { fixedSessionStore, seatingOnlyStore } from './helpers/live-room.ts';

const ORIGIN = 'http://localhost:3000';
const CSRF_ROUTE = '/api/v1/test-csrf-compare';

/** `scripts/load-test.mjs --event-loop-p99-ms` and `event-loop-budget.test.ts` use the same budget. */
const MAIN_THREAD_CPU_BUDGET_MS = 50;

/** `COMPARE_SITUATION_FIXTURE` in `apps/web`, with the page's trials and default profiles. */
const PAGE_DEFAULT = {
  situation: {
    heroCards: 'AhJh',
    board: 'Kd 7h 2h',
    pot: 210,
    toCall: 180,
    heroStack: 700,
    opponentStack: 700,
    bigBlind: 20,
    street: 'flop',
  },
  profileIds: ['reading-pressure-specialist', 'patient-technician', 'disciplined-specialist'],
  trials: 40,
} as const;

const PROFILE_IDS = (PROFILES as readonly { readonly naming: { readonly id: string } }[]).map(
  (profile) => profile.naming.id,
);

type Situation = (typeof PAGE_DEFAULT)['situation'];

interface Body {
  readonly situation: { readonly [Field in keyof Situation]: Situation[Field] | string | number };
  readonly profileIds: readonly string[];
  readonly difficulty: 'educational' | 'realistic' | 'expert';
  readonly trials: number;
}

/** What the route builds from a body, for the in-process reference. */
function requestFor(body: Body): CompareRequest {
  const situation = body.situation;
  return {
    spot: {
      heroCards: parseCards(String(situation.heroCards)),
      board: parseCards(String(situation.board)),
      street: situation.street as CompareRequest['spot']['street'],
      pot: Number(situation.pot),
      toCall: Number(situation.toCall),
      heroStack: Number(situation.heroStack),
      opponentStack: Number(situation.opponentStack),
      bigBlind: Number(situation.bigBlind),
    },
    profileIds: body.profileIds,
    difficulty: body.difficulty,
    trials: body.trials,
    namingMode: 'archetype',
  };
}

describe('POST /legends/compare off the request thread', () => {
  let app: FastifyInstance;
  let csrf: { readonly token: string; readonly cookie: string };

  before(async () => {
    app = await buildApp({
      config: loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://poker:poker@127.0.0.1:5432/poker_risk_lab',
        PUBLIC_WEB_ORIGIN: ORIGIN,
        SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
        RATE_LIMIT_MAX: '5000',
      }),
      database: { ping: () => Promise.resolve({ ok: true }), close: () => Promise.resolve() },
    });
    app.get(CSRF_ROUTE, async (_request, reply) => ({ token: reply.generateCsrf() }));
    const registry = new RoomRegistry({
      store: seatingOnlyStore(),
      clock: createManualClock(),
      random: createSecureRandom(),
      nextHandId: () => 'hand_compare',
      botThinkingDelayMs: 5,
    });
    await app.register(createRoomRoutes({ registry, sessionStore: fixedSessionStore(new Map()) }), {
      prefix: '/api/v1',
    });
    await app.ready();
    const minted = await app.inject({ method: 'GET', url: CSRF_ROUTE });
    const cookie = minted.cookies.find((entry) => entry.name === 'prl_csrf');
    assert.ok(cookie !== undefined);
    csrf = { token: String((minted.json() as { token: unknown }).token), cookie: cookie.value };
  });

  after(async () => {
    await app.close();
    await closeSharedPool();
  });

  const post = (body: Body) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/legends/compare',
      payload: body,
      cookies: { prl_csrf: csrf.cookie },
      headers: { 'x-csrf-token': csrf.token, origin: ORIGIN },
    });

  const submitted = (): number => peekSharedPool()?.stats().submitted ?? 0;

  it('answers the bytes the in-process comparison does, at every difficulty and off the page spot', async () => {
    const bodies: Body[] = [
      ...(['educational', 'realistic', 'expert'] as const).map((difficulty) => ({
        ...PAGE_DEFAULT,
        difficulty,
      })),
      {
        situation: { ...PAGE_DEFAULT.situation, heroCards: 'Th9h', board: 'Ah 7h 2c 4d', street: 'turn' },
        profileIds: [PROFILE_IDS[4] ?? '', 'calling-station'],
        difficulty: 'realistic',
        trials: 25,
      },
    ];
    for (const body of bodies) {
      const before = submitted();
      const response = await post(body);
      assert.equal(response.statusCode, 200, response.payload);
      assert.equal(submitted() - before, 1, `${body.difficulty}: the comparison was not sent to a thread`);
      assert.equal(
        response.payload,
        JSON.stringify(compareProfilesOnSpot(requestFor(body))),
        body.difficulty,
      );
    }
  });

  it('holds the request thread for less than the loop budget, however long the comparison runs', async () => {
    // Five profiles at forty expert trials: the slowest legal request, about a second of CPU inline.
    const body: Body = {
      situation: { ...PAGE_DEFAULT.situation, pot: 260 },
      profileIds: PROFILE_IDS.slice(0, 5),
      difficulty: 'expert',
      trials: 40,
    };
    const before = submitted();
    const cpuBefore = process.threadCpuUsage();
    const response = await post(body);
    const cpu = process.threadCpuUsage(cpuBefore);
    const cpuMs = (cpu.user + cpu.system) / 1_000;
    assert.equal(response.statusCode, 200, response.payload);
    assert.ok(
      cpuMs < MAIN_THREAD_CPU_BUDGET_MS,
      `the request thread spent ${cpuMs.toFixed(1)} ms of CPU on one comparison`,
    );
    assert.equal(submitted() - before, 1, 'the comparison was not sent to a thread');
  });

  it('still refuses a bad spot with its fields, before any thread is asked', async () => {
    const before = submitted();
    const response = await post({
      ...PAGE_DEFAULT,
      situation: { ...PAGE_DEFAULT.situation, heroStack: 0 },
      difficulty: 'educational',
    });
    assert.equal(response.statusCode, 400, response.payload);
    const fields = (response.json() as { error: { fields: Record<string, string> } }).error.fields;
    assert.match(fields['heroStack'] ?? '', /with 0 behind you are all in/);
    assert.equal(submitted() - before, 0);
  });
});
