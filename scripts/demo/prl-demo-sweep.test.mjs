import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  cleanup,
  cloneHome,
  prepared,
  readCurrent,
  readPrevious,
  resetCounters,
  runDemoAsync,
  stopLines,
} from './demo-test-harness.mjs';

// resume is publish's code path and setup has its own tests, so neither is swept twice.
const scenarios = [
  { name: 'install', setup: [], args: ['install', 'rel-a'] },
  { name: 'update', setup: [['install', 'rel-a']], args: ['update', 'rel-b'] },
  {
    name: 'rollback',
    setup: [
      ['install', 'rel-a'],
      ['update', 'rel-b'],
    ],
    args: ['rollback'],
  },
  { name: 'backup', setup: [['install', 'rel-a']], args: ['backup'] },
  { name: 'publish', setup: [['install', 'rel-a']], args: ['publish'] },
  { name: 'pause', setup: [['install', 'rel-a']], args: ['pause'] },
  { name: 'status', setup: [['install', 'rel-a']], args: ['status'] },
  { name: 'logs', setup: [['install', 'rel-a']], args: ['logs', 'api'] },
  { name: 'revoke', setup: [['install', 'rel-a']], args: ['revoke'] },
];

// The jobs this sweep made when it was written. Fewer means a call stopped being swept.
const JOB_FLOOR = 70;

async function pooled(jobs, size) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const index = next;
      next += 1;
      results[index] = await jobs[index]();
    }
  }
  await Promise.all(Array.from({ length: size }, () => worker()));
  return results;
}

function leftovers(home) {
  const found = [];
  if (existsSync(path.join(home, '.lock'))) found.push('.lock');
  if (existsSync(path.join(home, 'migrating'))) found.push('migrating');
  const backups = path.join(home, 'backups');
  if (existsSync(backups)) {
    for (const name of readdirSync(backups)) if (name.endsWith('.partial')) found.push(name);
  }
  return found;
}

// A poll repeats one command line; its first two calls are the two code points that issue it.
function sweptCalls(trace) {
  const seen = new Map();
  const calls = [];
  trace
    .split('\n')
    .filter((line) => line !== '')
    .forEach((line, index) => {
      const count = seen.get(line) ?? 0;
      seen.set(line, count + 1);
      if (count < 2) calls.push(index + 1);
    });
  return calls;
}

test('failing any docker call stops by step name, and the same command then finishes', async (t) => {
  const jobs = [];
  const templates = [];
  const counts = [];
  try {
    for (const scenario of scenarios) {
      const template = await prepared(scenario.setup);
      templates.push(template);
      const green = cloneHome(template);
      let calls;
      let want;
      try {
        const result = await runDemoAsync(scenario.args, green.extra);
        assert.equal(result.status, 0, `${scenario.name}\n${result.stderr}`);
        calls = sweptCalls(readFileSync(green.record, 'utf8'));
        want = { current: readCurrent(green.home), previous: readPrevious(green.home) };
      } finally {
        cleanup(green);
      }
      assert.ok(calls.length >= 1, `${scenario.name} made no docker call`);
      counts.push(calls.length);
      for (const at of calls) {
        jobs.push(async () => {
          const made = cloneHome(template);
          try {
            const failed = await runDemoAsync(scenario.args, { ...made.extra, DOCKER_FAIL_AT: String(at) });
            const label = `${scenario.name} call ${at}\n${failed.stderr}`;
            assert.notEqual(failed.status, 0, label);
            const stops = stopLines(failed.stderr);
            assert.equal(stops.length, 1, label);
            assert.notEqual(stops[0], 'stop: prl-demo failed', label);
            assert.match(failed.stderr, /\nnext: /, label);
            // A stub that fails by calling a function it has not yet defined reads none of its stdin.
            assert.doesNotMatch(failed.stderr, /command not found/, label);
            assert.doesNotMatch(failed.stdout, /^done:/m, label);
            // Checked before the retry, which would clear a dead holder's lock and hide the leak.
            assert.deepEqual(leftovers(made.home), [], label);
            if (scenario.name === 'install') assert.equal(readCurrent(made.home), '', label);
            resetCounters(made.record);
            const again = await runDemoAsync(scenario.args, made.extra);
            assert.equal(again.status, 0, `${scenario.name} retry after call ${at}\n${again.stderr}`);
            assert.match(again.stdout, /^done:/m);
            assert.equal(readCurrent(made.home), want.current, label);
            assert.equal(readPrevious(made.home), want.previous, label);
            assert.deepEqual(leftovers(made.home), [], label);
            return 1;
          } finally {
            cleanup(made);
          }
        });
      }
    }
    assert.ok(jobs.length >= JOB_FLOOR, `${jobs.length} jobs; a sweep of nothing is not a pass`);
    const perScenario = scenarios.map((scenario, index) => `${scenario.name} ${counts[index]}`).join(', ');
    t.diagnostic(`${jobs.length} jobs: ${perScenario}`);
    const done = await pooled(jobs, availableParallelism());
    assert.equal(done.length, jobs.length);
  } finally {
    for (const template of templates) cleanup(template);
  }
});
