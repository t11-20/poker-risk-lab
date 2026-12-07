/**
 * A review admits an analysis only while its budget lasts, and the pool starts a task's timer at
 * submission. Unless the task is cut at the end of the budget, the last one admitted runs its whole
 * COACH_TIMEOUT_MS, which boot accepts up to 30 s, and the review answers after the web has given up.
 * No database: both builders run on a real calculator thread with the route's own analyser.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { CoachReport } from '@prl/contracts';
import type { SkippedAnalysis } from '../src/review/build-review.ts';
import {
  buildComparisonDecisions,
  buildHandReviewOn,
  DEFAULT_ANALYSIS_BUDGET_MS,
} from '../src/review/build-review.ts';
import { reviewAnalyser } from '../src/routes/hands.ts';
import type { CoachTask } from '../src/workers/equity-worker.ts';
import { type PoolWarning, WorkerPool } from '../src/workers/pool.ts';
import { type PersistedHand, persistHand } from './helpers/hand-rows.ts';

/** A deployment that raised COACH_TIMEOUT_MS, as the worker-saturation runbook suggests. */
const COACH_TIMEOUT_MS = 8_000;

/** How much budget is left when the first analysis is admitted. */
const LEFT_MS = 400;

/**
 * Thread start-up and termination under load. Far below the 8 s an uncut task runs for, so a slow
 * machine cannot turn the failure into a pass or the pass into a failure.
 */
const SLACK_MS = 2_500;

/**
 * `MAX_MONTE_CARLO_SAMPLES`. Hero's preflop call against five opponents took 8.5 s on a warm thread at
 * load 6, so it is still running when the budget ends.
 */
const LONG_SAMPLES = 5_000_000;

const HERO = 'usr_budgetcaphero00000000';
const HERO_SEAT = 3;

/** Six-handed and nobody folds, so every Hero decision is a Monte Carlo against five ranges. */
function reviewableHand(): PersistedHand {
  const call = { type: 'call' } as const;
  const check = { type: 'check' } as const;
  const postflop = [1, 2, 3, 4, 5, 0].map((seat) => ({ seat, action: check }));
  return persistHand({
    handId: 'hand_budgetcap00000000000a',
    roomId: 'room_budgetcap00000000000a',
    seats: [0, 1, 2, 3, 4, 5].map((seat) => ({
      seat,
      userId: seat === HERO_SEAT ? HERO : `usr_budgetcapseat${seat}0000000`,
      displayName: `Seat ${seat}`,
      stack: 200,
    })),
    holeCards: { 0: '7c2d', 1: '8c8d', 2: 'QdQc', 3: 'AhKs', 4: 'JcTc', 5: '5s5d' },
    board: 'Qh 7h 2c 4d 9s',
    steps: [
      ...[3, 4, 5, 0, 1].map((seat) => ({ seat, action: call })),
      { seat: 2, action: check },
      ...postflop,
      ...postflop,
      ...postflop,
    ],
  });
}

const HERO_DECISIONS = 4;

function input(fixture: PersistedHand) {
  return {
    hand: fixture.hand,
    seats: fixture.seats,
    actions: fixture.actions,
    viewerUserId: HERO,
    maxPotAfter: fixture.hand.max_pot_after,
  };
}

/** The budget's clock, started so that only `LEFT_MS` of it remains when the first task is admitted. */
function lateClock(): () => number {
  let first = true;
  return () => {
    if (!first) return performance.now();
    first = false;
    return performance.now() - (DEFAULT_ANALYSIS_BUDGET_MS - LEFT_MS);
  };
}

const warnings: PoolWarning[] = [];
const pool = new WorkerPool({
  size: 1,
  timeoutMs: COACH_TIMEOUT_MS,
  onWarn: (warning) => warnings.push(warning),
});
const analyse = reviewAnalyser((task, timeoutMs) => pool.runCoach(task, timeoutMs), COACH_TIMEOUT_MS);

before(async () => {
  // A cold thread could time out still queued, and then no running task would have been cut.
  await pool.warm();
});

after(async () => {
  await pool.close();
});

/** The cut task must have been running on a thread, or this proved nothing about a long task. */
function assertOneRunningTaskCut(seen: number): void {
  const cut = warnings
    .slice(seen)
    .filter(
      (warning) => warning.event === 'task-timeout' && warning.detail.includes('terminating its thread'),
    );
  assert.equal(cut.length, 1, `expected one running task cut at the budget: ${JSON.stringify(warnings)}`);
}

function assertSkipped(skipped: readonly SkippedAnalysis[]): void {
  assert.deepEqual(
    skipped.map((entry) => entry.reason),
    [
      'the analysis threw: AppError',
      ...Array.from({ length: HERO_DECISIONS - 1 }, () => 'the analysis budget was exhausted'),
    ],
  );
}

describe('a review task ends with the review budget, whatever COACH_TIMEOUT_MS is', () => {
  it('cuts the hand review’s last task at the end of the budget', async () => {
    const seen = warnings.length;
    const skipped: SkippedAnalysis[] = [];
    const started = performance.now();
    const review = await buildHandReviewOn(
      input(reviewableHand()),
      {
        budgetMs: DEFAULT_ANALYSIS_BUDGET_MS,
        equitySamples: LONG_SAMPLES,
        now: lateClock(),
        onAnalysisSkipped: (detail) => skipped.push(detail),
      },
      analyse,
    );
    const elapsedMs = performance.now() - started;

    assert.ok(
      elapsedMs < LEFT_MS + SLACK_MS,
      `the review returned ${Math.round(elapsedMs)} ms after starting with ${LEFT_MS} ms of budget left; ` +
        `its last task ran on toward COACH_TIMEOUT_MS=${COACH_TIMEOUT_MS} instead of ending with the budget`,
    );
    assert.equal(review.decisions.filter((decision) => decision.analysis !== null).length, 0);
    assertSkipped(skipped);
    assertOneRunningTaskCut(seen);
  });

  it('cuts the Legends comparison’s last task at the end of the budget', async () => {
    const seen = warnings.length;
    const skipped: SkippedAnalysis[] = [];
    const started = performance.now();
    const built = await buildComparisonDecisions({
      ...input(reviewableHand()),
      budgetMs: DEFAULT_ANALYSIS_BUDGET_MS,
      equitySamples: LONG_SAMPLES,
      now: lateClock(),
      analyse,
      onAnalysisSkipped: (detail) => skipped.push(detail),
    });
    const elapsedMs = performance.now() - started;

    assert.ok(built !== null, 'the fixture must replay into a comparison');
    assert.ok(
      elapsedMs < LEFT_MS + SLACK_MS,
      `the comparison returned ${Math.round(elapsedMs)} ms after starting with ${LEFT_MS} ms of budget ` +
        `left; its last task ran on toward COACH_TIMEOUT_MS=${COACH_TIMEOUT_MS}`,
    );
    assert.equal(built.analysisBySequence.size, 0);
    assertSkipped(skipped);
    assertOneRunningTaskCut(seen);
  });

  it('gives each task the Coach timeout or what the budget has left, whichever is less', async () => {
    // One reading for the deadline, then one per admitted task.
    const readings = [0, 1_000, 6_000, 7_500, 8_000];
    const now = (): number => {
      const reading = readings.shift();
      assert.ok(reading !== undefined, 'the review read the clock more often than this test expects');
      return reading;
    };
    const timeouts: number[] = [];
    const recording = reviewAnalyser((_task: CoachTask, timeoutMs: number): Promise<CoachReport> => {
      timeouts.push(timeoutMs);
      return Promise.reject(new Error('not computed here'));
    }, 3_000);

    await buildHandReviewOn(
      input(reviewableHand()),
      { budgetMs: DEFAULT_ANALYSIS_BUDGET_MS, equitySamples: 1, now },
      recording,
    );
    assert.deepEqual(timeouts, [3_000, 2_000, 500], 'the fourth task starts at the deadline and is refused');
    assert.equal(readings.length, 0);
  });

  it('refuses a task with under 2 ms left, which a timer fired just before the deadline leaves', async () => {
    const readings = [0, 7_998, 7_998.01, 7_999, 8_000];
    const now = (): number => {
      const reading = readings.shift();
      assert.ok(reading !== undefined, 'the review read the clock more often than this test expects');
      return reading;
    };
    const timeouts: number[] = [];
    const skipped: SkippedAnalysis[] = [];
    const recording = reviewAnalyser((_task: CoachTask, timeoutMs: number): Promise<CoachReport> => {
      timeouts.push(timeoutMs);
      return Promise.reject(new Error('not computed here'));
    }, 3_000);

    await buildHandReviewOn(
      input(reviewableHand()),
      {
        budgetMs: DEFAULT_ANALYSIS_BUDGET_MS,
        equitySamples: 1,
        now,
        onAnalysisSkipped: (detail) => skipped.push(detail),
      },
      recording,
    );
    assert.deepEqual(timeouts, [2]);
    assert.deepEqual(
      skipped.map((entry) => entry.reason),
      ['the analysis threw: Error', ...Array.from({ length: 3 }, () => 'the analysis budget was exhausted')],
    );
  });
});

describe('both review routes run their tasks through that analyser', () => {
  // The routes need a database to reach, so their wiring is read from the source.
  const source = readFileSync(new URL('../src/routes/hands.ts', import.meta.url), 'utf8');

  it('builds the routes’ analyser from the pool’s Coach runner and COACH_TIMEOUT_MS', () => {
    assert.match(
      source,
      /const analyseOnThread = reviewAnalyser\(\s*\(task, timeoutMs\) =>[^;]*\.runCoach\(task, timeoutMs\)[^;]*config\.coachTimeoutMs,\s*\);/u,
      'hands.ts must build analyseOnThread with reviewAnalyser, passing the timeout it is given to runCoach',
    );
    assert.equal(source.match(/\.runCoach\(/gu)?.length, 1, 'no review task may reach the pool another way');
  });

  it('hands that analyser to the hand review and the Legends comparison', () => {
    assert.match(source, /buildHandReviewOn\([\s\S]*?analyseOnThread,\s*\);/u);
    assert.match(source, /buildLegendComparison\(\{[\s\S]*?analyse: analyseOnThread,[\s\S]*?\}\);/u);
  });
});
