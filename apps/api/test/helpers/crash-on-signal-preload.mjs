// Loaded with `--import` by exit-stuck-thread.test.ts: SIGUSR2 crashes the real server the way
// PRL_TEST_CRASH names (`uncaught` or `rejection`), so a crash lands while a thread holds a request.
// Calculation threads inherit the preload with an empty environment, and must not crash.
import { isMainThread } from 'node:worker_threads';

const kind = process.env.PRL_TEST_CRASH;
if (isMainThread && kind !== 'uncaught' && kind !== 'rejection') {
  throw new Error('crash-on-signal-preload.mjs needs PRL_TEST_CRASH set to uncaught or rejection');
}

if (isMainThread) {
  process.on('SIGUSR2', () => {
    setImmediate(() => {
      const error = new Error(`crash induced by exit-stuck-thread.test.ts (${kind})`);
      if (kind === 'uncaught') throw error;
      void Promise.reject(error);
    });
  });
}
