import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  addTimeoutStub,
  assertNoSecrets,
  bashAtLeast44,
  bashVersion,
  cleanup,
  demoEnv,
  demoRelease,
  linkCurrent,
  makeHome,
  nextLine,
  prepared,
  prlDemo,
  readCurrent,
  readPrevious,
  repo,
  resetCounters,
  runDemoAsync,
  seedRelease,
  shellWords,
  stopLines,
  tokenMarker,
  vpsBash,
  writeExecutable,
  writePrivateEnv,
} from './demo-test-harness.mjs';

const RUN = 'run: bash ~/prl-demo/prl-demo.sh';
const answers = `${tokenMarker}\nhttps://poker-risk-lab.example.com\nOp\nowner@example.com\nap-sydney\n`;

function record(made) {
  return readFileSync(made.record, 'utf8');
}

// Each test runs its own children in its own home, so they can share the machine.
describe('prl-demo.sh', { concurrency: availableParallelism() }, () => {
  test('bash -n accepts both scripts', () => {
    for (const bin of ['/bin/bash', vpsBash]) {
      for (const file of [prlDemo, demoRelease]) {
        const result = spawnSync(bin, ['-n', file], { encoding: 'utf8' });
        assert.equal(result.status, 0, `${bin} ${file}\n${result.stderr}`);
      }
    }
  });

  test('old bash and sh are refused by name', async () => {
    // /bin/sh is dash on CI's Ubuntu and bash 3.2 on macOS, so both reach the refusal for real.
    const shells = ['/bin/sh'];
    if (existsSync('/bin/dash')) shells.push('/bin/dash');
    const system = bashVersion('/bin/bash');
    if (system !== null && !bashAtLeast44(system)) shells.push('/bin/bash');
    for (const shell of shells) {
      const result = spawnSync(shell, [prlDemo, 'status'], { encoding: 'utf8' });
      assert.equal(result.status, 1, `${shell}\n${result.stderr}`);
      assert.deepEqual(stopLines(result.stderr), ['stop: prl-demo.sh needs bash 4.4 or newer'], shell);
      assert.match(result.stderr, /next: run it with bash 4\.4 or newer \(this is bash /);
    }
    const made = makeHome();
    try {
      const result = await runDemoAsync(['status'], made.extra);
      assert.doesNotMatch(result.stderr, /needs bash 4\.4/);
      assert.match(result.stderr, /stop:/);
    } finally {
      cleanup(made);
    }
  });

  test('failing compose inside a helper prints stop', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      linkCurrent(made.home, 'rel-a');
      const result = await runDemoAsync(['status'], { ...made.extra, DOCKER_FAIL_SUBSTR: ' compose ' });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /stop: status failed/);
      assert.match(record(made), /compose/);
    } finally {
      cleanup(made);
    }
  });

  test('migrate job failure still revokes and leaves no current', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      const result = await runDemoAsync(['install', 'rel-a'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: '--no-deps migrate',
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /stop:/);
      const trace = record(made);
      assert.match(trace, /REVOKE/);
      assert.match(trace, /prl_migrator/);
      assert.equal(trace.includes('has_schema_privilege'), false);
      assert.equal(existsSync(path.join(made.home, 'current')), false);
      assert.equal(existsSync(path.join(made.home, 'migrating')), false);
    } finally {
      cleanup(made);
    }
  });

  test('schema privilege SQL is one argument', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      const result = await runDemoAsync(['install', 'rel-a'], made.extra);
      assert.equal(result.status, 0, result.stderr);
      const line = record(made)
        .split('\n')
        .find((entry) => entry.includes('has_schema_privilege'));
      assert.ok(line);
      const words = shellWords(line).filter((word) => word.includes('has_schema_privilege'));
      assert.equal(words.length, 1);
      assert.match(words[0], /'USAGE'\),\s*has_schema_privilege\('prl_api','prl','CREATE'\)/);
      assert.doesNotMatch(words[0], /\|\|/);
    } finally {
      cleanup(made);
    }
  });

  test('a failing substitution prints stop once', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      const result = await runDemoAsync(['install', 'rel-a'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: 'has_schema_privilege',
      });
      assert.notEqual(result.status, 0);
      assert.deepEqual(stopLines(result.stderr), ['stop: migrate failed']);
      assert.match(record(made), /REVOKE/);
    } finally {
      cleanup(made);
    }
  });

  test('switching twice keeps previous-release', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const updated = await runDemoAsync(['update', 'rel-b'], made.extra);
      assert.equal(updated.status, 0, updated.stderr);
      assert.equal(readPrevious(made.home), 'rel-a');
      writeFileSync(
        path.join(made.home, 'update-state'),
        'id=rel-b\nfrom=rel-a\ndone=config,backup,migrate,ledger\n',
      );
      const again = await runDemoAsync(['update', 'rel-b'], made.extra);
      assert.equal(again.status, 0, again.stderr);
      assert.equal(readPrevious(made.home), 'rel-a');
      const third = await runDemoAsync(['update', 'rel-b'], made.extra);
      assert.equal(third.status, 0, third.stderr);
      assert.match(third.stdout, /already current/);
      assert.equal(readPrevious(made.home), 'rel-a');
    } finally {
      cleanup(made);
    }
  });

  test('a mistyped id changes nothing', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    try {
      for (const id of ['no-such', '../rel-a', 'rel/a']) {
        const result = await runDemoAsync(['update', id], made.extra);
        assert.notEqual(result.status, 0, id);
        assert.match(result.stderr, /stop:/);
        assert.match(nextLine(result.stderr), /prl-demo\.sh status/);
        assert.equal(readCurrent(made.home), 'rel-a');
        assert.equal(existsSync(path.join(made.home, 'update-state')), false);
        assert.equal(existsSync(path.join(made.home, 'previous-release')), false);
      }
    } finally {
      cleanup(made);
    }
  });

  test('rollback refuses when there is no previous release', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    try {
      const result = await runDemoAsync(['rollback'], made.extra);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /no previous release/);
      assert.equal(readCurrent(made.home), 'rel-a');
    } finally {
      cleanup(made);
    }
  });

  test('rollback refuses when previous is current', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    try {
      writeFileSync(path.join(made.home, 'previous-release'), 'rel-a\n');
      const result = await runDemoAsync(['rollback'], made.extra);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /already running/);
      assert.equal(readCurrent(made.home), 'rel-a');
      assert.equal(existsSync(path.join(made.home, 'rollback-state')), false);
    } finally {
      cleanup(made);
    }
  });

  test('rollback refuses a ledger that does not match the previous release', async () => {
    const made = await prepared([
      ['install', 'rel-a'],
      ['update', 'rel-b'],
    ]);
    try {
      const refused = await runDemoAsync(['rollback'], { ...made.extra, DOCKER_LEDGER: '2|0002_later.sql' });
      assert.notEqual(refused.status, 0);
      assert.deepEqual(stopLines(refused.stderr), [
        'stop: refusing rollback: ledger does not match release rel-a',
      ]);
      assert.match(nextLine(refused.stderr), /rollback --allow-schema-ahead/);
      assert.equal(readCurrent(made.home), 'rel-b');
      assert.equal(existsSync(path.join(made.home, 'rollback-state')), false);
      const allowed = await runDemoAsync(['rollback', '--allow-schema-ahead'], {
        ...made.extra,
        DOCKER_LEDGER: '2|0002_later.sql',
      });
      assert.equal(allowed.status, 0, allowed.stderr);
      assert.equal(readCurrent(made.home), 'rel-a');
    } finally {
      cleanup(made);
    }
  });

  test('rollback retry finishes the switch', async () => {
    const made = await prepared([
      ['install', 'rel-a'],
      ['update', 'rel-b'],
    ]);
    try {
      const stopped = await runDemoAsync(['rollback'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: 'up -d --wait api web proxy',
        DOCKER_FAIL_ONCE: '1',
      });
      assert.notEqual(stopped.status, 0);
      assert.match(stopped.stderr, /stop:/);
      assert.equal(readCurrent(made.home), 'rel-a');
      assert.equal(existsSync(path.join(made.home, 'rollback-state')), true);
      const retried = await runDemoAsync(['rollback'], made.extra);
      assert.equal(retried.status, 0, retried.stderr);
      assert.match(retried.stdout, /done: rolled back to rel-a/);
      assert.equal(existsSync(path.join(made.home, 'rollback-state')), false);
      assert.equal(readCurrent(made.home), 'rel-a');
    } finally {
      cleanup(made);
    }
  });

  test('a second command is refused by the lock, with the command that clears a stale one', async () => {
    const made = makeHome();
    writePrivateEnv(made.home);
    seedRelease(made.home, 'rel-a');
    linkCurrent(made.home, 'rel-a');
    const child = spawn(vpsBash, [prlDemo, 'status'], {
      cwd: repo,
      detached: true,
      stdio: 'ignore',
      env: demoEnv({ ...made.extra, DOCKER_SLEEP: '20', DOCKER_SLEEP_ON: ' version' }),
    });
    try {
      const pidFile = path.join(made.home, '.lock', 'pid');
      const deadline = Date.now() + 5000;
      while (!existsSync(pidFile) || readFileSync(pidFile, 'utf8').split('\n').length < 3) {
        if (Date.now() > deadline) throw new Error('lock did not appear');
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      const second = await runDemoAsync(['status'], made.extra);
      assert.notEqual(second.status, 0);
      assert.match(second.stderr, /stop: lock failed: pid \d+ is running prl-demo\.sh/);
      // Plain ps -p shows only bash for a running script; -f shows the script's name.
      assert.match(nextLine(second.stderr), /if ps -fp \d+ shows no prl-demo\.sh, run: rm -rf \S+\/\.lock$/);
    } finally {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // The sleeper already exited.
        }
      }
      cleanup(made);
    }
  });

  test('pause refused by a live holder puts the Cloudflare step first', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    const child = spawn(vpsBash, [prlDemo, 'status'], {
      cwd: repo,
      detached: true,
      stdio: 'ignore',
      env: demoEnv({ ...made.extra, DOCKER_SLEEP: '20', DOCKER_SLEEP_ON: ' version' }),
    });
    try {
      const pidFile = path.join(made.home, '.lock', 'pid');
      const deadline = Date.now() + 5000;
      while (!existsSync(pidFile) || readFileSync(pidFile, 'utf8').split('\n').length < 3) {
        if (Date.now() > deadline) throw new Error('lock did not appear');
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      const paused = await runDemoAsync(['pause'], made.extra);
      assert.notEqual(paused.status, 0);
      assert.match(paused.stderr, /stop: lock failed: pid \d+ is running prl-demo\.sh/);
      assert.match(nextLine(paused.stderr), /^next: disable the route in Cloudflare now; then wait for it/);
      assert.match(nextLine(paused.stderr), /if ps -fp \d+ shows no prl-demo\.sh, run: rm -rf \S+\/\.lock$/);
    } finally {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // The sleeper already exited.
        }
      }
      cleanup(made);
    }
  });

  test('pause goes on when the lock cannot be made, and every other command stops', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    // The stub keeps its counters beside the record, so the record must be outside the locked home.
    const extra = { ...made.extra, DOCKER_RECORD: path.join(made.bin, 'record') };
    writeFileSync(extra.DOCKER_RECORD, '');
    chmodSync(made.home, 0o555);
    try {
      const paused = await runDemoAsync(['pause'], extra);
      assert.equal(paused.status, 0, paused.stderr);
      assert.match(
        paused.stderr,
        /^note: \S+\/\.lock could not be created, so pause goes on without the lock$/m,
      );
      assert.match(paused.stdout, /^stopped connector container cid-connector$/m);
      assert.match(paused.stdout, /^done: connector stopped$/m);
      // Control: status in the same home is refused, so the lock really could not be made.
      const status = await runDemoAsync(['status'], extra);
      assert.notEqual(status.status, 0);
      assert.deepEqual(stopLines(status.stderr), [
        `stop: lock failed: ${made.home}/.lock could not be created`,
      ]);
      assert.match(nextLine(status.stderr), /belongs to \S+ and df -h ~ shows free space; run it again$/);
      // A dead holder's lock that cannot be removed is the same: pause goes on, status stops.
      chmodSync(made.home, 0o755);
      mkdirSync(path.join(made.home, '.lock'));
      writeFileSync(path.join(made.home, '.lock', 'pid'), '999999\nMon Jan  1 00:00:00 2001\n');
      chmodSync(made.home, 0o555);
      const stale = await runDemoAsync(['pause'], extra);
      assert.equal(stale.status, 0, stale.stderr);
      assert.match(
        stale.stderr,
        /^note: \S+\/\.lock is left by a command that has ended, and could not be removed/m,
      );
      assert.match(stale.stdout, /^done: connector stopped$/m);
      const staleStatus = await runDemoAsync(['status'], extra);
      assert.match(stopLines(staleStatus.stderr)[0] ?? '', /^stop: lock failed: \S+ is left by a command/);
    } finally {
      chmodSync(made.home, 0o755);
      cleanup(made);
    }
  });

  for (const [signal, word, code] of [
    ['SIGINT', 'interrupted', 130],
    ['SIGTERM', 'stopped', 143],
  ]) {
    test(`a ${signal} during pause says to disable the route`, async () => {
      const made = await prepared([['install', 'rel-a']], ['rel-a']);
      try {
        const child = spawn(vpsBash, [prlDemo, 'pause'], {
          cwd: repo,
          env: demoEnv({ ...made.extra, DOCKER_SLEEP: '2', DOCKER_SLEEP_ON: ' ps ' }),
        });
        let stderr = '';
        child.stderr.on('data', (chunk) => {
          stderr += chunk;
        });
        child.stdin.end();
        const closed = new Promise((resolve) => child.on('close', (status) => resolve(status)));
        const deadline = Date.now() + 10000;
        while (!record(made).includes(' ps ')) {
          if (Date.now() > deadline) throw new Error('pause never asked docker');
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        child.kill(signal);
        assert.equal(await closed, code, stderr);
        assert.match(stderr, new RegExp(`^stop: pause was ${word}$`, 'm'));
        assert.equal(
          nextLine(stderr),
          'next: the connector may still run; disable the route in Cloudflare now, then run pause again',
        );
      } finally {
        cleanup(made);
      }
    });
  }

  test('pause bounds each docker call with timeout where the host has it', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    try {
      addTimeoutStub(made);
      const quick = await runDemoAsync(['pause'], made.extra);
      assert.equal(quick.status, 0, quick.stderr);
      assert.ok(existsSync(`${made.record}.timeout`), 'pause never called timeout');
      const used = readFileSync(`${made.record}.timeout`, 'utf8').split('\n').filter(Boolean);
      const bounded = used.filter((line) => / docker /.test(line));
      assert.ok(bounded.length >= 3, used.join('\n'));
      // --foreground keeps Ctrl-C reaching docker, so the bound must not drop it.
      for (const line of bounded) assert.match(line, /^--foreground 60 docker (ps|stop) /);
      resetCounters(made.record);
      // A Docker that hangs: the stub sleeps 8 s, and the stand-in timeout gives up after one.
      const started = Date.now();
      const hung = await runDemoAsync(['pause'], {
        ...made.extra,
        DOCKER_SLEEP: '8',
        DOCKER_SLEEP_ON: ' ps ',
      });
      assert.ok(Date.now() - started < 6000, `pause took ${Date.now() - started} ms`);
      assert.notEqual(hung.status, 0);
      assert.deepEqual(stopLines(hung.stderr), ['stop: pause failed']);
      // Starting a daemon that is running but hung does nothing, so the line does not suggest it.
      assert.equal(
        nextLine(hung.stderr),
        'next: Docker did not answer in time, so the connector may still run; disable the route in ' +
          'Cloudflare now, then run pause again',
      );
      // busybox's timeout refuses --foreground and reports docker's own 143, which is still a timeout.
      addTimeoutStub(made, { busybox: true });
      resetCounters(made.record);
      const busybox = await runDemoAsync(['pause'], {
        ...made.extra,
        DOCKER_SLEEP: '8',
        DOCKER_SLEEP_ON: ' ps ',
      });
      assert.deepEqual(stopLines(busybox.stderr), ['stop: pause failed']);
      assert.equal(nextLine(busybox.stderr), nextLine(hung.stderr));
      assert.match(readFileSync(`${made.record}.timeout`, 'utf8'), /^60 docker ps /m);
    } finally {
      cleanup(made);
    }
  });

  test('a lock whose pid now belongs to another process does not block status or pause', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    // A live process that is not prl-demo.sh, standing in for a reused pid.
    const other = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
    try {
      mkdirSync(path.join(made.home, '.lock'));
      writeFileSync(path.join(made.home, '.lock', 'pid'), `${other.pid}\nMon Jan  1 00:00:00 2001\n`);
      const status = await runDemoAsync(['status'], made.extra);
      assert.equal(status.status, 0, status.stderr);
      mkdirSync(path.join(made.home, '.lock'));
      writeFileSync(path.join(made.home, '.lock', 'pid'), `${other.pid}\nMon Jan  1 00:00:00 2001\n`);
      const paused = await runDemoAsync(['pause'], made.extra);
      assert.equal(paused.status, 0, paused.stderr);
      assert.equal(existsSync(path.join(made.home, '.lock')), false);
    } finally {
      other.kill('SIGKILL');
      cleanup(made);
    }
  });

  test('secrets stay out of docker argv and output', async () => {
    const made = makeHome();
    try {
      const secrets = writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      const result = await runDemoAsync(['install', 'rel-a'], made.extra);
      assert.equal(result.status, 0, result.stderr);
      const trace = record(made);
      assertNoSecrets(`${trace}\n${result.stdout}\n${result.stderr}`, [
        secrets.apiPassword,
        secrets.deployerPassword,
        secrets.token,
      ]);
      assert.match(trace, /make-demo-nginx/);
    } finally {
      cleanup(made);
    }
  });

  test('setup writes mode 0600 and will not overwrite', async () => {
    const made = makeHome();
    try {
      const result = await runDemoAsync(['setup'], { ...made.extra, input: answers });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /done: wrote demo.env and tunnel.env/);
      assert.equal(statSync(path.join(made.home, 'demo.env')).mode & 0o777, 0o600);
      assert.equal(statSync(path.join(made.home, 'tunnel.env')).mode & 0o777, 0o600);
      const demo = readFileSync(path.join(made.home, 'demo.env'), 'utf8');
      const tunnel = readFileSync(path.join(made.home, 'tunnel.env'), 'utf8');
      assert.match(demo, /PRL_STAGING_PUBLIC_ORIGIN=https:\/\/poker-risk-lab.example.com/);
      assert.equal(demo.includes(tokenMarker), false);
      assert.equal(tunnel, `TUNNEL_TOKEN=${tokenMarker}\n`);
      assertNoSecrets(record(made), [tokenMarker]);
      assert.match(record(made), /cloudflare\/cloudflared:2026.12.2/);
      // Run again with both files usable, setup has nothing to do: the next step is the install.
      const noConnector = { ...made.extra, DOCKER_NO_CONNECTOR: '1', input: answers };
      const nothing = 'stop: demo.env and tunnel.env are in place and usable; setup has nothing to do';
      const again = await runDemoAsync(['setup'], noConnector);
      assert.notEqual(again.status, 0);
      assert.deepEqual(stopLines(again.stderr), [nothing]);
      assert.equal(nextLine(again.stderr), 'next: on the Mac, run demo-release.sh, then the line it prints');
      seedRelease(made.home, 'rel-a');
      const transferred = await runDemoAsync(['setup'], noConnector);
      assert.equal(nextLine(transferred.stderr), `next: ${RUN} install rel-a`);
      assert.doesNotMatch(transferred.stderr, /--replace|restore-env/);
      // A file that is wrong is named, with its own way back.
      writeFileSync(path.join(made.home, 'tunnel.env'), '', { mode: 0o600 });
      resetCounters(made.record);
      const broken = await runDemoAsync(['setup'], noConnector);
      assert.deepEqual(stopLines(broken.stderr), ['stop: tunnel.env is unusable: it is empty']);
      // One look for a connector: against a hung daemon each look costs a timeout under the lock.
      const looks = record(made)
        .split('\n')
        .filter((line) => line.includes('com.docker.compose.service=connector'));
      assert.equal(looks.length, 1, record(made));
      assert.match(
        nextLine(broken.stderr),
        /setup --replace, which writes new files; no install has finished/,
      );
      writeFileSync(path.join(made.home, 'tunnel.env'), tunnel, { mode: 0o600 });
      // A wrong mode is fixed by chmod; setup --replace would throw away hand-edited lines.
      chmodSync(path.join(made.home, 'demo.env'), 0o644);
      const mode = await runDemoAsync(['setup'], noConnector);
      assert.equal(
        nextLine(mode.stderr),
        `next: run: chmod 600 ${path.join(made.home, 'demo.env')}, then run the same command again`,
      );
      chmodSync(path.join(made.home, 'demo.env'), 0o600);
      writeFileSync(path.join(made.home, 'previous-release'), 'rel-a\n');
      const installed = await runDemoAsync(['setup'], noConnector);
      assert.deepEqual(stopLines(installed.stderr), [nothing]);
      assert.equal(nextLine(installed.stderr), `next: ${RUN} status`);
      writeFileSync(path.join(made.home, 'tunnel.env'), '', { mode: 0o600 });
      const lost = await runDemoAsync(['setup'], noConnector);
      assert.match(nextLine(lost.stderr), /^next: on the Mac, copy the tunnel\.env note/);
      assert.equal(readFileSync(path.join(made.home, 'demo.env'), 'utf8'), demo);
    } finally {
      cleanup(made);
    }
  });

  test('setup refuses new passwords once the database volume exists, with or without --replace', async () => {
    const made = makeHome();
    const volume = {
      ...made.extra,
      DOCKER_VOLUMES: 'prl-unit_staging-postgres-data',
      DOCKER_NO_CONNECTOR: '1',
      input: answers,
    };
    try {
      // Before any install has finished there is no saved copy, so the way on is a clean start.
      const fresh = await runDemoAsync(['setup'], volume);
      assert.notEqual(fresh.status, 0);
      assert.deepEqual(stopLines(fresh.stderr), [
        'stop: setup refused: volume prl-unit_staging-postgres-data ' +
          'holds a database from an install that never finished',
      ]);
      assert.equal(
        nextLine(fresh.stderr),
        `next: ${RUN} discard-database, which removes it once you type its name, then run setup --replace`,
      );
      assert.doesNotMatch(fresh.stderr, /step 7/);
      assert.equal(existsSync(path.join(made.home, 'demo.env')), false);
      const first = await runDemoAsync(['setup'], { ...made.extra, input: answers });
      assert.equal(first.status, 0, first.stderr);
      const before = readFileSync(path.join(made.home, 'demo.env'), 'utf8');
      writeFileSync(path.join(made.home, 'previous-release'), 'rel-a\n');
      const replaced = await runDemoAsync(['setup', '--replace'], volume);
      assert.notEqual(replaced.status, 0);
      assert.deepEqual(stopLines(replaced.stderr), [
        'stop: setup refused: volume prl-unit_staging-postgres-data ' +
          'holds a database that only the old demo.env opens',
      ]);
      assert.match(nextLine(replaced.stderr), /note you saved at step 7 of the guide, then run: pbpaste/);
      assert.equal(readFileSync(path.join(made.home, 'demo.env'), 'utf8'), before);
      rmSync(path.join(made.home, 'previous-release'));
      // A connector container is a finished install too, when the home has lost its files.
      const connector = await runDemoAsync(['setup', '--replace'], {
        ...volume,
        DOCKER_NO_CONNECTOR: undefined,
        DOCKER_LOST_CONNECTOR: '1',
      });
      assert.notEqual(connector.status, 0);
      assert.deepEqual(stopLines(connector.stderr), [
        'stop: setup refused: volume prl-unit_staging-postgres-data ' +
          'holds a database that only the old demo.env opens',
      ]);
      assert.match(nextLine(connector.stderr), /note you saved at step 7 of the guide, then run: pbpaste/);
      assert.equal(readFileSync(path.join(made.home, 'demo.env'), 'utf8'), before);
      const noVolume = await runDemoAsync(['setup', '--replace'], { ...made.extra, input: answers });
      assert.equal(noVolume.status, 0, noVolume.stderr);
      assert.notEqual(readFileSync(path.join(made.home, 'demo.env'), 'utf8'), before);
    } finally {
      cleanup(made);
    }
  });

  test('setup refuses a token with a character a token does not have', async () => {
    for (const token of ['has space', 'dollar$sign', '']) {
      const made = makeHome();
      try {
        const input = `${token}\nhttps://poker-risk-lab.example.com\nOp\nowner@example.com\nap-sydney\n`;
        const result = await runDemoAsync(['setup'], { ...made.extra, input });
        assert.notEqual(result.status, 0, token);
        assert.deepEqual(stopLines(result.stderr), [
          'stop: the tunnel token is empty or has a character that is not part of the token',
        ]);
        assert.equal(existsSync(path.join(made.home, 'demo.env')), false);
        assert.equal(existsSync(path.join(made.home, 'tunnel.env')), false);
      } finally {
        cleanup(made);
      }
    }
  });

  test('a failed cloudflared pull writes no env file', async () => {
    const made = makeHome();
    try {
      const result = await runDemoAsync(['setup'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: ' pull ',
        input: answers,
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /stop:/);
      assert.equal(existsSync(path.join(made.home, 'demo.env')), false);
      assert.equal(existsSync(path.join(made.home, 'tunnel.env')), false);
    } finally {
      cleanup(made);
    }
  });

  test('an env file that is not mode 0600 stops every command with the chmod line', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      for (const name of ['demo.env', 'tunnel.env']) {
        const file = path.join(made.home, name);
        chmodSync(file, 0o644);
        for (const args of [['install', 'rel-a'], ['update', 'rel-b'], ['backup'], ['publish']]) {
          resetCounters(made.record);
          const result = await runDemoAsync(args, made.extra);
          const label = `${name} ${args.join(' ')}\n${result.stderr}`;
          assert.notEqual(result.status, 0, label);
          assert.deepEqual(stopLines(result.stderr), [`stop: ${file} is mode 644, not 0600`], label);
          assert.equal(
            nextLine(result.stderr),
            `next: run: chmod 600 ${file}, then run the same command again`,
          );
          assert.equal(record(made), '', label);
        }
        // The printed line is the whole fix.
        const printed = nextLine((await runDemoAsync(['backup'], made.extra)).stderr);
        const line = printed.match(/^next: run: (.*), then run the same command again$/);
        assert.ok(line, printed);
        assert.equal(spawnSync('/bin/sh', ['-c', line[1]]).status, 0);
        assert.equal(statSync(file).mode & 0o777, 0o600);
      }
      assert.equal((await runDemoAsync(['backup'], made.extra)).status, 0);
      assert.equal(readCurrent(made.home), 'rel-a');
    } finally {
      cleanup(made);
    }
  });

  test('a database that refuses the password says so, and update takes no backup', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const failing = { ...made.extra, DOCKER_DB_LOGIN_FAIL: '1' };
      for (const args of [['install', 'rel-a'], ['update', 'rel-b'], ['backup']]) {
        resetCounters(made.record);
        const result = await runDemoAsync(args, failing);
        assert.notEqual(result.status, 0, args.join(' '));
        // A restored demo.env reaches the container only if postgres is brought in line first.
        const trace = record(made);
        const up = trace.indexOf('up -d --wait postgres');
        assert.ok(up !== -1 && up < trace.indexOf('current_database'), `${args.join(' ')}\n${trace}`);
        assert.match(result.stderr, /password authentication failed for user "prl_admin"\nstop:/);
        assert.deepEqual(stopLines(result.stderr), [
          'stop: the database refused the password in demo.env; it was installed with another demo.env',
        ]);
        assert.equal(
          nextLine(result.stderr),
          'next: on the Mac, copy the demo.env note you saved at step 7 of the guide, then run: ' +
            "pbpaste | ssh your-oracle-ssh-alias 'bash ~/prl-demo/prl-demo.sh restore-env'",
        );
      }
      const backups = path.join(made.home, 'backups');
      assert.deepEqual(existsSync(backups) ? readdirSync(backups) : [], []);
      assert.equal(readCurrent(made.home), 'rel-a');
    } finally {
      cleanup(made);
    }
  });

  test('a database that is not prl is refused before roles or migrations', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      const result = await runDemoAsync(['install', 'rel-a'], { ...made.extra, DOCKER_DB_NAME: 'postgres' });
      assert.notEqual(result.status, 0);
      assert.deepEqual(stopLines(result.stderr), ['stop: the database answered as postgres, not prl']);
      assert.doesNotMatch(record(made), /privilege_roles|GRANT|--no-deps migrate/);
      assert.equal(existsSync(path.join(made.home, 'current')), false);
    } finally {
      cleanup(made);
    }
  });

  for (const [label, extra, stop] of [
    ['a ledger the release does not list', { DOCKER_LEDGER: '0|' }, 'stop: ledger failed'],
    ['an API role that can create in schema prl', { DOCKER_SCHEMA_PRIV: 't|t' }, 'stop: migrate failed'],
    [
      'a readiness answer that is not ready',
      { DOCKER_READY: '{"status":"starting"}' },
      'stop: private-start failed',
    ],
    ['a home page that is not 200', { DOCKER_HTTP_CODE: '503' }, 'stop: private-start failed'],
    [
      'a container running another image',
      { DOCKER_IMAGE: 'example-api:other' },
      'stop: private-start failed',
    ],
  ]) {
    test(`install stops on ${label} and leaves no current`, async () => {
      const made = makeHome();
      try {
        writePrivateEnv(made.home);
        seedRelease(made.home, 'rel-a');
        const result = await runDemoAsync(['install', 'rel-a'], { ...made.extra, ...extra });
        assert.notEqual(result.status, 0, result.stderr);
        assert.deepEqual(stopLines(result.stderr), [stop], result.stderr);
        assert.doesNotMatch(result.stdout, /^done:/m);
        assert.equal(existsSync(path.join(made.home, 'current')), false);
        // Only publish makes a connector, and a first install that stopped never reached it.
        const status = await runDemoAsync(['status'], { ...made.extra, DOCKER_NO_CONNECTOR: '1' });
        assert.match(status.stderr, /stop: no install has finished yet/);
        assert.equal(nextLine(status.stderr), `next: ${RUN} install rel-a`);
      } finally {
        cleanup(made);
      }
    });
  }

  test('B2: a first install that stopped early, then a newer transfer, installs the newer id', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, '20261201T000000Z-aaaaaaaaaaaa');
      const stopped = await runDemoAsync(['install', '20261201T000000Z-aaaaaaaaaaaa'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: 'scram-roles',
      });
      assert.notEqual(stopped.status, 0);
      assert.equal(existsSync(path.join(made.home, 'current')), false);
      seedRelease(made.home, '20261202T000000Z-bbbbbbbbbbbb');
      const update = await runDemoAsync(['update', '20261202T000000Z-bbbbbbbbbbbb'], made.extra);
      assert.notEqual(update.status, 0);
      assert.equal(nextLine(update.stderr), `next: ${RUN} install 20261202T000000Z-bbbbbbbbbbbb`);
      const rollback = await runDemoAsync(['rollback'], made.extra);
      assert.match(rollback.stderr, /stop: no install has finished yet/);
      assert.doesNotMatch(rollback.stderr, /still running|still current/);
      // No connector: a first install that stopped never made one.
      const status = await runDemoAsync(['status'], { ...made.extra, DOCKER_NO_CONNECTOR: '1' });
      assert.deepEqual(stopLines(status.stderr), ['stop: no install has finished yet']);
      assert.equal(nextLine(status.stderr), `next: ${RUN} install 20261202T000000Z-bbbbbbbbbbbb`);
      const install = await runDemoAsync(['install', '20261202T000000Z-bbbbbbbbbbbb'], made.extra);
      assert.equal(install.status, 0, install.stderr);
      assert.match(install.stdout, /done: installed 20261202T000000Z-bbbbbbbbbbbb/);
      assert.equal(readCurrent(made.home), '20261202T000000Z-bbbbbbbbbbbb');
      assert.equal(readPrevious(made.home), '');
    } finally {
      cleanup(made);
    }
  });

  test('install refuses to move current off another release and names the update line', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const result = await runDemoAsync(['install', 'rel-b'], made.extra);
      assert.notEqual(result.status, 0);
      assert.deepEqual(stopLines(result.stderr), [
        'stop: install refuses to move current off rel-a; it only starts the first release',
      ]);
      assert.equal(nextLine(result.stderr), `next: ${RUN} update rel-b`);
      assert.equal(readCurrent(made.home), 'rel-a');
      assert.equal(record(made), '');
      const again = await runDemoAsync(['install', 'rel-a'], made.extra);
      assert.equal(again.status, 0, again.stderr);
    } finally {
      cleanup(made);
    }
  });

  test('backup files are mode 0600', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    try {
      const result = await runDemoAsync(['backup'], made.extra);
      assert.equal(result.status, 0, result.stderr);
      const match = result.stdout.match(/done: wrote (\S+)/);
      assert.ok(match, result.stdout);
      assert.equal(statSync(match[1]).mode & 0o777, 0o600);
      assert.ok(statSync(match[1]).size > 0);
    } finally {
      cleanup(made);
    }
  });

  test('a dump with no table data is refused and leaves no file in backups', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const result = await runDemoAsync(['backup'], { ...made.extra, DOCKER_TABLE_DATA: '0' });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /the dump lists 0 TABLE DATA entries/);
      assert.deepEqual(stopLines(result.stderr), ['stop: backup failed']);
      assert.deepEqual(readdirSync(path.join(made.home, 'backups')), []);
      const update = await runDemoAsync(['update', 'rel-b'], { ...made.extra, DOCKER_TABLE_DATA: '0' });
      assert.notEqual(update.status, 0);
      assert.deepEqual(readdirSync(path.join(made.home, 'backups')), []);
      assert.equal(readCurrent(made.home), 'rel-a');
    } finally {
      cleanup(made);
    }
  });

  test('SELinux enforcing stops before the first bind mount', async () => {
    const made = makeHome();
    writeExecutable(path.join(made.bin, 'getenforce'), '#!/bin/bash\nprintf "Enforcing\\n"\n');
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      const result = await runDemoAsync(['install', 'rel-a'], made.extra);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /chcon -R -t container_file_t/);
      assert.equal(record(made), '');
    } finally {
      cleanup(made);
    }
  });

  test('Docker permission denied and sudo each get their own next line', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    try {
      const denied = await runDemoAsync(['status'], {
        ...made.extra,
        DOCKER_VERSION_ERR: 'permission denied while trying to connect to the Docker daemon socket',
      });
      assert.notEqual(denied.status, 0);
      assert.deepEqual(stopLines(denied.stderr), [
        'stop: Docker refused this user (permission denied on its socket)',
      ]);
      assert.match(nextLine(denied.stderr), /sudo usermod -aG docker "\$USER", log out and back in/);
      const down = await runDemoAsync(['status'], {
        ...made.extra,
        DOCKER_VERSION_ERR: 'Cannot connect to the Docker daemon',
      });
      assert.deepEqual(stopLines(down.stderr), ['stop: Docker is not answering']);
      writeExecutable(
        path.join(made.bin, 'id'),
        '#!/bin/bash\n[ "$1" = -u ] && printf "0\\n" && exit 0\nexit 0\n',
      );
      const sudo = await runDemoAsync(['status'], { ...made.extra, SUDO_USER: 'owner' });
      assert.notEqual(sudo.status, 0);
      assert.match(sudo.stderr, /stop: prl-demo\.sh is running as root through sudo, for owner;/);
      assert.match(nextLine(sudo.stderr), /run it without sudo; in a root shell \(sudo -i\), run exit,/);
      assert.equal(record(made).includes(' version'), true);
    } finally {
      cleanup(made);
    }
  });

  test('status checks every project container for a host port, with a floor', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    try {
      const quiet = await runDemoAsync(['status'], made.extra);
      assert.equal(quiet.status, 0, quiet.stderr);
      assert.match(quiet.stdout, /no host port is published \(5 containers inspected\)/);
      assert.match(quiet.stdout, /3000\/tcp is inside a container/);
      assert.match(quiet.stdout, /done: status rel-a: the demo is up/);
      assert.match(record(made), /docker inspect --format .*PortBindings.* c0 c1 c2 c3 c4/);
      const published = await runDemoAsync(['status'], {
        ...made.extra,
        DOCKER_BINDINGS: '{"8080/tcp":[{"HostIp":"0.0.0.0","HostPort":"8080"}]}',
      });
      assert.notEqual(published.status, 0);
      assert.deepEqual(stopLines(published.stderr), ['stop: a host port is published']);
      assert.equal(published.stdout.includes('no host port is published'), false);
      const few = await runDemoAsync(['status'], { ...made.extra, DOCKER_PS_COUNT: '3' });
      assert.notEqual(few.status, 0);
      assert.match(few.stderr, /stop: the demo is DOWN: project prl-unit has 3 containers/);
      assert.equal(nextLine(few.stderr), `next: ${RUN} install rel-a`);
    } finally {
      cleanup(made);
    }
  });

  test('status says DOWN with the line that brings it back, and paused with the connector off', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const down = await runDemoAsync(['status'], { ...made.extra, DOCKER_DOWN: 'api proxy' });
      assert.notEqual(down.status, 0);
      assert.deepEqual(stopLines(down.stderr), ['stop: the demo is DOWN: api proxy not running']);
      assert.equal(nextLine(down.stderr), `next: ${RUN} install rel-a`);
      const paused = await runDemoAsync(['status'], { ...made.extra, DOCKER_DOWN: 'connector' });
      assert.equal(paused.status, 0, paused.stderr);
      assert.match(paused.stdout, /public: paused, the connector is not running/);
      assert.doesNotMatch(paused.stdout, /at boot/);
      // A Docker that does not start at boot leaves the demo down after a reboot, so status says so.
      // systemd refuses to enable a masked unit, so masked needs unmask first.
      for (const [state, fix] of [
        ['disabled', 'run: sudo systemctl enable docker'],
        ['masked', 'run: sudo systemctl unmask docker, then run: sudo systemctl enable docker'],
      ]) {
        const boot = await runDemoAsync(['status'], { ...made.extra, DOCKER_BOOT_STATE: state });
        assert.equal(boot.status, 0, boot.stderr);
        const notes = boot.stdout.split('\n').filter((line) => line.startsWith('note: Docker is'));
        assert.deepEqual(notes, [
          `note: Docker is ${state} at boot, so the demo stays down after a reboot; ${fix}`,
        ]);
      }
      writeFileSync(path.join(made.home, 'update-state'), 'id=rel-b\nfrom=rel-a\ndone=config\n');
      const updating = await runDemoAsync(['status'], { ...made.extra, DOCKER_DOWN: 'web' });
      assert.equal(nextLine(updating.stderr), `next: ${RUN} update rel-b`);
    } finally {
      cleanup(made);
    }
  });

  test('a migration killed before its revoke is reported by status and cleared by revoke', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    try {
      writeFileSync(path.join(made.home, 'migrating'), `${path.join(made.home, 'releases', 'rel-a')}\n`);
      const status = await runDemoAsync(['status'], made.extra);
      assert.notEqual(status.status, 0);
      assert.match(status.stderr, /stop: a migration was cut short/);
      assert.equal(nextLine(status.stderr), `next: ${RUN} revoke`);
      resetCounters(made.record);
      const still = await runDemoAsync(['revoke'], { ...made.extra, DOCKER_DB_PRIV: 't' });
      assert.notEqual(still.status, 0);
      assert.equal(existsSync(path.join(made.home, 'migrating')), true);
      resetCounters(made.record);
      const revoked = await runDemoAsync(['revoke'], made.extra);
      assert.equal(revoked.status, 0, revoked.stderr);
      assert.match(record(made), /REVOKE\\ CREATE\\ ON\\ DATABASE\\ prl\\ FROM\\ prl_migrator/);
      assert.equal(existsSync(path.join(made.home, 'migrating')), false);
      assert.equal((await runDemoAsync(['status'], made.extra)).status, 0);
    } finally {
      cleanup(made);
    }
  });

  test('an update continues after a failed migrate', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const stopped = await runDemoAsync(['update', 'rel-b'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: '--no-deps migrate',
      });
      assert.notEqual(stopped.status, 0);
      assert.match(stopped.stderr, /stop:/);
      const state = readFileSync(path.join(made.home, 'update-state'), 'utf8');
      assert.match(state, /done=config,backup/);
      assert.equal(state.includes('switch'), false);
      assert.equal(existsSync(path.join(made.home, 'previous-release')), false);
      const continued = await runDemoAsync(['update', 'rel-b'], made.extra);
      assert.equal(continued.status, 0, continued.stderr);
      assert.equal(readPrevious(made.home), 'rel-a');
      assert.equal(readCurrent(made.home), 'rel-b');
    } finally {
      cleanup(made);
    }
  });

  test('no compose exec or run, and no pull, reads the command stdin', async () => {
    const made = makeHome();
    try {
      const setup = await runDemoAsync(['setup'], { ...made.extra, input: answers });
      assert.equal(setup.status, 0, setup.stderr);
      seedRelease(made.home, 'rel-a');
      seedRelease(made.home, 'rel-b');
      const steps = [
        ['install', 'rel-a'],
        ['publish'],
        ['pause'],
        ['resume'],
        ['update', 'rel-b'],
        ['backup'],
        ['rollback'],
        ['status'],
        ['logs'],
        ['revoke'],
        ['prune'],
      ];
      for (const step of steps) {
        const result = await runDemoAsync(step, { ...made.extra, input: 'STDIN-SENTINEL\n'.repeat(64) });
        assert.equal(result.status, 0, `${step.join(' ')}\n${result.stderr}`);
      }
      assert.match(record(made), / exec /);
      const leaked = existsSync(`${made.record}.stdin`) ? readFileSync(`${made.record}.stdin`, 'utf8') : '';
      assert.equal(leaked, '');
    } finally {
      cleanup(made);
    }
  });

  test('no secret reaches docker argv or output across every command', async () => {
    const made = makeHome();
    try {
      let text = '';
      const setup = await runDemoAsync(['setup'], { ...made.extra, input: answers });
      assert.equal(setup.status, 0, setup.stderr);
      text += setup.stdout + setup.stderr;
      const env = readFileSync(path.join(made.home, 'demo.env'), 'utf8');
      const secrets = [...env.matchAll(/^[A-Z_]+=([0-9a-f]{64})$/gm)].map((match) => match[1]);
      assert.equal(secrets.length, 5, 'setup wrote five generated secrets');
      seedRelease(made.home, 'rel-a');
      seedRelease(made.home, 'rel-b');
      for (const step of [
        ['install', 'rel-a'],
        ['publish'],
        ['update', 'rel-b'],
        ['backup'],
        ['status'],
        ['logs'],
      ]) {
        const result = await runDemoAsync(step, made.extra);
        assert.equal(result.status, 0, `${step.join(' ')}\n${result.stderr}`);
        text += result.stdout + result.stderr;
      }
      const trace = record(made);
      assert.match(trace, /scram-roles/);
      assertNoSecrets(`${trace}\n${text}`, [...secrets, tokenMarker]);
    } finally {
      cleanup(made);
    }
  });

  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) {
    test(`a ${signal} during the migrate job still revokes`, async () => {
      const made = makeHome();
      try {
        writePrivateEnv(made.home);
        seedRelease(made.home, 'rel-a');
        const child = spawn(vpsBash, [prlDemo, 'install', 'rel-a'], {
          cwd: repo,
          env: demoEnv({ ...made.extra, DOCKER_SLEEP: '2', DOCKER_SLEEP_ON: '--no-deps migrate' }),
        });
        let stderr = '';
        child.stderr.on('data', (chunk) => {
          stderr += chunk;
        });
        child.stdin.end();
        const closed = new Promise((resolve) => child.on('close', (status) => resolve(status)));
        const deadline = Date.now() + 10000;
        while (!record(made).includes('--no-deps migrate')) {
          if (Date.now() > deadline) throw new Error('the migrate job never started');
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(existsSync(path.join(made.home, 'migrating')), true);
        child.kill(signal);
        const status = await closed;
        assert.notEqual(status, 0);
        const trace = record(made);
        const migrateAt = trace.indexOf('--no-deps migrate');
        // The record is %q-quoted, so the SQL appears with escaped spaces.
        assert.ok(
          trace.indexOf('REVOKE\\ CREATE\\ ON\\ DATABASE\\ prl\\ FROM\\ prl_migrator', migrateAt) > migrateAt,
          trace,
        );
        assert.ok(trace.indexOf('has_database_privilege', migrateAt) > migrateAt, trace);
        assert.equal(existsSync(path.join(made.home, '.lock')), false);
        assert.equal(existsSync(path.join(made.home, 'migrating')), false);
        assert.equal(existsSync(path.join(made.home, 'current')), false);
        const said = signal === 'SIGHUP' ? readFileSync(path.join(made.home, 'hangup.log'), 'utf8') : stderr;
        assert.match(said, /stop: migrate was/);
        assert.match(said, /\nnext: run the same command again\n/);
      } finally {
        cleanup(made);
      }
    });
  }

  test('a rollback after a switched update clears that update', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const stopped = await runDemoAsync(['update', 'rel-b'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: 'up -d --wait api web proxy',
        DOCKER_FAIL_ONCE: '1',
      });
      assert.notEqual(stopped.status, 0);
      assert.equal(readCurrent(made.home), 'rel-b');
      assert.match(readFileSync(path.join(made.home, 'update-state'), 'utf8'), /switch/);
      const other = await runDemoAsync(['update', 'rel-a'], made.extra);
      assert.notEqual(other.status, 0);
      assert.match(other.stderr, /already moved current/);
      const back = await runDemoAsync(['rollback'], made.extra);
      assert.equal(back.status, 0, back.stderr);
      assert.equal(readCurrent(made.home), 'rel-a');
      assert.equal(existsSync(path.join(made.home, 'update-state')), false);
      resetCounters(made.record);
      const forward = await runDemoAsync(['update', 'rel-b'], made.extra);
      assert.equal(forward.status, 0, forward.stderr);
      assert.equal(readCurrent(made.home), 'rel-b');
      assert.equal(readPrevious(made.home), 'rel-a');
      assert.match(record(made), /--no-deps migrate/);
    } finally {
      cleanup(made);
    }
  });

  test('a kill after current moved but before the marker still counts as moved', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a', 'rel-b', 'rel-c']);
    try {
      writeFileSync(path.join(made.home, 'previous-release'), 'rel-a\n');
      writeFileSync(
        path.join(made.home, 'update-state'),
        'id=rel-b\nfrom=rel-a\ndone=config,backup,migrate,ledger\n',
      );
      rmSync(path.join(made.home, 'current'));
      symlinkSync(path.join(made.home, 'releases', 'rel-b'), path.join(made.home, 'current'));
      const other = await runDemoAsync(['update', 'rel-c'], made.extra);
      assert.notEqual(other.status, 0);
      assert.match(other.stderr, /stop: an update to rel-b already moved current/);
      const back = await runDemoAsync(['rollback'], made.extra);
      assert.equal(back.status, 0, back.stderr);
      assert.doesNotMatch(back.stderr, /still/);
      assert.equal(readCurrent(made.home), 'rel-a');
    } finally {
      cleanup(made);
    }
  });

  test('an update that stopped before the switch blocks rollback and can be replaced', async () => {
    const made = await prepared(
      [
        ['install', 'rel-a'],
        ['update', 'rel-b'],
      ],
      ['rel-a', 'rel-b', 'rel-c'],
    );
    try {
      const stopped = await runDemoAsync(['update', 'rel-c'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: '--no-deps migrate',
      });
      assert.notEqual(stopped.status, 0);
      const refused = await runDemoAsync(['rollback'], made.extra);
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /stopped before moving current off rel-b/);
      assert.equal(nextLine(refused.stderr), `next: ${RUN} update rel-c`);
      assert.equal(readCurrent(made.home), 'rel-b');
      assert.equal(existsSync(path.join(made.home, 'rollback-state')), false);
      rmSync(path.join(made.home, 'releases', 'rel-a'), { recursive: true });
      seedRelease(made.home, 'rel-d');
      const replaced = await runDemoAsync(['update', 'rel-d'], made.extra);
      assert.equal(replaced.status, 0, replaced.stderr);
      assert.match(replaced.stdout, /replacing the unfinished update to rel-c; rel-b is still running/);
      assert.equal(readCurrent(made.home), 'rel-d');
      assert.equal(readPrevious(made.home), 'rel-b');
    } finally {
      cleanup(made);
    }
  });

  test('update refuses while a rollback is unfinished', async () => {
    const made = await prepared([
      ['install', 'rel-a'],
      ['update', 'rel-b'],
    ]);
    try {
      const stopped = await runDemoAsync(['rollback'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: 'up -d --wait api web proxy',
        DOCKER_FAIL_ONCE: '1',
      });
      assert.notEqual(stopped.status, 0);
      const refused = await runDemoAsync(['update', 'rel-b'], made.extra);
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /a rollback to rel-a is unfinished/);
      assert.equal(nextLine(refused.stderr), `next: ${RUN} rollback`);
      assert.equal(readCurrent(made.home), 'rel-a');
    } finally {
      cleanup(made);
    }
  });

  test('publish stops when the connector restarts or sits on another address', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a']);
    try {
      const restarting = await runDemoAsync(['publish'], { ...made.extra, DOCKER_CONNECTOR_RESTARTS: '1' });
      assert.notEqual(restarting.status, 0);
      assert.deepEqual(stopLines(restarting.stderr), ['stop: connector failed']);
      assert.match(restarting.stderr, /TUNNEL_TOKEN/);
      assert.doesNotMatch(restarting.stdout, /^done:/m);
      resetCounters(made.record);
      const moved = await runDemoAsync(['publish'], { ...made.extra, DOCKER_CONNECTOR_IP: '172.30.245.4' });
      assert.notEqual(moved.status, 0);
      assert.match(moved.stderr, /the connector address is 172\.30\.245\.4; demo\.env says 172\.30\.245\.2/);
      assert.deepEqual(stopLines(moved.stderr), ['stop: connector failed']);
      resetCounters(made.record);
      const running = await runDemoAsync(['publish'], made.extra);
      assert.equal(running.status, 0, running.stderr);
      assert.match(running.stdout, /done: connector is running at 172\.30\.245\.2/);
    } finally {
      cleanup(made);
    }
  });

  test('status names the transferred release when nothing is current', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, '20261201T000000Z-aaaaaaaaaaaa');
      seedRelease(made.home, '20261219T000000Z-bbbbbbbbbbbb');
      const result = await runDemoAsync(['status'], { ...made.extra, DOCKER_NO_CONNECTOR: '1' });
      assert.notEqual(result.status, 0);
      assert.deepEqual(stopLines(result.stderr), ['stop: no install has finished yet']);
      assert.match(result.stderr, /transferred: 20261201T000000Z-aaaaaaaaaaaa/);
      assert.equal(nextLine(result.stderr), `next: ${RUN} install 20261219T000000Z-bbbbbbbbbbbb`);
    } finally {
      cleanup(made);
    }
  });

  test('install of an unknown id on a fresh home changes nothing', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      const result = await runDemoAsync(['install', 'no-such'], made.extra);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /refusing: release no-such was never transferred to this host/);
      assert.match(nextLine(result.stderr), /prl-demo\.sh status, which lists the releases/);
      assert.equal(existsSync(path.join(made.home, 'current')), false);
      assert.equal(record(made), '');
    } finally {
      cleanup(made);
    }
  });

  for (const [label, body] of [
    ['fails', '#!/bin/bash\nexit 1\n'],
    ['prints a short value', '#!/bin/bash\nprintf "abc\\n"\n'],
  ]) {
    test(`setup writes nothing when openssl ${label}`, async () => {
      const made = makeHome();
      writeExecutable(path.join(made.bin, 'openssl'), body);
      try {
        const result = await runDemoAsync(['setup'], { ...made.extra, input: answers });
        assert.notEqual(result.status, 0);
        assert.deepEqual(stopLines(result.stderr), ['stop: passwords failed']);
        assert.equal(existsSync(path.join(made.home, 'demo.env')), false);
        assert.equal(existsSync(path.join(made.home, 'tunnel.env')), false);
      } finally {
        cleanup(made);
      }
    });
  }

  test('a second install keeps the proxy config file the proxy has mounted', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      const dir = seedRelease(made.home, 'rel-a');
      const conf = path.join(dir, 'demo-nginx.conf');
      assert.equal((await runDemoAsync(['install', 'rel-a'], made.extra)).status, 0);
      assert.match(record(made), /--force-recreate proxy/);
      const inode = statSync(conf).ino;
      resetCounters(made.record);
      const again = await runDemoAsync(['install', 'rel-a'], made.extra);
      assert.equal(again.status, 0, again.stderr);
      assert.equal(statSync(conf).ino, inode);
      assert.doesNotMatch(record(made), /--force-recreate/);
      const env = readFileSync(path.join(made.home, 'demo.env'), 'utf8');
      writeFileSync(path.join(made.home, 'demo.env'), env.replace('172.30.245.2', '172.30.245.4'), {
        mode: 0o600,
      });
      resetCounters(made.record);
      const changed = await runDemoAsync(['install', 'rel-a'], made.extra);
      assert.equal(changed.status, 0, changed.stderr);
      assert.match(record(made), /--force-recreate proxy/);
      const next = readFileSync(path.join(made.home, 'demo.env'), 'utf8');
      writeFileSync(path.join(made.home, 'demo.env'), next.replace('172.30.245.4', '172.30.245.5'), {
        mode: 0o600,
      });
      const stopped = await runDemoAsync(['install', 'rel-a'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: '--no-deps migrate',
      });
      assert.notEqual(stopped.status, 0);
      resetCounters(made.record);
      const retried = await runDemoAsync(['install', 'rel-a'], made.extra);
      assert.equal(retried.status, 0, retried.stderr);
      assert.match(record(made), /--force-recreate proxy/);
      assert.equal(existsSync(path.join(dir, '.proxy-config-changed')), false);
    } finally {
      cleanup(made);
    }
  });

  test('prune lists first, keeps current, previous, later transfers and five backups', async () => {
    const made = await prepared(
      [
        ['install', 'rel-a'],
        ['update', 'rel-b'],
        ['update', 'rel-c'],
      ],
      ['rel-0', 'rel-a', 'rel-b', 'rel-c', 'rel-d'],
    );
    try {
      const backups = path.join(made.home, 'backups');
      const releases = path.join(made.home, 'releases');
      for (const name of readdirSync(backups)) rmSync(path.join(backups, name));
      for (let day = 1; day <= 7; day += 1) {
        writeFileSync(path.join(backups, `prl-2026120${day}T000000Z-1.dump`), 'x', { mode: 0o600 });
      }
      writeFileSync(path.join(backups, '.prl-20261208T000000Z-9.dump.partial'), 'x', { mode: 0o600 });
      const stale = path.join(releases, '.incoming-rel-e');
      const live = path.join(releases, '.incoming-rel-f');
      mkdirSync(stale);
      mkdirSync(live);
      const hoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
      utimesSync(stale, hoursAgo, hoursAgo);
      const dry = await runDemoAsync(['prune'], made.extra);
      assert.equal(dry.status, 0, dry.stderr);
      assert.equal(
        dry.stdout,
        [
          'keeping release rel-c',
          'keeping release rel-b',
          'keeping release rel-d, transferred after rel-c',
          'would remove release rel-0',
          'would remove release rel-a',
          'would remove unfinished transfer .incoming-rel-e',
          'would remove backup prl-20261201T000000Z-1.dump',
          'would remove backup prl-20261202T000000Z-1.dump',
          'would remove unfinished backup .prl-20261208T000000Z-9.dump.partial',
          'done: prune would remove 6; nothing was removed. To remove them, run prune --apply',
          '',
        ].join('\n'),
      );
      assert.equal(readdirSync(releases).length, 7);
      assert.equal(readdirSync(backups).length, 8);
      const applied = await runDemoAsync(['prune', '--apply'], made.extra);
      assert.equal(applied.status, 0, applied.stderr);
      assert.match(applied.stdout, /^done: pruned 6 files and directories$/m);
      assert.deepEqual(readdirSync(releases).sort(), ['.incoming-rel-f', 'rel-b', 'rel-c', 'rel-d']);
      assert.deepEqual(readdirSync(backups).sort().slice(0, 1), ['prl-20261203T000000Z-1.dump']);
      assert.equal(readdirSync(backups).length, 5);
      assert.equal(readCurrent(made.home), 'rel-c');
      // A missing backups directory is nothing to prune, not a failure after removing a release.
      rmSync(backups, { recursive: true });
      seedRelease(made.home, 'rel-00');
      const noBackups = await runDemoAsync(['prune', '--apply'], made.extra);
      assert.equal(noBackups.status, 0, noBackups.stderr);
      assert.match(noBackups.stdout, /^removed release rel-00\ndone: pruned 1 files and directories$/m);
      assert.deepEqual(stopLines(noBackups.stderr), []);
      writeFileSync(path.join(made.home, 'update-state'), 'id=rel-b\nfrom=rel-c\ndone=\n');
      const busy = await runDemoAsync(['prune', '--apply'], made.extra);
      assert.notEqual(busy.status, 0);
      assert.match(busy.stderr, /stop: an update or rollback is unfinished/);
    } finally {
      cleanup(made);
    }
  });
});
