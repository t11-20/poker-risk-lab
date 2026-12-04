/**
 * Hand Review and Coach-over-socket must keep returning to the event loop while they run. They may
 * be slow, but not uninterruptible. Inline they stalled the loop 156 ms per review and 3,034 ms for
 * a socket Coach that built the strength table. Each budget test has a negative control that runs the same work in process
 * and asserts the probe fires. The primary detector is a `setInterval` gap, because
 * `monitorEventLoopDelay` read 0.0 ms for a 180 ms stall. No database, and no throughput claims.
 */

import assert from 'node:assert/strict';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { after, describe, it } from 'node:test';
import { setImmediate as yieldToTheLoop } from 'node:timers/promises';
import type { CoachReport } from '@prl/contracts';
import { createSecureRandom, type PlayerView } from '@prl/poker-engine';
import { buildCoachReport, coachInputFor, coachSpotForView, LIVE_COACH_POLICY } from '@prl/poker-math';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { type AppConfig, type EnvRecord, loadConfig } from '../src/config.ts';
import type { DatabaseHandle } from '../src/db.ts';
import { buildHandReview, buildHandReviewOn } from '../src/review/build-review.ts';
import { RoomRegistry } from '../src/rooms/registry.ts';
import { createManualClock } from '../src/rooms/timers.ts';
import { WorkerPool } from '../src/workers/pool.ts';
import { compileFrameValidator } from '../src/ws/hub.ts';
import { type CoachAnalyser, type SocketSink, WsRouter } from '../src/ws/router.ts';
import { persistHand } from './helpers/hand-rows.ts';
import { seatingOnlyStore } from './helpers/live-room.ts';

/**
 * The pooled paths stall 1.2 ms (review) and 1.5 ms (socket Coach), and the smallest real violation
 * is 133 ms. It matches `scripts/load-test.mjs --event-loop-p99-ms`.
 */
const LOOP_BUDGET_MS = 50;

/**
 * The socket Coach's samples here. At the live policy's 2,000 an in-process preflop analysis costs about
 * 15 ms, under the budget, so the control would not fire; 200,000 cost about 130 ms on the same machine.
 */
const SOCKET_COACH_SAMPLES = 200_000;

/**
 * The review's samples here. At the default 10,000 an in-process review measured 48 ms inside the full
 * suite, under the budget, so the control could stop firing; four times that keeps it well over.
 */
const REVIEW_OPTIONS = { equitySamples: 40_000 } as const;

/** At 5 ms a 200 ms idle window gives 39 ticks and a worst gap of 0.3 ms. */
const TICK_MS = 5;

/**
 * A stall that burned no main-thread CPU is either a synchronous wait in the code or the OS not
 * running this process: under 24 busy loops on 10 CPUs the pooled Coach once stalled 54 ms holding
 * 2.6 ms of CPU. A wait on every call recurs on every attempt; a descheduling does not. Context-switch
 * counts cannot tell them apart: a descheduled loop sleeps in its poll, so its late wake-up counts as a wait.
 */
const ATTEMPTS = 3;

/**
 * A wait on first use only would pass a warm retry, so a stall without CPU this long fails at once.
 * Descheduling has reached 70 ms in `pnpm run verify` at load 13-26 and 55 ms under 24 busy loops.
 */
const OFF_CPU_CEILING_MS = 250;

interface LoopProbe {
  /** Worst gap between consecutive ticks, less the interval that was asked for. */
  readonly worstStallMs: number;
  /** Zero means it measured nothing. */
  readonly ticks: number;
  readonly histogramMaxMs: number;
  /** Main-thread CPU in the busiest gap, which need not be the longest one. */
  readonly worstGapCpuMs: number;
}

interface Watched<T> {
  readonly result: T;
  readonly probe: LoopProbe;
}

function threadCpuMs(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

/**
 * The window closes on the next tick, because a stall is only observable once the loop turns again.
 * Disabling the probe in the same tick reports `0.0 ms` for a 180 ms block, and closing on a
 * `setImmediate` missed a 90 ms block that ended in the timers phase.
 */
async function whileWatchingTheLoop<T>(work: () => Promise<T> | T): Promise<Watched<T>> {
  const gaps: number[] = [];
  let worstGapCpuMs = 0;
  const histogram = monitorEventLoopDelay({ resolution: 1 });
  histogram.enable();
  let previous = performance.now();
  let previousCpu = threadCpuMs();
  let onTick: (() => void) | undefined;
  const ticker = setInterval(() => {
    const now = performance.now();
    const cpu = threadCpuMs();
    gaps.push(now - previous);
    worstGapCpuMs = Math.max(worstGapCpuMs, cpu - previousCpu);
    previous = now;
    previousCpu = cpu;
    onTick?.();
  }, TICK_MS);
  try {
    await yieldToTheLoop();
    const result = await work();
    await new Promise<void>((resolve) => {
      onTick = resolve;
    });
    return {
      result,
      probe: {
        worstStallMs: gaps.length === 0 ? 0 : Math.max(...gaps) - TICK_MS,
        ticks: gaps.length,
        histogramMaxMs: histogram.max / 1e6,
        worstGapCpuMs,
      },
    };
  } finally {
    clearInterval(ticker);
    histogram.disable();
  }
}

function described(probe: LoopProbe): string {
  return (
    `stalled ${probe.worstStallMs.toFixed(1)}ms, histogram max ${probe.histogramMaxMs.toFixed(1)}ms, ` +
    `${probe.worstGapCpuMs.toFixed(1)}ms main-thread CPU in one gap, ${probe.ticks} ticks`
  );
}

/**
 * Main-thread computation over the budget fails at once, at any load. A stall without it fails only
 * when every attempt stalls. `attempt` sets up outside the watched window and watches only the work,
 * and each discarded attempt is reported through `note`, because a quiet retry is a quiet pass.
 */
async function assertLoopStaysFree<T>(
  what: string,
  note: (line: string) => void,
  attempt: () => Promise<Watched<T>>,
): Promise<T> {
  const stalls: string[] = [];
  for (let tried = 1; tried <= ATTEMPTS; tried += 1) {
    const { result, probe } = await attempt();
    // A window with no ticks measured nothing and must not pass.
    assert.ok(
      probe.ticks > 0,
      `${what}: the loop probe never ran, so this measured nothing (ticks=${probe.ticks})`,
    );
    assert.ok(
      probe.worstGapCpuMs <= LOOP_BUDGET_MS,
      `${what}: the main thread computed ${probe.worstGapCpuMs.toFixed(1)}ms without yielding, over the ` +
        `${LOOP_BUDGET_MS}ms budget (${described(probe)})`,
    );
    const stalledMs = Math.max(probe.worstStallMs, probe.histogramMaxMs);
    if (stalledMs <= LOOP_BUDGET_MS) return result;
    assert.ok(
      stalledMs <= OFF_CPU_CEILING_MS,
      `${what}: the event loop stalled ${stalledMs.toFixed(1)}ms within the CPU budget, longer than the ` +
        `${OFF_CPU_CEILING_MS}ms any descheduling has reached (${described(probe)})`,
    );
    stalls.push(described(probe));
    note(
      `${what}: attempt ${tried} of ${ATTEMPTS} stalled within the CPU budget, so it runs again: ` +
        described(probe),
    );
  }
  assert.fail(
    `${what}: the event loop stalled over the ${LOOP_BUDGET_MS}ms budget on all ${ATTEMPTS} attempts: ` +
      stalls.join('; '),
  );
}

async function assertProbeFires(what: string, attempt: () => Promise<Watched<unknown>>): Promise<void> {
  await assert.rejects(
    assertLoopStaysFree(what, () => undefined, attempt),
    /the main thread computed [\d.]+ms without yielding/u,
    `${what}: the in-process analysis did not burn ${LOOP_BUDGET_MS}ms of main-thread CPU in one gap — ` +
      'this control no longer feeds the detector a real violation, so the budget tests prove nothing',
  );
}

/**
 * A pool of this file's own because `getSharedPool` needs an `AppConfig`, which is absent in
 * `test:without-database`. 30 s because the first live Coach task builds the preflop strength
 * ordering in the thread, about three seconds.
 */
const pool = new WorkerPool({ size: 2, timeoutMs: 30_000 });

after(async () => {
  await pool.close();
});

const HERO = 'usr_hero00000000000000000';
const VILLAIN = 'usr_villain00000000000000';
const FOLDER = 'usr_folder0000000000000aa';

/** Hero acts on all four streets. The flop report is the expensive one (133 ms in process). */
function reviewableHand(): ReturnType<typeof persistHand> {
  return persistHand({
    handId: 'hand_loopbudget000000000a',
    roomId: 'room_loopbudget000000000a',
    seats: [
      { seat: 0, userId: FOLDER, displayName: 'Folder', stack: 200 },
      { seat: 1, userId: HERO, displayName: 'Hero', stack: 200 },
      { seat: 2, userId: VILLAIN, displayName: 'Villain', stack: 200, isBot: true },
    ],
    holeCards: { 0: '7c2d', 1: 'AhKs', 2: 'QdQc' },
    board: 'Qh 7h 2c 4d 9s',
    steps: [
      { seat: 0, action: { type: 'fold' } },
      { seat: 1, action: { type: 'call' } },
      { seat: 2, action: { type: 'check' } },
      { seat: 1, action: { type: 'check' } },
      { seat: 2, action: { type: 'check' } },
      { seat: 1, action: { type: 'check' } },
      { seat: 2, action: { type: 'check' } },
      { seat: 1, action: { type: 'check' } },
      { seat: 2, action: { type: 'check' } },
    ],
  });
}

function reviewInput(fixture: ReturnType<typeof persistHand>): Parameters<typeof buildHandReview>[0] {
  return {
    hand: fixture.hand,
    seats: fixture.seats,
    actions: fixture.actions,
    viewerUserId: HERO,
    maxPotAfter: fixture.hand.max_pot_after,
  };
}

/**
 * Computed on this thread as the in-process reference. Without `names` it labels opponents
 * `seat N` and differs from the socket's report.
 */
function coachHere(view: PlayerView, names?: ReadonlyMap<number, string>): CoachReport {
  const reading = coachSpotForView(
    view,
    { ...LIVE_COACH_POLICY, samples: SOCKET_COACH_SAMPLES },
    names === undefined ? undefined : (seat) => names.get(seat),
  );
  assert.ok(reading.kind === 'spot', `no decision in this view: ${JSON.stringify(reading)}`);
  return buildCoachReport(coachInputFor(reading.spot));
}

function analysedCount(review: { readonly decisions: readonly { readonly analysis: unknown }[] }): number {
  return review.decisions.filter((decision) => decision.analysis !== null).length;
}

describe('a hand review does not block the event loop', () => {
  it('builds every analysis on a calculator thread', async (t) => {
    const fixture = reviewableHand();
    const result = await assertLoopStaysFree(
      'a pooled hand review',
      (line) => t.diagnostic(line),
      () =>
        whileWatchingTheLoop(() =>
          buildHandReviewOn(reviewInput(fixture), REVIEW_OPTIONS, (task) => pool.runCoach(task, 30_000)),
        ),
    );

    // A review that analysed nothing would also stall nothing.
    assert.equal(analysedCount(result), 4, 'the viewer had four analysable decisions');
  });

  it('NEGATIVE CONTROL: the same review computed in this process blows the budget', async () => {
    const fixture = reviewableHand();
    await assertProbeFires('an in-process hand review', async () => {
      const watched = await whileWatchingTheLoop(() => buildHandReview(reviewInput(fixture), REVIEW_OPTIONS));
      assert.equal(analysedCount(watched.result), 4, 'the control has to do the same work to be a control');
      return watched;
    });
  });

  it('produces exactly the report the in-process reference produces', async () => {
    const fixture = reviewableHand();
    // `analyse` and `equity-worker.ts` expand the range separately, so any drift in a seed, sample
    // count, label or blockers changes a number a learner sees.
    const pooled = await buildHandReviewOn(reviewInput(fixture), REVIEW_OPTIONS, (task) =>
      pool.runCoach(task, 30_000),
    );
    const local = buildHandReview(reviewInput(fixture), REVIEW_OPTIONS);
    assert.deepEqual(pooled, local);
  });
});

const ALLOWED_ORIGIN = 'http://localhost:3000';

function testConfig(overrides: EnvRecord = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://poker:poker@127.0.0.1:5432/poker_risk_lab',
    PUBLIC_WEB_ORIGIN: ALLOWED_ORIGIN,
    SESSION_COOKIE_SECRET: 'Zk7pQ2vR9tX4bN6mL1sD8gH3jF5wC0yA',
    ...overrides,
  });
}

const stubDatabase: DatabaseHandle = {
  ping: () => Promise.resolve({ ok: true }),
  close: () => Promise.resolve(),
};

interface Recorder {
  readonly sink: SocketSink;
  readonly frames: string[];
}

function recorder(): Recorder {
  const frames: string[] = [];
  return {
    frames,
    sink: {
      send: (text) => frames.push(text),
      close: () => undefined,
    },
  };
}

function framesOf(recorded: Recorder, type: string): Record<string, unknown>[] {
  const matching: Record<string, unknown>[] = [];
  for (const text of recorded.frames) {
    const value: unknown = JSON.parse(text);
    if (typeof value === 'object' && value !== null && Reflect.get(value, 'type') === type) {
      matching.push(value as Record<string, unknown>);
    }
  }
  return matching;
}

/** Polls rather than sleeps, and names what did arrive on timeout. */
async function waitForFrame(
  recorded: Recorder,
  type: string,
  timeoutMs = 30_000,
): Promise<Record<string, unknown>> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const found = framesOf(recorded, type).at(-1);
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const seen = [...new Set(recorded.frames.map((text) => String(JSON.parse(text).type)))];
  throw new Error(`no "${type}" frame arrived within ${timeoutMs}ms; saw ${seen.join(', ')}`);
}

interface SocketHarness {
  readonly app: FastifyInstance;
  readonly router: WsRouter;
  readonly registry: RoomRegistry;
  readonly roomId: string;
}

async function socketHarness(options: { readonly analyseCoach?: CoachAnalyser }): Promise<SocketHarness> {
  const app = await buildApp({ config: testConfig(), database: stubDatabase });
  app.get(
    '/api/v1/test-frame-schema',
    { schema: { querystring: { type: 'object', additionalProperties: false, properties: {} } } },
    async () => ({ ok: true }),
  );
  await app.ready();

  const clock = createManualClock();
  const registry = new RoomRegistry({
    clock,
    random: createSecureRandom(),
    store: seatingOnlyStore(),
    nextHandId: () => 'hand_loopbudgetws0000000a',
  });
  const roomId = 'room_loopbudgetws000000aa';
  const room = await registry.open({
    record: {
      id: roomId,
      name: 'Budget table',
      ownerUserId: 'usr_a',
      config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 2, actionTimeoutSeconds: 30 },
      startingStack: 1_000,
      createdAt: '2026-08-17T12:00:00.000Z',
      closed: false,
    },
    members: [
      { userId: 'usr_a', displayName: 'Ada', isBot: false, botProfile: null },
      { userId: 'usr_b', displayName: 'Bo', isBot: false, botProfile: null },
    ],
  });
  await room.table.sit({ userId: 'usr_a', displayName: 'Ada', seat: 0, stack: 1_000 });
  await room.table.sit({ userId: 'usr_b', displayName: 'Bo', seat: 1, stack: 1_000 });

  const router = new WsRouter({
    registry,
    clock,
    validate: compileFrameValidator(app),
    config: app.appConfig,
    nextRequestId: () => 'req-fixed',
    coachSamples: SOCKET_COACH_SAMPLES,
    ...(options.analyseCoach === undefined ? {} : { analyseCoach: options.analyseCoach }),
  });
  return { app, router, registry, roomId };
}

function connect(
  harness: SocketHarness,
  userId: string,
): { readonly recorded: Recorder; readonly connection: ReturnType<WsRouter['open']> } {
  const recorded = recorder();
  const connection = harness.router.open(recorded.sink, {
    userId,
    displayName: userId,
    sessionId: `ses_${userId}`,
  });
  harness.router.handleFrame(
    connection,
    JSON.stringify({
      type: 'hello',
      protocolVersion: 1,
      roomId: harness.roomId,
      clientNonce: `nonce-${userId}`,
    }),
  );
  return { recorded, connection };
}

async function dealAndFindTheActor(harness: SocketHarness): Promise<{
  readonly actor: ReturnType<typeof connect>;
  readonly other: ReturnType<typeof connect>;
}> {
  const alpha = connect(harness, 'usr_a');
  const beta = connect(harness, 'usr_b');
  harness.router.handleFrame(alpha.connection, JSON.stringify({ type: 'startHand', requestId: 'req-deal' }));
  await waitForFrame(alpha.recorded, 'state');
  const state = framesOf(alpha.recorded, 'state').at(-1);
  assert.ok(state !== undefined, 'the table must have dealt a hand');
  const view = state['view'] as { toAct: number | null; viewerSeat: number | null };
  const alphaActs = view.toAct === view.viewerSeat;
  return alphaActs ? { actor: alpha, other: beta } : { actor: beta, other: alpha };
}

function requestCoach(
  harness: SocketHarness,
  who: ReturnType<typeof connect>,
  requestId: string,
  opponentRange?: string,
): void {
  harness.router.handleFrame(
    who.connection,
    JSON.stringify({
      type: 'requestCoach',
      requestId,
      ...(opponentRange === undefined ? {} : { opponentRange }),
    }),
  );
}

describe('the Coach over a socket does not block the event loop', () => {
  it('answers from a calculator thread, cold strength table and all', async (t) => {
    const result = await assertLoopStaysFree(
      'a pooled socket Coach',
      (line) => t.diagnostic(line),
      async () => {
        const harness = await socketHarness({ analyseCoach: (task) => pool.runCoach(task, 30_000) });
        try {
          const { actor } = await dealAndFindTheActor(harness);
          return await whileWatchingTheLoop(async () => {
            requestCoach(harness, actor, 'req-coach-pooled');
            return await waitForFrame(actor.recorded, 'coach');
          });
        } finally {
          await harness.app.close();
        }
      },
    );

    const report = result['report'] as CoachReport;
    assert.equal(result['requestId'], 'req-coach-pooled');
    assert.ok(report.assumptions.length > 0, 'a number without its assumptions is a guess');
    assert.ok(report.candidates.length > 0, 'the analysis has to have produced something');
  });

  it('NEGATIVE CONTROL: the same analysis computed in this process blows the budget', async () => {
    const harness = await socketHarness({});
    try {
      const { actor } = await dealAndFindTheActor(harness);
      const room = harness.registry.get(harness.roomId);
      assert.ok(room !== null);
      const view = room.table.viewFor(actor.connection.principal.userId);
      assert.ok(view !== null, 'the seat that is to act must have a view');

      await assertProbeFires('an in-process socket Coach', async () => {
        const watched = await whileWatchingTheLoop(() => coachHere(view));
        assert.ok(
          watched.result.candidates.length > 0,
          'the control has to do the same work to be a control',
        );
        return watched;
      });
    } finally {
      await harness.app.close();
    }
  });

  it('gives the same report the in-process reference gives', async () => {
    const harness = await socketHarness({ analyseCoach: (task) => pool.runCoach(task, 30_000) });
    try {
      const { actor } = await dealAndFindTheActor(harness);
      const room = harness.registry.get(harness.roomId);
      assert.ok(room !== null);
      const view = room.table.viewFor(actor.connection.principal.userId);
      assert.ok(view !== null);

      requestCoach(harness, actor, 'req-coach-parity');
      const frame = await waitForFrame(actor.recorded, 'coach');
      const fromThread = frame['report'] as CoachReport;
      const local = coachHere(view, room.table.dealtNames());
      assert.deepEqual(fromThread, local);
      // Equal to a named reference is not enough, because both could have dropped the names.
      const labels = fromThread.equity.perPlayer.map((player) => player.label);
      assert.ok(labels.length >= 2, `a sweep of nothing is not a pass: ${JSON.stringify(labels)}`);
      assert.equal(labels[0], 'you');
      for (const label of labels.slice(1)) assert.match(label, /^(Ada|Bo)$/u, 'an opponent is named');
    } finally {
      await harness.app.close();
    }
  });

  it('never publishes an action the seat could not take', async () => {
    const harness = await socketHarness({ analyseCoach: (task) => pool.runCoach(task, 30_000) });
    try {
      const { actor } = await dealAndFindTheActor(harness);
      const room = harness.registry.get(harness.roomId);
      assert.ok(room !== null);
      const view = room.table.viewFor(actor.connection.principal.userId);
      assert.ok(view !== null);
      const offered = new Set(view.legalActions.map((entry) => entry.type));
      assert.ok(offered.size > 0, 'the seat to act is offered something');

      requestCoach(harness, actor, 'req-coach-legal', '22+');
      const frame = await waitForFrame(actor.recorded, 'coach');
      const report = frame['report'] as CoachReport;
      // `WorkerPool.runCoach` applies `assertReportStaysInsideItsLegalSet` to every reply.
      for (const candidate of report.candidates) {
        assert.ok(offered.has(candidate.action), `the Coach published ${candidate.action}`);
      }
      assert.ok(offered.has(report.suggestion.action));
    } finally {
      await harness.app.close();
    }
  });
});

describe('a socket Coach request that cannot be served says so', () => {
  it('turns a full queue into a service_unavailable frame, not a dropped message', async () => {
    // One thread, one queue slot. A refusal must reach the socket, not be dropped.
    const tinyPool = new WorkerPool({ size: 1, timeoutMs: 30_000, queueLimit: 1 });
    const harness = await socketHarness({ analyseCoach: (task) => tinyPool.runCoach(task, 30_000) });
    try {
      const { actor } = await dealAndFindTheActor(harness);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        requestCoach(harness, actor, `req-coach-flood-${attempt}`, '22+');
      }
      const error = await waitForFrame(actor.recorded, 'error');
      const body = error['error'] as { code: string; message: string };
      assert.equal(body.code, 'service_unavailable');
      assert.ok(body.message.length > 0, 'the client is told the contract wording, never a detail');
    } finally {
      await harness.app.close();
      await tinyPool.close();
    }
  });

  it('turns a missed deadline into a computation_timeout frame', async () => {
    // The deadline is armed at submission, so it expires before any thread can answer.
    const impatientPool = new WorkerPool({ size: 1, timeoutMs: 1 });
    const harness = await socketHarness({ analyseCoach: (task) => impatientPool.runCoach(task) });
    try {
      const { actor } = await dealAndFindTheActor(harness);
      requestCoach(harness, actor, 'req-coach-slow', '22+');
      const error = await waitForFrame(actor.recorded, 'error');
      const body = error['error'] as { code: string };
      assert.equal(body.code, 'computation_timeout');
      assert.equal(framesOf(actor.recorded, 'coach').length, 0, 'no report may follow a timeout');
    } finally {
      await harness.app.close();
      await impatientPool.close();
    }
  });

  it('drops the report when the socket closed while the analysis was in flight', async () => {
    let release: (report: CoachReport) => void = () => undefined;
    const held = new Promise<CoachReport>((resolve) => {
      release = resolve;
    });
    const harness = await socketHarness({ analyseCoach: () => held });
    try {
      const { actor } = await dealAndFindTheActor(harness);
      requestCoach(harness, actor, 'req-coach-abandoned', '22+');
      // An answer for a closed socket must be discarded.
      harness.router.handleClose(actor.connection);
      const framesAtClose = actor.recorded.frames.length;
      release({
        street: 'preflop',
        assumptions: ['a stand-in report, never sent'],
      } as unknown as CoachReport);
      await yieldToTheLoop();
      await yieldToTheLoop();

      assert.equal(framesOf(actor.recorded, 'coach').length, 0, 'no report may reach a closed socket');
      assert.equal(actor.recorded.frames.length, framesAtClose, 'nothing at all is written after close');
    } finally {
      await harness.app.close();
    }
  });

  it('refuses an Expert table before it queues anything', async () => {
    // The refusal must happen before a task exists. `analyseCoach` throws if it is ever reached.
    const harness = await socketHarness({
      analyseCoach: () => {
        throw new Error('an Expert table must not reach the calculator at all');
      },
    });
    try {
      const room = harness.registry.get(harness.roomId);
      assert.ok(room !== null);
      await room.table.stand('usr_b');
      await harness.registry.seatBot(
        harness.roomId,
        {
          userId: 'usr_bot',
          displayName: 'Legend',
          seat: 1,
          profileId: 'adaptive-exploiter',
          difficulty: 'expert',
          seed: 1,
        },
        'mem_usr_bot',
      );
      assert.equal(room.bots.coachDuringHand(), false);

      const alpha = connect(harness, 'usr_a');
      harness.router.handleFrame(
        alpha.connection,
        JSON.stringify({ type: 'startHand', requestId: 'req-deal-expert' }),
      );
      await waitForFrame(alpha.recorded, 'state');
      requestCoach(harness, alpha, 'req-coach-expert');
      const error = await waitForFrame(alpha.recorded, 'error');
      const body = error['error'] as { code: string };
      assert.equal(body.code, 'coach_not_available');
      assert.equal(framesOf(alpha.recorded, 'coach').length, 0);
    } finally {
      await harness.app.close();
    }
  });
});

describe('the loop probe tells computation and waiting apart from descheduling', () => {
  const CONTROL_MS = 90;

  it('NEGATIVE CONTROL: 90 ms of main-thread computation fails on the first attempt', async () => {
    let attempts = 0;
    const cell = new Int32Array(new SharedArrayBuffer(4));
    await assert.rejects(
      assertLoopStaysFree(
        'a synchronous spin',
        () => undefined,
        () => {
          attempts += 1;
          return whileWatchingTheLoop(async () => {
            // A longer idle gap first, so the CPU has to be read from the busiest gap, not the longest.
            Atomics.wait(cell, 0, 0, 2 * CONTROL_MS);
            await new Promise((resolve) => setTimeout(resolve, 2 * TICK_MS));
            // Counted in CPU, so a loaded machine cannot shrink the work by descheduling it.
            const start = threadCpuMs();
            while (threadCpuMs() - start < CONTROL_MS);
          });
        },
      ),
      /the main thread computed [\d.]+ms without yielding/u,
    );
    assert.equal(attempts, 1, 'computation is never retried');
  });

  it('NEGATIVE CONTROL: a 90 ms synchronous wait fails on every attempt', async () => {
    let attempts = 0;
    const cell = new Int32Array(new SharedArrayBuffer(4));
    await assert.rejects(
      assertLoopStaysFree(
        'a synchronous wait',
        () => undefined,
        () => {
          attempts += 1;
          return whileWatchingTheLoop(() => {
            Atomics.wait(cell, 0, 0, CONTROL_MS);
          });
        },
      ),
      /the event loop stalled over the 50ms budget on all 3 attempts/u,
    );
    assert.equal(attempts, ATTEMPTS);
  });

  it('NEGATIVE CONTROL: a 300 ms synchronous wait fails on the first attempt', async () => {
    let attempts = 0;
    const cell = new Int32Array(new SharedArrayBuffer(4));
    await assert.rejects(
      assertLoopStaysFree(
        'a long synchronous wait',
        () => undefined,
        () => {
          attempts += 1;
          return whileWatchingTheLoop(() => {
            Atomics.wait(cell, 0, 0, 300);
          });
        },
      ),
      /stalled [\d.]+ms within the CPU budget, longer than the 250ms any descheduling has reached/u,
    );
    assert.equal(attempts, 1, 'a stall past the ceiling is never retried');
  });

  it('NEGATIVE CONTROL: a stall only the histogram saw still counts', async () => {
    // Built by hand: the interval gaps have caught every real stall the histogram saw.
    const histogramOnly: LoopProbe = {
      worstStallMs: 1,
      ticks: 40,
      histogramMaxMs: CONTROL_MS,
      worstGapCpuMs: 0,
    };
    await assert.rejects(
      assertLoopStaysFree(
        'a histogram-only stall',
        () => undefined,
        () => Promise.resolve({ result: undefined, probe: histogramOnly }),
      ),
      /the event loop stalled over the 50ms budget on all 3 attempts: stalled 1\.0ms, histogram max 90\.0ms/u,
    );
  });

  it('a stall without computation that does not recur passes on the next attempt, and says so', async () => {
    let attempts = 0;
    const notes: string[] = [];
    const cell = new Int32Array(new SharedArrayBuffer(4));
    const result = await assertLoopStaysFree(
      'a one-off wait',
      (line) => notes.push(line),
      () => {
        attempts += 1;
        return whileWatchingTheLoop(() => {
          if (attempts === 1) Atomics.wait(cell, 0, 0, CONTROL_MS);
          return attempts;
        });
      },
    );
    assert.equal(result, 2, 'the clean attempt supplies the result');
    assert.equal(notes.length, 1, 'the discarded attempt is reported');
    assert.match(notes[0] ?? '', /attempt 1 of 3 stalled within the CPU budget/u);
  });
});
