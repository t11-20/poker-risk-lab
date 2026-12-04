// Loaded with `--import` by exit-stuck-thread.test.ts: every `node -e` the server spawns fails to start,
// as a spawn refused for want of memory or pids would, so the crash path that has no watchdog runs.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { isMainThread } from 'node:worker_threads';

if (isMainThread) {
  const require = createRequire(import.meta.url);
  const childProcess = require('node:child_process');
  const realSpawn = childProcess.spawn;
  childProcess.spawn = (command, args, options) =>
    Array.isArray(args) && args[0] === '-e'
      ? realSpawn('/nonexistent/prl-unstartable-watchdog', args, options)
      : realSpawn(command, args, options);
  syncBuiltinESMExports();
}
