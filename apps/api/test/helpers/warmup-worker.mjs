// Warmup threads for worker-pool-lifecycle.test.ts, one entry file per behaviour: `spin` never
// finishes and burns CPU, `silent` never answers and burns none, `starved` answers like a thread on a
// busy machine, slow in wall time while using little CPU, `trickle` is `starved` that never ends, and
// `unbuilt` answers at once without reporting that it built the strength table.
import { setTimeout as sleep } from 'node:timers/promises';
import { parentPort } from 'node:worker_threads';

/** 25 rounds of 20 ms busy and 80 ms asleep: at least 2.5 s of wall time and at most 0.5 s of CPU. */
async function starved() {
  for (let round = 0; round < 25; round++) {
    const until = performance.now() + 20;
    while (performance.now() < until) {
      // Burning CPU is the point.
    }
    await sleep(80);
  }
}

/** @param {'spin' | 'silent' | 'starved' | 'trickle' | 'unbuilt'} mode */
export function serveWarmup(mode) {
  if (parentPort === null) throw new Error('warmup-worker.mjs must run as a worker thread');
  const port = parentPort;
  port.on('message', async (request) => {
    if (mode === 'spin') {
      for (;;) {
        // Never answers, never yields.
      }
    }
    if (mode === 'silent') return;
    if (mode === 'unbuilt') {
      port.postMessage({ id: request.id, ok: true, kind: 'warmup' });
      return;
    }
    if (mode === 'trickle') {
      for (;;) await starved();
    }
    await starved();
    port.postMessage({ id: request.id, ok: true, kind: 'warmup', topPercentCombos: 1 });
  });
}
