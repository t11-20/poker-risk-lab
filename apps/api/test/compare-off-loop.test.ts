/**
 * `POST /legends/compare` runs on a calculation thread and keeps its answers. Inline, the page's request
 * held the event loop 0.27 to 1.38 s while this process also ran every live table. The thread must
 * answer the bytes the in-process comparison does, since the page and its fixtures were built on them.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { CompareProfilesResponse } from '@prl/contracts';
import { PROFILES } from '@prl/poker-ai';
import { createSecureRandom, parseCards } from '@prl/poker-engine';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { AppError } from '../src/errors.ts';
import { type CompareRequest, compareProfilesOnSpot, compareRequestKey } from '../src/rooms/bots.ts';
import { RoomRegistry } from '../src/rooms/registry.ts';
import { createManualClock } from '../src/rooms/timers.ts';
import { createRoomRoutes } from '../src/routes/rooms.ts';
import { COMPARE_TIMEOUT_MS, createCompareMemo } from '../src/workers/compare.ts';
import type { CoachTask } from '../src/workers/equity-worker.ts';
import { closeSharedPool, peekSharedPool, WorkerPool } from '../src/workers/pool.ts';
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

  // The in-process reference names profiles by archetype; a developer's .env must not change the route's mode.
  const naming = process.env['PRL_LEGEND_NAMING'];

  before(async () => {
    delete process.env['PRL_LEGEND_NAMING'];
    app = await buildApp({
      config: loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://poker:poker@127.0.0.1:5432/poker_risk_lab',
        PUBLIC_WEB_ORIGIN: ORIGIN,
        SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
        RATE_LIMIT_MAX: '5000',
        // The config minimum, under every comparison here, so only `COMPARE_TIMEOUT_MS` lets one finish.
        COACH_TIMEOUT_MS: '100',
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
    if (naming !== undefined) process.env['PRL_LEGEND_NAMING'] = naming;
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

  /** The route adds the spot it priced; everything else must be the thread's answer, byte for byte. */
  const computed = (payload: string): string => {
    const { spot, ...rest } = JSON.parse(payload) as { spot?: unknown };
    assert.ok(spot !== undefined, 'the answer does not say which spot it priced');
    return JSON.stringify(rest);
  };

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
        computed(response.payload),
        JSON.stringify(compareProfilesOnSpot(requestFor(body))),
        body.difficulty,
      );
    }
  });

  it('answers the same bytes in the attributed naming mode, which the route reads from the environment', async () => {
    const body: Body = { ...PAGE_DEFAULT, difficulty: 'realistic' };
    const request: CompareRequest = { ...requestFor(body), namingMode: 'attributed' };
    const disclosures = (namingMode: CompareRequest['namingMode']) =>
      JSON.stringify(
        compareProfilesOnSpot({ ...request, trials: 1, namingMode }).entries.map((entry) => entry.disclosure),
      );
    assert.notEqual(
      disclosures('attributed'),
      disclosures('archetype'),
      'the two modes should disclose differently, or this case proves nothing about the mode',
    );
    const previous = process.env['PRL_LEGEND_NAMING'];
    process.env['PRL_LEGEND_NAMING'] = 'attributed';
    try {
      const response = await post(body);
      assert.equal(response.statusCode, 200, response.payload);
      assert.equal(computed(response.payload), JSON.stringify(compareProfilesOnSpot(request)));
    } finally {
      if (previous === undefined) delete process.env['PRL_LEGEND_NAMING'];
      else process.env['PRL_LEGEND_NAMING'] = previous;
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

  it('answers a repeated request without a thread, with the same bytes', async () => {
    const body: Body = {
      ...PAGE_DEFAULT,
      situation: { ...PAGE_DEFAULT.situation, pot: 230 },
      difficulty: 'educational',
    };
    const beforeFirst = submitted();
    const first = await post(body);
    assert.equal(submitted() - beforeFirst, 1, 'the first request did not take a thread');
    assert.equal(first.statusCode, 200, first.payload);
    const before = submitted();
    const again = await post(body);
    assert.equal(again.statusCode, 200, again.payload);
    assert.equal(submitted() - before, 0, 'a repeated request took a calculation thread');
    assert.equal(again.payload, first.payload);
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

const BASE: CompareRequest = {
  spot: {
    heroCards: parseCards('AhJh'),
    board: parseCards('Kd7h2h'),
    street: 'flop',
    pot: 210,
    toCall: 180,
    heroStack: 700,
    opponentStack: 700,
    bigBlind: 20,
  },
  profileIds: ['reading-pressure-specialist', 'patient-technician'],
  difficulty: 'educational',
  trials: 12,
  namingMode: 'archetype',
};

function counting(): {
  readonly calls: () => number;
  readonly compute: (request: CompareRequest) => Promise<CompareProfilesResponse>;
} {
  let calls = 0;
  return {
    calls: () => calls,
    compute: (request) => {
      calls += 1;
      return Promise.resolve({
        analysis: {} as CompareProfilesResponse['analysis'],
        entries: [],
        trials: request.trials,
        takeaway: compareRequestKey(request),
      });
    },
  };
}

describe('the comparison memo', () => {
  it('computes an identical request once and hands back the same answer', async () => {
    const memo = createCompareMemo(8);
    const counter = counting();
    const first = await memo.get(BASE, counter.compute);
    const second = await memo.get(
      { ...BASE, spot: { ...BASE.spot }, profileIds: [...BASE.profileIds] },
      counter.compute,
    );
    assert.equal(counter.calls(), 1);
    assert.equal(second, first);
  });

  it('keys a spot with nothing in yet the same whether it says 0 or nothing', () => {
    assert.equal(
      compareRequestKey({ ...BASE, spot: { ...BASE.spot, heroCommittedThisStreet: 0 } }),
      compareRequestKey(BASE),
    );
  });

  it('misses when any one keyed field changes alone, and keys every field', async () => {
    const spot = BASE.spot;
    const changed: readonly (readonly [string, CompareRequest])[] = [
      ['heroCards', { ...BASE, spot: { ...spot, heroCards: parseCards('AhQh') } }],
      ['board', { ...BASE, spot: { ...spot, board: parseCards('Kd7h3h') } }],
      ['street', { ...BASE, spot: { ...spot, street: 'turn' } }],
      ['pot', { ...BASE, spot: { ...spot, pot: 211 } }],
      ['toCall', { ...BASE, spot: { ...spot, toCall: 179 } }],
      ['heroCommittedThisStreet', { ...BASE, spot: { ...spot, heroCommittedThisStreet: 5 } }],
      ['heroStack', { ...BASE, spot: { ...spot, heroStack: 701 } }],
      ['opponentStack', { ...BASE, spot: { ...spot, opponentStack: 701 } }],
      ['bigBlind', { ...BASE, spot: { ...spot, bigBlind: 10 } }],
      ['profileIds', { ...BASE, profileIds: [...BASE.profileIds].reverse() }],
      ['difficulty', { ...BASE, difficulty: 'expert' }],
      ['trials', { ...BASE, trials: 13 }],
      ['namingMode', { ...BASE, namingMode: 'attributed' }],
      ['opponentRange', { ...BASE, opponentRange: 'top:30' }],
    ];
    const key = JSON.parse(compareRequestKey(BASE)) as Record<string, unknown> & {
      spot: Record<string, unknown>;
    };
    const keyed = [...Object.keys(key.spot), ...Object.keys(key).filter((field) => field !== 'spot')];
    assert.deepEqual(
      changed.map(([field]) => field).sort(),
      keyed.sort(),
      'every keyed field is varied once',
    );

    const memo = createCompareMemo(64);
    const counter = counting();
    await memo.get(BASE, counter.compute);
    const hits: string[] = [];
    for (const [field, request] of changed) {
      const before = counter.calls();
      await memo.get(request, counter.compute);
      if (counter.calls() === before) hits.push(field);
    }
    assert.deepEqual(hits, [], 'these fields changed and the memo answered from another request');
    assert.equal(counter.calls(), 1 + changed.length);
  });

  it('keys trials after the clamp, so 40 and 400 are one request', async () => {
    const memo = createCompareMemo(8);
    const counter = counting();
    await memo.get({ ...BASE, trials: 40 }, counter.compute);
    await memo.get({ ...BASE, trials: 400 }, counter.compute);
    assert.equal(counter.calls(), 1);
  });

  it('sends identical requests in flight to one computation', async () => {
    const memo = createCompareMemo(8);
    const counter = counting();
    const [first, second] = await Promise.all([
      memo.get(BASE, counter.compute),
      memo.get(BASE, counter.compute),
    ]);
    assert.equal(counter.calls(), 1);
    assert.equal(first, second);
  });

  it('does not keep a refusal, so the next identical request computes again', async () => {
    const memo = createCompareMemo(8);
    let calls = 0;
    const refuseOnce = (request: CompareRequest) => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error('queue full'));
      return counting().compute(request);
    };
    await assert.rejects(memo.get(BASE, refuseOnce), /queue full/);
    await memo.get(BASE, refuseOnce);
    assert.equal(calls, 2);
    assert.equal(memo.size(), 1);
  });

  it('keeps a newer request when an evicted one for the same key is refused later', async () => {
    const memo = createCompareMemo(1);
    const other: CompareRequest = { ...BASE, spot: { ...BASE.spot, pot: 999 } };
    const stalled = Promise.withResolvers<CompareProfilesResponse>();
    const counter = counting();
    const evicted = memo.get(BASE, () => stalled.promise);
    await memo.get(other, counter.compute);
    const newer = memo.get(BASE, counter.compute);
    stalled.reject(new Error('timed out'));
    await assert.rejects(evicted, /timed out/);
    const calls = counter.calls();
    assert.equal(await memo.get(BASE, counter.compute), await newer);
    assert.equal(counter.calls(), calls, 'the old refusal dropped the newer entry, so it computed again');
  });

  it('lets no refusal push a held answer out', async () => {
    const memo = createCompareMemo(2);
    const counter = counting();
    const at = (pot: number): CompareRequest => ({ ...BASE, spot: { ...BASE.spot, pot } });
    await memo.get(at(200), counter.compute);
    await memo.get(at(201), counter.compute);
    await assert.rejects(
      memo.get(at(202), () => Promise.reject(new Error('capped'))),
      /capped/,
    );
    await memo.get(at(200), counter.compute);
    await memo.get(at(201), counter.compute);
    assert.equal(counter.calls(), 2, 'a refused request evicted an answer the memo held');
  });

  it('evicts the least recently used answer past its bound', async () => {
    const memo = createCompareMemo(2);
    const counter = counting();
    const at = (pot: number): CompareRequest => ({ ...BASE, spot: { ...BASE.spot, pot } });
    await memo.get(at(200), counter.compute);
    await memo.get(at(201), counter.compute);
    await memo.get(at(200), counter.compute);
    await memo.get(at(202), counter.compute);
    assert.equal(memo.size(), 2);
    assert.equal(counter.calls(), 3);
    await memo.get(at(200), counter.compute);
    assert.equal(counter.calls(), 3, 'the answer used most recently was evicted');
    await memo.get(at(201), counter.compute);
    assert.equal(counter.calls(), 4, 'the answer used least recently was kept');
  });

  it('freezes a held answer all the way down, because every later caller shares it', async () => {
    const memo = createCompareMemo(8);
    const held = await memo.get(BASE, (request) => Promise.resolve(compareProfilesOnSpot(request)));
    const thawed: string[] = [];
    let objects = 0;
    const walk = (value: unknown, path: string): void => {
      if (typeof value !== 'object' || value === null) return;
      objects += 1;
      if (!Object.isFrozen(value)) thawed.push(path);
      for (const [field, child] of Object.entries(value)) walk(child, `${path}.${field}`);
    };
    walk(held, 'response');
    assert.ok(objects > 20, `walked only ${objects} objects, so the answer was not a real one`);
    assert.deepEqual(thawed, []);
    const distribution = held.entries[0]?.actionDistribution;
    assert.ok(distribution !== undefined && distribution.length > 0);
    assert.throws(() => {
      (distribution as unknown[]).push({});
    }, TypeError);
  });
});

/** The live table's socket Coach: a `top:NN` range, as `ws/router.ts` sends it. */
const LIVE_COACH: CoachTask = {
  kind: 'coach',
  spec: {
    heroLabel: 'you',
    heroCards: parseCards('AhJh'),
    board: parseCards('Kd7h2h'),
    opponents: [{ kind: 'topPercent', label: 'the table', percent: 40 }],
  },
  street: 'flop',
  pot: 210,
  contestablePot: 210,
  toCall: 180,
  heroCommittedThisStreet: 0,
  heroStack: 700,
  opponentStacks: [{ behind: 700, committedThisStreet: 0 }],
  bigBlind: 20,
  legalActions: ['fold', 'call', 'raise'],
  samples: 2_000,
  seed: 1,
};

describe('comparisons on the shared pool', () => {
  it('leave a thread and the queue for the live Coach, however many distinct ones arrive', async () => {
    // Two threads and six queue slots: uncapped, eight comparisons take every one of them.
    const pool = new WorkerPool({ size: 2, timeoutMs: 3_000 });
    try {
      await pool.warm();
      const order: string[] = [];
      const slowest = (pot: number): CompareRequest => ({
        ...BASE,
        spot: { ...BASE.spot, pot },
        profileIds: PROFILE_IDS.slice(0, 5),
        difficulty: 'expert',
        trials: 40,
      });
      const compares = Array.from({ length: 8 }, (_, index) =>
        pool.runCompare({ kind: 'compare', request: slowest(260 + index) }, COMPARE_TIMEOUT_MS).then(
          () => {
            order.push('compare');
            return 'answered';
          },
          (error: unknown) => (error instanceof AppError ? error.code : String(error)),
        ),
      );
      const report = await pool.runCoach(LIVE_COACH);
      order.push('coach');
      assert.equal(report.candidates.length > 0, true);
      assert.deepEqual(order, ['coach'], 'the Coach waited behind a comparison');
      assert.deepEqual((await Promise.all(compares)).sort(), [
        'answered',
        ...Array.from({ length: 7 }, () => 'service_unavailable'),
      ]);

      const after = await pool.runCompare({ kind: 'compare', request: { ...BASE, trials: 1 } });
      assert.equal(after.entries.length, BASE.profileIds.length, 'a finished comparison kept its slot');
    } finally {
      await pool.close();
    }
  });

  it('admit one fewer than the threads, at least one, and free a slot however one ends', async () => {
    const cheap = (pot: number): CompareRequest => ({ ...BASE, spot: { ...BASE.spot, pot }, trials: 1 });
    for (const [size, admitted] of [
      [1, 1],
      [2, 1],
      [4, 3],
    ] as const) {
      const pool = new WorkerPool({ size, timeoutMs: COMPARE_TIMEOUT_MS });
      try {
        // Admission is decided before the first await, so every call here is counted against the others.
        const outcomes = await Promise.all(
          Array.from({ length: size + 2 }, (_, index) =>
            pool.runCompare({ kind: 'compare', request: cheap(300 + index) }).then(
              () => 'answered',
              (error: unknown) => (error instanceof AppError ? error.code : String(error)),
            ),
          ),
        );
        assert.equal(outcomes.filter((outcome) => outcome === 'answered').length, admitted, `size ${size}`);
        assert.equal(
          pool.stats().rejected,
          size + 2 - admitted,
          `size ${size}: a cap refusal was not counted`,
        );
        await assert.rejects(
          pool.runCompare({ kind: 'compare', request: cheap(400) }, 1),
          (error: unknown) => {
            assert.ok(error instanceof AppError);
            assert.equal(error.code, 'computation_timeout');
            return true;
          },
        );
        await Promise.all(
          Array.from({ length: admitted }, (_, index) =>
            pool.runCompare({ kind: 'compare', request: cheap(500 + index) }),
          ),
        ).catch((error: unknown) =>
          assert.fail(`size ${size}: a timed-out comparison kept its slot (${error})`),
        );
      } finally {
        await pool.close();
      }
    }
  });
});
