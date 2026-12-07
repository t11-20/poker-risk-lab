/**
 * A bounded, cancellable pool of calculator threads. Fixed thread count, bounded queue, a
 * wall-clock deadline per request, and `terminate()` for a thread that overruns it.
 * Production warms every thread at boot and `/ready` stays 503 until done.
 * The deadline starts at submission, so queue time counts against the caller.
 * One pool per process, so two pools never compete for the same cores. The first caller's sizing wins.
 */

import { Worker } from 'node:worker_threads';
import type { CoachReport, CompareProfilesResponse } from '@prl/contracts';
import { combineMonteCarlo, type EquityResult } from '@prl/poker-math';
import type { AppConfig } from '../config.ts';
import { AppError } from '../errors.ts';
import type {
  CoachTask,
  CompareTask,
  EquityTask,
  WarmupTask,
  WireSpec,
  WorkerFailure,
  WorkerRequest,
  WorkerResponse,
  WorkerTask,
} from './equity-worker.ts';

/**
 * One slot would refuse a caller whenever every thread is busy. Many would accept work that then
 * times out. With four threads and a half-second task, twelve is about the deepest queue that finishes.
 */
const QUEUE_SLOTS_PER_WORKER = 3;

/**
 * A comparison holds a thread for about a second, twice the task the queue is sized for, and the live
 * Coach waits behind it. Capped below the thread count, so one thread is always left for the Coach.
 */
function compareLimitFor(size: number): number {
  return Math.max(1, size - 1);
}

/** Every task's allocation is bounded, so a breach is a bug contained in a droppable thread. */
const WORKER_HEAP_MB = 256;

/**
 * Warmup is bounded by the CPU its thread burns, not by wall time, which stretches with load. A warmup
 * costs about 80 CPU-ms per thread, so 15 s only ever catches a thread that spins without finishing.
 */
const WARMUP_CPU_BUDGET_MS = 15_000;

/**
 * How often a warmup's thread is checked. A check also waits at most this long for the answer, which
 * comes from the thread itself, so a thread blocked in a native call never gives one.
 */
const WARMUP_CHECK_INTERVAL_MS = 5_000;

/**
 * A thread that gains less CPU than this between checks is blocked, not slow. 1% of a core; with 40
 * busy loops on ten cores each warming thread still got about 12%.
 */
const WARMUP_MIN_PROGRESS_MS = 50;

/**
 * So no warmup waits for ever: the CPU rules alone allow 25 minutes to a thread that gains just over
 * the minimum each check.
 */
const WARMUP_WALL_BACKSTOP_MS = 600_000;

export interface WarmupBudget {
  readonly cpuMs: number;
  readonly checkIntervalMs: number;
  readonly minProgressMs: number;
  readonly wallMs: number;
}

const DEFAULT_WARMUP_BUDGET: WarmupBudget = {
  cpuMs: WARMUP_CPU_BUDGET_MS,
  checkIntervalMs: WARMUP_CHECK_INTERVAL_MS,
  minProgressMs: WARMUP_MIN_PROGRESS_MS,
  wallMs: WARMUP_WALL_BACKSTOP_MS,
};

/** One thread's warmup at a check it passed, so a slow boot shows in the log while it is slow. */
export interface WarmupProgress {
  readonly jobId: number;
  readonly cpuMs: number;
  readonly elapsedMs: number;
}

export interface WarmupHooks {
  readonly onProgress?: (progress: WarmupProgress) => void;
}

type SuccessResponse = Extract<WorkerResponse, { ok: true }>;

interface Job {
  readonly id: number;
  readonly task: WorkerTask;
  readonly resolve: (response: SuccessResponse) => void;
  readonly reject: (error: unknown) => void;
  /** Null while queued. */
  worker: Worker | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** A warmup's wall-clock backstop, armed apart from its checks so a stuck check cannot disarm it. */
  backstop: ReturnType<typeof setTimeout> | null;
  settled: boolean;
  readonly submittedAt: number;
  /** Set for warmups, whose deadline is CPU spent rather than wall time. */
  readonly cpuBudget: WarmupBudget | null;
  readonly warmupHooks: WarmupHooks;
  /** The thread's CPU time when this job reached it; null until read, since a thread is reused. */
  cpuMsAtStart: number | null;
  /** The thread's CPU time at the last check. */
  cpuMsSeen: number;
}

export interface PoolStats {
  readonly size: number;
  readonly workers: number;
  /** Live threads that have answered a warmup. */
  readonly warmed: number;
  readonly busy: number;
  readonly queued: number;
  readonly submitted: number;
  readonly completed: number;
  readonly failed: number;
  readonly timedOut: number;
  readonly rejected: number;
  readonly closed: boolean;
}

/** The pool must not import the logger, so it reports through `onWarn`. */
export interface PoolWarning {
  readonly event: 'worker-error' | 'worker-exit' | 'task-timeout' | 'protocol-mismatch';
  readonly detail: string;
}

export interface PoolOptions {
  readonly size: number;
  readonly timeoutMs: number;
  /** Defaults to `size * QUEUE_SLOTS_PER_WORKER`. */
  readonly queueLimit?: number;
  /** Test seam. */
  readonly workerUrl?: URL;
  readonly onWarn?: (warning: PoolWarning) => void;
}

/**
 * `tsc` rewrites import specifiers but not a string in `new URL(...)`, so the extension is derived.
 * A wrong one throws `MODULE_NOT_FOUND`.
 */
function defaultWorkerUrl(): URL {
  const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
  return new URL(`./equity-worker${extension}`, import.meta.url);
}

/**
 * Refuses a report naming an action the task did not permit, so a Coach surface cannot publish an
 * illegal action silently. Checked at the thread boundary so both Coach routes share it.
 */
export function assertReportStaysInsideItsLegalSet(task: CoachTask, report: CoachReport): void {
  const permitted = new Set<string>(task.legalActions);
  const published = [...new Set(report.candidates.map((candidate) => candidate.action))];
  const outside = published.filter((action) => !permitted.has(action));
  if (outside.length > 0 || !permitted.has(report.suggestion.action)) {
    throw new AppError('internal_error', {
      logDetail:
        `a Coach report named ${[...new Set([...outside, report.suggestion.action])].join(', ')} for a ` +
        `spot whose legal actions are ${[...permitted].join(', ')}; refusing to serve it`,
    });
  }
}

/** Built by `calc/parse.ts`, which decides method, samples and shards. */
export interface ShardedEquityRequest {
  readonly spec: WireSpec;
  readonly method: 'exact' | 'monte-carlo';
  /** Total across shards. Ignored on the exact path. */
  readonly samples: number;
  readonly shards: number;
  /** Shard `i` uses `seed + i`. */
  readonly seed: number;
}

export class WorkerPool {
  private readonly size: number;
  private readonly timeoutMs: number;
  private readonly queueLimit: number;
  private readonly compareLimit: number;
  private readonly workerUrl: URL;
  private readonly onWarn: (warning: PoolWarning) => void;

  private readonly idle: Worker[] = [];
  private readonly busy = new Map<Worker, Job>();
  private readonly queue: Job[] = [];
  /** So `discard` cannot double-count a thread. */
  private readonly dead = new WeakSet<Worker>();
  private readonly warmed = new Set<Worker>();
  private workerCount = 0;
  private nextJobId = 1;
  private closed = false;
  /** Running or queued. */
  private comparesHeld = 0;

  private submittedCount = 0;
  private completedCount = 0;
  private failedCount = 0;
  private timedOutCount = 0;
  private rejectedCount = 0;

  constructor(options: PoolOptions) {
    this.size = Math.max(1, Math.floor(options.size));
    this.timeoutMs = Math.max(1, Math.floor(options.timeoutMs));
    this.queueLimit = Math.max(1, Math.floor(options.queueLimit ?? this.size * QUEUE_SLOTS_PER_WORKER));
    this.compareLimit = compareLimitFor(this.size);
    this.workerUrl = options.workerUrl ?? defaultWorkerUrl();
    this.onWarn = options.onWarn ?? ((): void => undefined);
  }

  stats(): PoolStats {
    return {
      size: this.size,
      workers: this.workerCount,
      warmed: this.warmed.size,
      busy: this.busy.size,
      queued: this.queue.length,
      submitted: this.submittedCount,
      completed: this.completedCount,
      failed: this.failedCount,
      timedOut: this.timedOutCount,
      rejected: this.rejectedCount,
      closed: this.closed,
    };
  }

  /**
   * One warmup per slot, submitted together, so every thread starts in parallel. A slow machine only
   * delays it; a thread that spins past its CPU budget, stops making progress, stops answering checks
   * or outlives the wall-clock backstop fails it.
   */
  async warm(budget: Partial<WarmupBudget> = {}, hooks: WarmupHooks = {}): Promise<void> {
    const tasks: WarmupTask[] = Array.from({ length: this.size }, () => ({ kind: 'warmup' }));
    const responses = await this.runBatch(tasks, undefined, { ...DEFAULT_WARMUP_BUDGET, ...budget }, hooks);
    for (const response of responses) {
      if (response.kind !== 'warmup' || !builtTheTable(response)) {
        throw new AppError('internal_error', {
          logDetail: 'calculation thread did not report building the strength table in its warmup',
        });
      }
    }
  }

  /** Never sharded. Two halves of a report cannot be combined. */
  async runCoach(task: CoachTask, timeoutMs?: number): Promise<CoachReport> {
    const [response] = await this.runBatch([task], timeoutMs);
    if (response === undefined || response.kind !== 'coach') {
      throw new AppError('internal_error', {
        logDetail: 'calculation thread returned a non-coach reply for a coach task',
      });
    }
    assertReportStaysInsideItsLegalSet(task, response.report);
    return response.report;
  }

  /** Never sharded, so the response is built by the same code, in the same order, as in process. */
  async runCompare(task: CompareTask, timeoutMs?: number): Promise<CompareProfilesResponse> {
    if (this.comparesHeld >= this.compareLimit) {
      this.rejectedCount += 1;
      throw new AppError('service_unavailable', {
        logDetail: `comparisons hold ${this.comparesHeld} of ${this.compareLimit} slots, refused one`,
      });
    }
    this.comparesHeld += 1;
    try {
      const [response] = await this.runBatch([task], timeoutMs);
      if (response === undefined || response.kind !== 'compare') {
        throw new AppError('internal_error', {
          logDetail: 'calculation thread returned a non-compare reply for a compare task',
        });
      }
      return response.response;
    } finally {
      this.comparesHeld -= 1;
    }
  }

  /**
   * `combineMonteCarlo` recomputes the interval from the pooled sample size. Error falls with the
   * square root of samples, so four shards give about half a shard's interval, not a quarter.
   */
  async runEquity(request: ShardedEquityRequest, timeoutMs?: number): Promise<EquityResult> {
    const responses = await this.runBatch(shardTasks(request), timeoutMs);
    const results: EquityResult[] = [];
    for (const response of responses) {
      if (response.kind !== 'equity') {
        throw new AppError('internal_error', {
          logDetail: 'calculation thread returned a non-equity reply for an equity task',
        });
      }
      results.push(response.result);
    }
    const first = results[0];
    if (first === undefined) {
      throw new AppError('internal_error', { logDetail: 'equity request produced no shards' });
    }
    // Submission order, so the figure does not depend on which thread finished first.
    return results.length === 1 ? first : combineMonteCarlo(results);
  }

  /**
   * All or nothing under one deadline. Capacity is checked for the whole set first, so no thread is
   * spent on shards that can never be combined.
   */
  private async runBatch(
    tasks: readonly WorkerTask[],
    timeoutMs?: number,
    cpuBudget: WarmupBudget | null = null,
    warmupHooks: WarmupHooks = {},
  ): Promise<SuccessResponse[]> {
    if (this.closed) {
      this.rejectedCount += 1;
      throw new AppError('service_unavailable', { logDetail: 'calculation pool is shutting down' });
    }
    if (this.queue.length + tasks.length > this.queueLimit) {
      this.rejectedCount += 1;
      throw new AppError('service_unavailable', {
        logDetail:
          `calculation queue is full (${this.queue.length} of ${this.queueLimit} slots), ` +
          `refused ${tasks.length} task(s)`,
      });
    }

    const budget = Math.max(1, Math.floor(timeoutMs ?? this.timeoutMs));
    const jobs = tasks.map((task) => this.submit(task, budget, cpuBudget, warmupHooks));
    try {
      return await Promise.all(jobs.map((entry) => entry.promise));
    } catch (error) {
      // One failed shard makes the siblings worthless, so stop them now.
      for (const entry of jobs) this.cancel(entry.job);
      throw error;
    }
  }

  private submit(
    task: WorkerTask,
    budget: number,
    cpuBudget: WarmupBudget | null,
    warmupHooks: WarmupHooks,
  ): { readonly job: Job; readonly promise: Promise<SuccessResponse> } {
    this.submittedCount += 1;
    const id = this.nextJobId;
    this.nextJobId += 1;

    const { promise, resolve, reject } = Promise.withResolvers<SuccessResponse>();
    const job: Job = {
      id,
      task,
      resolve,
      reject,
      worker: null,
      timer: null,
      backstop: null,
      settled: false,
      submittedAt: performance.now(),
      cpuBudget,
      warmupHooks,
      cpuMsAtStart: null,
      cpuMsSeen: 0,
    };
    if (cpuBudget === null) {
      job.timer = setTimeout(() => {
        this.expire(job);
      }, budget);
    } else {
      this.scheduleCpuCheck(job, cpuBudget);
      // Unref'd: the job's own thread keeps the process alive while it runs, so a backstop missed on settle
      // must not hold a finished process open for ten minutes.
      job.backstop = setTimeout(() => {
        this.expire(job, `was still running after ${cpuBudget.wallMs} ms of wall time`);
      }, cpuBudget.wallMs);
      job.backstop.unref();
    }
    this.queue.push(job);
    this.pump();
    return { job, promise };
  }

  private pump(): void {
    if (this.closed) return;
    while (this.queue.length > 0) {
      const worker = this.idle.pop() ?? this.spawnIfAllowed();
      if (worker === null) return;
      const job = this.queue.shift();
      if (job === undefined) {
        this.parkIdle(worker);
        return;
      }
      this.assign(worker, job);
    }
  }

  /**
   * A configuration that cannot start a thread throws here. Escaping `pump`, it would leave armed
   * timers rejecting unobserved promises, and `server.ts` exits on an unhandled rejection. So the
   * queue is failed instead.
   */
  private spawnIfAllowed(): Worker | null {
    if (this.workerCount >= this.size) return null;
    try {
      return this.spawn();
    } catch (error) {
      const failure = new AppError('service_unavailable', {
        logDetail: 'a calculation thread could not be started',
        cause: error,
      });
      this.onWarn({ event: 'worker-error', detail: 'a calculation thread could not be started' });
      while (this.queue.length > 0) {
        const job = this.queue.shift();
        if (job === undefined || job.settled) continue;
        this.finish(job);
        this.failedCount += 1;
        job.reject(failure);
      }
      return null;
    }
  }

  private assign(worker: Worker, job: Job): void {
    job.worker = worker;
    this.busy.set(worker, job);
    unsettled.add(worker);
    worker.ref();
    if (job.cpuBudget !== null) {
      // A thread that has not started yet rejects, and has used nothing.
      void worker.cpuUsage().then(
        (usage) => this.setCpuBaseline(job, worker, cpuMillis(usage)),
        () => this.setCpuBaseline(job, worker, 0),
      );
    }
    const request: WorkerRequest = { id: job.id, task: job.task };
    worker.postMessage(request);
  }

  private spawn(): Worker {
    const worker = new Worker(this.workerUrl, {
      name: 'prl-equity',
      // Empty so no dependency in the thread can read the database URL or cookie secret.
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
    });
    this.workerCount += 1;
    unsettled.add(worker);
    worker.once('exit', () => {
      unsettled.delete(worker);
    });

    worker.on('message', (response: WorkerResponse) => {
      this.onMessage(worker, response);
    });
    worker.on('error', (error: Error) => {
      this.onWarn({ event: 'worker-error', detail: `${error.name}: ${error.message}` });
      this.failWorker(
        worker,
        new AppError('internal_error', { logDetail: 'calculation thread errored', cause: error }),
      );
    });
    worker.on('exit', (code) => {
      // A thread terminated on purpose exits with its job already settled.
      const job = this.busy.get(worker);
      if (job !== undefined && !job.settled) {
        this.onWarn({ event: 'worker-exit', detail: `thread exited with code ${code} mid-task` });
        this.failWorker(
          worker,
          new AppError('internal_error', { logDetail: `calculation thread exited (${code})` }),
        );
        return;
      }
      this.discard(worker);
    });

    return worker;
  }

  private onMessage(worker: Worker, response: WorkerResponse): void {
    const job = this.busy.get(worker);
    if (job === undefined) {
      // A late reply from a thread terminated after a timeout.
      return;
    }
    if (response.id !== job.id) {
      // Protocol drift. Drop the thread rather than guess.
      this.onWarn({
        event: 'protocol-mismatch',
        detail: `thread replied to job ${response.id} while running job ${job.id}`,
      });
      this.failWorker(
        worker,
        new AppError('internal_error', { logDetail: 'calculation thread replied out of turn' }),
      );
      return;
    }

    this.finish(job);
    this.busy.delete(worker);
    this.parkIdle(worker);

    if (response.ok) {
      this.completedCount += 1;
      if (response.kind === 'warmup' && builtTheTable(response)) this.warmed.add(worker);
      job.resolve(response);
      return;
    }
    this.failedCount += 1;
    job.reject(failureToAppError(response.failure));
  }

  private failWorker(worker: Worker, error: AppError): void {
    const job = this.busy.get(worker);
    this.discard(worker);
    if (job === undefined || job.settled) return;
    this.finish(job);
    this.failedCount += 1;
    job.reject(error);
  }

  private setCpuBaseline(job: Job, worker: Worker, cpuMs: number): void {
    if (job.worker !== worker || job.cpuMsAtStart !== null) return;
    job.cpuMsAtStart = cpuMs;
    job.cpuMsSeen = cpuMs;
  }

  private scheduleCpuCheck(job: Job, budget: WarmupBudget): void {
    job.timer = setTimeout(() => {
      job.timer = null;
      void this.checkCpu(job, budget);
    }, budget.checkIntervalMs);
  }

  /**
   * A queued warmup is not judged, since the job ahead of it has its own deadline. `cpuUsage()`
   * rejects for a thread that is not running, which counts as no progress.
   */
  private async checkCpu(job: Job, budget: WarmupBudget): Promise<void> {
    const worker = job.worker;
    if (worker === null) {
      if (!job.settled) this.scheduleCpuCheck(job, budget);
      return;
    }
    const reading = await readCpuMs(worker, budget.checkIntervalMs);
    if (job.settled || job.worker !== worker) return;
    if (reading === 'no-answer') {
      // Judged before the baseline, or a thread blocked from the start would be rescheduled for ever.
      this.expire(job, `did not report its CPU time within ${budget.checkIntervalMs} ms, so it is blocked`);
      return;
    }
    const cpuMs = reading === 'not-running' ? job.cpuMsSeen : reading;
    if (job.cpuMsAtStart === null) {
      // Assigned too recently to have a baseline, so this reading becomes it.
      this.setCpuBaseline(job, worker, cpuMs);
      this.scheduleCpuCheck(job, budget);
      return;
    }
    const used = cpuMs - job.cpuMsAtStart;
    const gained = cpuMs - job.cpuMsSeen;
    job.cpuMsSeen = cpuMs;
    if (used > budget.cpuMs) {
      this.expire(job, `used ${Math.round(used)} ms of CPU, over its ${budget.cpuMs} ms budget`);
    } else if (gained < budget.minProgressMs) {
      this.expire(
        job,
        `gained ${Math.round(gained)} ms of CPU in ${budget.checkIntervalMs} ms, so it is blocked`,
      );
    } else {
      try {
        job.warmupHooks.onProgress?.({
          jobId: job.id,
          cpuMs: Math.round(used),
          elapsedMs: Math.round(performance.now() - job.submittedAt),
        });
      } catch {
        // A logging hook that throws must not end the checks: the warmup would then fall to the backstop.
      }
      this.scheduleCpuCheck(job, budget);
    }
  }

  private expire(job: Job, reason?: string): void {
    if (job.settled) return;
    this.timedOutCount += 1;
    const detail =
      job.worker === null
        ? `job ${job.id} (${job.task.kind}) timed out while still queued`
        : `job ${job.id} (${job.task.kind}) ${reason ?? 'timed out'}; terminating its thread`;
    this.onWarn({ event: 'task-timeout', detail });
    this.cancel(job);
    job.reject(new AppError('computation_timeout', { logDetail: detail }));
  }

  /**
   * Stops a job without settling it. Terminating is the only way to interrupt a synchronous loop,
   * and is safe because the worker holds nothing that needs unwinding.
   */
  private cancel(job: Job): void {
    if (job.settled) return;
    this.finish(job);
    const worker = job.worker;
    if (worker !== null) {
      this.discard(worker);
      return;
    }
    const index = this.queue.indexOf(job);
    if (index >= 0) this.queue.splice(index, 1);
  }

  private finish(job: Job): void {
    job.settled = true;
    if (job.timer !== null) {
      clearTimeout(job.timer);
      job.timer = null;
    }
    if (job.backstop !== null) {
      clearTimeout(job.backstop);
      job.backstop = null;
    }
  }

  private parkIdle(worker: Worker): void {
    if (this.closed || this.dead.has(worker)) {
      this.discard(worker);
      return;
    }
    // An idle thread must not keep a test runner or a stopped server alive.
    worker.unref();
    unsettled.delete(worker);
    this.idle.push(worker);
    this.pump();
  }

  /** Idempotent. */
  private discard(worker: Worker): void {
    this.busy.delete(worker);
    this.warmed.delete(worker);
    const index = this.idle.indexOf(worker);
    if (index >= 0) this.idle.splice(index, 1);
    if (this.dead.has(worker)) return;
    this.dead.add(worker);
    this.workerCount = Math.max(0, this.workerCount - 1);
    void terminate(worker);
    this.pump();
  }

  /** Queued jobs are rejected, not drained, because shutdown has its own deadline (`server.ts`). */
  async close(): Promise<void> {
    this.closed = true;
    const abandoned = [...this.queue, ...this.busy.values()];
    this.queue.length = 0;
    for (const job of abandoned) {
      if (job.settled) continue;
      this.finish(job);
      this.rejectedCount += 1;
      job.reject(new AppError('service_unavailable', { logDetail: 'calculation pool closed' }));
    }

    const workers = [...this.idle, ...this.busy.keys()];
    this.idle.length = 0;
    this.busy.clear();
    this.warmed.clear();
    for (const worker of workers) this.dead.add(worker);
    this.workerCount = 0;
    await Promise.all(workers.map(terminate));
  }
}

/**
 * Every `terminate()` not yet settled, across pools. `discard` and `closeSharedPool` let go of the
 * thread, so only this set can tell an exit that a thread is still running.
 */
const terminating = new Set<Promise<number>>();

/**
 * Every thread not exited and not parked idle, across pools. A parked thread waits in its own event loop,
 * so only these can be blocked in a native call.
 */
const unsettled = new Set<Worker>();

function terminate(worker: Worker): Promise<number> {
  const exited = worker.terminate();
  terminating.add(exited);
  unsettled.add(worker);
  const forget = (): void => {
    terminating.delete(exited);
    unsettled.delete(worker);
  };
  exited.then(forget, forget);
  return exited;
}

/**
 * Shard `i` gets `seed + i`, so a request always yields the same combined figure. The remainder
 * goes to the first shard so the shards sum to the requested sample count.
 */
export function shardTasks(request: ShardedEquityRequest): EquityTask[] {
  if (request.method === 'exact') {
    return [{ kind: 'equity', spec: request.spec, method: 'exact', samples: 0, seed: request.seed }];
  }
  const shards = Math.max(1, Math.floor(request.shards));
  const base = Math.floor(request.samples / shards);
  const remainder = request.samples - base * shards;
  const tasks: EquityTask[] = [];
  for (let index = 0; index < shards; index++) {
    const samples = base + (index === 0 ? remainder : 0);
    if (samples <= 0) continue;
    tasks.push({
      kind: 'equity',
      spec: request.spec,
      method: 'monte-carlo',
      samples,
      seed: request.seed + index,
    });
  }
  return tasks;
}

function cpuMillis(usage: { readonly user: number; readonly system: number }): number {
  return (usage.user + usage.system) / 1_000;
}

/** Node answers `cpuUsage()` on the thread itself, so a thread blocked in a native call never does. */
async function readCpuMs(worker: Worker, waitMs: number): Promise<number | 'not-running' | 'no-answer'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'no-answer'>((resolve) => {
    timer = setTimeout(() => resolve('no-answer'), waitMs);
    timer.unref();
  });
  try {
    return await Promise.race([worker.cpuUsage().then(cpuMillis, (): 'not-running' => 'not-running'), late]);
  } finally {
    clearTimeout(timer);
  }
}

function builtTheTable(response: Extract<SuccessResponse, { kind: 'warmup' }>): boolean {
  return Number.isInteger(response.topPercentCombos) && response.topPercentCombos > 0;
}

/**
 * `EquityError`, `CoachError` and `StackError` are the maths refusing the request (422). Anything
 * else means `calc/parse.ts` and the maths disagree, which is our bug. The thread's message goes
 * only to `logDetail`.
 */
function failureToAppError(failure: WorkerFailure): AppError {
  const rejected =
    failure.name === 'EquityError' || failure.name === 'CoachError' || failure.name === 'StackError';
  return new AppError(rejected ? 'computation_rejected' : 'internal_error', {
    logDetail: `calculation thread refused the task: ${failure.name}: ${failure.message}`,
  });
}

let shared: WorkerPool | null = null;

type WarmupState = 'idle' | 'pending' | 'ready' | 'failed';

let warmupRequired = false;
let warmupState: WarmupState = 'idle';
let warmupError: string | undefined;
let warmupPromise: Promise<void> | null = null;

function dropClosedShared(): void {
  if (shared?.stats().closed) {
    shared = null;
    // So a later `beginSharedPoolWarmup` starts threads instead of joining a resolved no-op.
    warmupPromise = null;
    if (warmupRequired && warmupState !== 'failed') warmupState = 'pending';
  }
}

function resetWarmup(): void {
  warmupRequired = false;
  warmupState = 'idle';
  warmupError = undefined;
  warmupPromise = null;
}

/** Metrics read this, so a scrape cannot create threads. A closed pool reads as absent. */
export function peekSharedPool(): WorkerPool | null {
  dropClosedShared();
  return shared;
}

/**
 * The first caller's configuration wins until `closeSharedPool()`. A memo pointing at a closed pool
 * is dropped, or every later call would return a pool that refuses all work.
 */
export function getSharedPool(
  config: AppConfig,
  hooks: { readonly onWarn?: (warning: PoolWarning) => void } = {},
): WorkerPool {
  dropClosedShared();
  shared ??= new WorkerPool({
    size: config.monteCarloWorkers,
    timeoutMs: config.coachTimeoutMs,
    ...(hooks.onWarn === undefined ? {} : { onWarn: hooks.onWarn }),
  });
  return shared;
}

/**
 * `required` stays false until something calls `beginSharedPoolWarmup`, so tests that never boot
 * `server.ts` keep a database-only `/ready`.
 */
export function sharedPoolReadiness(): {
  readonly required: boolean;
  readonly ok: boolean;
  readonly detail?: string;
} {
  if (!warmupRequired) return { required: false, ok: true };
  if (warmupState === 'ready' && peekSharedPool() !== null) return { required: true, ok: true };
  if (warmupState === 'failed') {
    return {
      required: true,
      ok: false,
      detail: warmupError ?? 'calculation workers failed to start',
    };
  }
  return { required: true, ok: false, detail: 'calculation workers are still starting' };
}

/**
 * Joins a warmup in flight and allows a retry after failure. `onProgress` goes to `warm`, not the pool,
 * because the pool's hooks are the first caller's.
 */
export function beginSharedPoolWarmup(
  config: AppConfig,
  hooks: { readonly onWarn?: (warning: PoolWarning) => void } & WarmupHooks = {},
): Promise<void> {
  dropClosedShared();
  warmupRequired = true;
  if (warmupState === 'ready' && peekSharedPool() !== null) return Promise.resolve();
  if (warmupPromise !== null) return warmupPromise;

  warmupState = 'pending';
  warmupError = undefined;
  const pool = getSharedPool(config, hooks);
  warmupPromise = pool
    .warm({}, hooks)
    .then(() => {
      warmupState = 'ready';
    })
    .catch((error: unknown) => {
      warmupState = 'failed';
      warmupError = error instanceof Error ? error.message : 'calculation workers failed to start';
      warmupPromise = null;
      throw error;
    });
  return warmupPromise;
}

/** Idempotent, so several `onClose` hooks may call it. */
export async function closeSharedPool(): Promise<void> {
  const pool = shared;
  shared = null;
  resetWarmup();
  if (pool !== null) await pool.close();
}

/**
 * Closes the shared pool and waits at most `waitMs` for every terminated thread; returns how many are
 * still running. A thread blocked in a native call never exits, and `process.exit()` waits for it.
 */
export async function stopCalculationThreads(waitMs: number): Promise<number> {
  const stopped = closeSharedPool()
    .catch(() => undefined)
    .then(() => Promise.allSettled([...terminating]));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  try {
    await Promise.race([stopped, late]);
  } finally {
    clearTimeout(timer);
  }
  return terminating.size;
}

/** Synchronous, for a crash, which must exit without turning the event loop. Errs towards counting. */
export function threadsThatMayBeStuck(): number {
  return unsettled.size;
}
