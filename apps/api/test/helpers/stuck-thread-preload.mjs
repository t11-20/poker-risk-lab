// Loaded with `--import` by exit-stuck-thread.test.ts, so the real server's calculation threads block
// in a native call (reading a FIFO nobody writes) without the product having a hook for it.
// PRL_TEST_STUCK_FIFO names the FIFO; PRL_TEST_STUCK_AT is `warmup` or `first-task`.
import { createRequire, syncBuiltinESMExports } from 'node:module';

const require = createRequire(import.meta.url);
const threads = require('node:worker_threads');
const fifo = process.env.PRL_TEST_STUCK_FIFO;
const stuckAt = process.env.PRL_TEST_STUCK_AT;
if (fifo === undefined || (stuckAt !== 'warmup' && stuckAt !== 'first-task')) {
  throw new Error('stuck-thread-preload.mjs needs PRL_TEST_STUCK_FIFO and PRL_TEST_STUCK_AT');
}

const body = `
const { readFileSync } = require('node:fs');
const { parentPort } = require('node:worker_threads');
parentPort.on('message', (request) => {
  if (${JSON.stringify(stuckAt)} === 'first-task' && request.task.kind === 'warmup') {
    parentPort.postMessage({ id: request.id, ok: true, kind: 'warmup', topPercentCombos: 1 });
    return;
  }
  readFileSync(${JSON.stringify(fifo)});
});
`;

const RealWorker = threads.Worker;
threads.Worker = class StuckWorker extends RealWorker {
  constructor(_url, options) {
    super(body, { ...options, eval: true });
  }
};
syncBuiltinESMExports();
