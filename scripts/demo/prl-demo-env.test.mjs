import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  addTimeoutStub,
  cleanup,
  cloneHome,
  demoEnv,
  makeHome,
  nextLine,
  prepared,
  prlDemo,
  readCurrent,
  repo,
  resetCounters,
  runDemoAsync,
  seedRelease,
  shellWords,
  stopLines,
  vpsBash,
  writePrivateEnv,
} from './demo-test-harness.mjs';

const RUN = 'run: bash ~/prl-demo/prl-demo.sh';
const RESTORE =
  'next: on the Mac, copy the demo.env note you saved at step 7 of the guide, then run: ' +
  "pbpaste | ssh your-oracle-ssh-alias 'bash ~/prl-demo/prl-demo.sh restore-env'";
const UNRELATED = 'Dear Sam, the flight lands at 9.\nsecret-looking-value-123\n';

function record(made) {
  return readFileSync(made.record, 'utf8');
}

function demoEnvText(made) {
  return readFileSync(path.join(made.home, 'demo.env'), 'utf8');
}

// Each damaged demo.env, and the reason the stop line must give for it.
const damaged = [
  ['empty', (file) => writeFileSync(file, '', { mode: 0o600 }), 'demo.env is unusable: it is empty'],
  [
    'unrelated text',
    (file) => writeFileSync(file, UNRELATED, { mode: 0o600 }),
    'demo.env is unusable: line 1 is not NAME=value',
  ],
  ['missing', (file) => rmSync(file), 'demo.env is missing'],
  [
    'one blank value',
    (file) =>
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace(/^PRL_STAGING_DB_PORT=.*$/m, 'PRL_STAGING_DB_PORT='),
        { mode: 0o600 },
      ),
    'demo.env is unusable: it has no value for PRL_STAGING_DB_PORT',
  ],
];

describe('demo.env checks, restore-env and the kill switch', { concurrency: availableParallelism() }, () => {
  test('the required names are the compose files’ required names, less the two in images.env', () => {
    const script = readFileSync(prlDemo, 'utf8');
    const block = script.match(/^DEMO_ENV_KEYS=\(\n([\s\S]*?)^\)$/m);
    assert.ok(block, 'DEMO_ENV_KEYS');
    const listed = block[1]
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const required = new Set();
    for (const file of ['docker-compose.staging.yml', 'deploy/demo/demo.yaml']) {
      const text = readFileSync(path.join(repo, file), 'utf8');
      for (const match of text.matchAll(/\$\{([A-Z_]+):\?/g)) required.add(match[1]);
    }
    required.delete('PRL_API_IMAGE');
    required.delete('PRL_WEB_IMAGE');
    assert.ok(required.size >= 15, 'a sweep of nothing is not a pass');
    assert.deepEqual([...listed].sort(), [...required].sort());
  });

  test('every command that uses demo.env names a damaged one and calls no docker', async () => {
    const template = await prepared([
      ['install', 'rel-a'],
      ['update', 'rel-b'],
    ]);
    const commands = [
      ['install', 'rel-b'],
      ['update', 'rel-b'],
      ['rollback'],
      ['backup'],
      ['publish'],
      ['resume'],
      ['logs'],
      ['revoke'],
    ];
    try {
      const runs = [];
      for (const [label, damage, reason] of damaged) {
        for (const args of commands) {
          runs.push(
            (async () => {
              const made = cloneHome(template);
              try {
                damage(path.join(made.home, 'demo.env'));
                const result = await runDemoAsync(args, made.extra);
                const what = `${label}: ${args.join(' ')}\n${result.stderr}`;
                assert.notEqual(result.status, 0, what);
                assert.deepEqual(stopLines(result.stderr), [`stop: ${reason}`], what);
                assert.equal(nextLine(result.stderr), RESTORE, what);
                assert.doesNotMatch(result.stderr, /docker|daemon/i, what);
                assert.equal(record(made), '', what);
                assert.doesNotMatch(result.stderr, /secret-looking-value/, what);
              } finally {
                cleanup(made);
              }
            })(),
          );
        }
      }
      assert.equal(runs.length, damaged.length * commands.length);
      await Promise.all(runs);
      // Control: the same commands on the template's intact demo.env do reach docker.
      const intact = cloneHome(template);
      try {
        const result = await runDemoAsync(['backup'], intact.extra);
        assert.equal(result.status, 0, result.stderr);
        assert.notEqual(record(intact), '');
      } finally {
        cleanup(intact);
      }
    } finally {
      cleanup(template);
    }
  });

  test('a damaged tunnel.env is named too, with the tunnel.env restore line', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      writeFileSync(path.join(made.home, 'tunnel.env'), '', { mode: 0o600 });
      const result = await runDemoAsync(['publish'], made.extra);
      assert.deepEqual(stopLines(result.stderr), ['stop: tunnel.env is unusable: it is empty']);
      assert.match(nextLine(result.stderr), /prl-demo\.sh restore-env tunnel\.env'$/);
      assert.equal(record(made), '');
    } finally {
      cleanup(made);
    }
  });

  test('before any install, a damaged demo.env points at setup --replace, not a saved copy', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      writeFileSync(path.join(made.home, 'demo.env'), '', { mode: 0o600 });
      const result = await runDemoAsync(['install', 'rel-a'], { ...made.extra, DOCKER_NO_CONNECTOR: '1' });
      assert.deepEqual(stopLines(result.stderr), ['stop: demo.env is unusable: it is empty']);
      assert.match(nextLine(result.stderr), /prl-demo\.sh setup --replace, which writes new files/);
      assert.doesNotMatch(result.stderr, /step 7/);
    } finally {
      cleanup(made);
    }
  });

  test('pause stops the connector by its labels, with any demo.env or none', async () => {
    const template = await prepared([['install', 'rel-a']]);
    try {
      for (const [label, damage] of [['intact', () => undefined], ...damaged]) {
        const made = cloneHome(template);
        try {
          damage(path.join(made.home, 'demo.env'));
          const result = await runDemoAsync(['pause'], made.extra);
          const what = `${label}\n${result.stderr}`;
          assert.equal(result.status, 0, what);
          assert.match(result.stdout, /^stopped connector container cid-connector$/m, what);
          assert.match(result.stdout, /^done: connector stopped$/m, what);
          const calls = record(made).split('\n').filter(Boolean);
          assert.equal(
            calls.some((line) => / compose /.test(line)),
            false,
            what,
          );
          const stop = calls.find((line) => / stop /.test(line));
          assert.ok(stop, what);
          assert.deepEqual(shellWords(stop).slice(1), ['stop', 'cid-connector']);
          for (const line of calls.filter((entry) => / ps /.test(entry))) {
            assert.match(line, /label=com\.docker\.compose\.project=prl-unit/, what);
            assert.match(line, /label=com\.docker\.compose\.service=connector/, what);
          }
          if (label === 'intact') {
            assert.doesNotMatch(result.stdout, /note:/);
          } else {
            assert.match(result.stdout, /^note: demo\.env is /m, what);
            assert.match(result.stdout, /before resume: on the Mac, copy the demo\.env note/, what);
          }
        } finally {
          cleanup(made);
        }
      }
      const none = cloneHome(template);
      try {
        const result = await runDemoAsync(['pause'], { ...none.extra, DOCKER_NO_CONNECTOR: '1' });
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /^done: project prl-unit has no connector container;/m);
        assert.doesNotMatch(record(none), / stop /);
      } finally {
        cleanup(none);
      }
      // Control: a stop that leaves the connector running is a failure, not a done line.
      const stuck = cloneHome(template);
      try {
        const result = await runDemoAsync(['pause'], { ...stuck.extra, DOCKER_STOP_IGNORED: '1' });
        assert.notEqual(result.status, 0);
        assert.deepEqual(stopLines(result.stderr), ['stop: pause failed']);
        assert.match(result.stderr, /connector container cid-connector is still running/);
        assert.match(nextLine(result.stderr), /disable the route in Cloudflare now/);
        assert.doesNotMatch(result.stdout, /^done:/m);
      } finally {
        cleanup(stuck);
      }
    } finally {
      cleanup(template);
    }
  });

  test('status with a damaged demo.env says so and still reports the containers', async () => {
    const template = await prepared([['install', 'rel-a']]);
    try {
      for (const [label, damage, reason] of damaged) {
        const made = cloneHome(template);
        try {
          damage(path.join(made.home, 'demo.env'));
          const result = await runDemoAsync(['status'], { ...made.extra, DOCKER_DOWN: 'web' });
          const what = `${label}\n${result.stderr}`;
          assert.notEqual(result.status, 0, what);
          assert.deepEqual(stopLines(result.stderr), [`stop: ${reason}`], what);
          assert.equal(nextLine(result.stderr), RESTORE, what);
          assert.doesNotMatch(result.stderr, /docker did not|daemon/i, what);
          assert.match(result.stdout, /^release: rel-a$/m, what);
          assert.match(result.stdout, new RegExp(`^${reason}, so status reads the containers`, 'm'));
          assert.match(result.stdout, /^public: the connector is running$/m, what);
          assert.match(result.stdout, /^not running: web$/m, what);
          assert.equal(/ compose /.test(record(made)), false, what);
        } finally {
          cleanup(made);
        }
      }
      // Control: the intact file takes the Compose path and ends in done.
      const intact = cloneHome(template);
      try {
        const result = await runDemoAsync(['status'], intact.extra);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /^done: status rel-a: the demo is up$/m);
        assert.match(record(intact), / compose /);
      } finally {
        cleanup(intact);
      }
    } finally {
      cleanup(template);
    }
  });

  test('restore-env replaces demo.env only with a whole env file', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const file = path.join(made.home, 'demo.env');
      const saved = demoEnvText(made);
      writeFileSync(file, 'PRL_LEGAL_OPERATOR=not the saved one\n');
      chmodSync(file, 0o644);
      const damagedText = demoEnvText(made);
      for (const [label, input, reason] of [
        ['empty', '', 'it is empty'],
        ['unrelated text', UNRELATED, 'line 1 is not NAME=value'],
        ['half a note', saved.split('\n').slice(0, 5).join('\n'), 'it has no value for DEPLOYER_PASSWORD'],
      ]) {
        const result = await runDemoAsync(['restore-env'], { ...made.extra, input });
        const what = `${label}\n${result.stderr}`;
        assert.notEqual(result.status, 0, what);
        assert.deepEqual(
          stopLines(result.stderr),
          [`stop: refused: the input is not a usable demo.env (${reason}); demo.env was not changed`],
          what,
        );
        assert.match(nextLine(result.stderr), /copy the demo\.env note you saved at step 7/, what);
        assert.equal(demoEnvText(made), damagedText, what);
        assert.equal(statSync(file).mode & 0o777, 0o644, what);
        assert.doesNotMatch(result.stderr + result.stdout, /secret-looking-value|a{64}/, what);
        assert.deepEqual(
          readdirSync(made.home).filter((name) => name.startsWith('.restore')),
          [],
          what,
        );
      }
      // A note pasted without its last newline is still whole.
      const restored = await runDemoAsync(['restore-env'], { ...made.extra, input: saved.trimEnd() });
      assert.equal(restored.status, 0, restored.stderr);
      assert.match(restored.stdout, /^done: replaced demo\.env; every name the demo needs has a value$/m);
      assert.equal(demoEnvText(made), saved.trimEnd());
      assert.equal(statSync(file).mode & 0o777, 0o600);
      // Compose read the pasted file, in place of demo.env, before it was moved.
      const config = record(made)
        .split('\n')
        .filter((line) => / config /.test(line))
        .map(shellWords);
      assert.equal(config.length, 1, record(made));
      assert.match(config[0][config[0].lastIndexOf('--env-file') + 1], /\/\.restore\.[^/]+$/);
      assert.equal((await runDemoAsync(['backup'], made.extra)).status, 0);
      // The tunnel.env form checks its one name.
      const tunnel = await runDemoAsync(['restore-env', 'tunnel.env'], { ...made.extra, input: UNRELATED });
      assert.match(tunnel.stderr, /stop: refused: the input is not a usable tunnel\.env/);
      const token = await runDemoAsync(['restore-env', 'tunnel.env'], {
        ...made.extra,
        input: 'TUNNEL_TOKEN=abc\n',
      });
      assert.equal(token.status, 0, token.stderr);
      assert.equal(readFileSync(path.join(made.home, 'tunnel.env'), 'utf8'), 'TUNNEL_TOKEN=abc\n');
      const other = await runDemoAsync(['restore-env', 'images.env'], { ...made.extra, input: '' });
      assert.match(other.stderr, /stop: restore-env cannot replace images\.env/);
    } finally {
      cleanup(made);
    }
  });

  test('a demo.env this user cannot read gets the line that fixes it', async () => {
    const template = await prepared([['install', 'rel-a']]);
    try {
      const file = path.join(template.home, 'demo.env');
      const chmodLine = `next: run: chmod 600 ${file}, then run the same command again`;
      for (const args of [['backup'], ['status'], ['pause']]) {
        chmodSync(file, 0o000);
        resetCounters(template.record);
        const result = await runDemoAsync(args, template.extra);
        const what = `${args.join(' ')}\n${result.stderr}`;
        if (args[0] === 'pause') {
          assert.equal(result.status, 0, what);
          assert.match(
            result.stdout,
            /^note: \S+demo\.env is mode 0, not 0600; before resume: run: chmod 600 /m,
          );
          // After the fix the command to run is resume, not pause again.
          assert.match(result.stdout, /, then run: bash ~\/prl-demo\/prl-demo\.sh resume$/m, what);
          assert.doesNotMatch(result.stdout, /same command/, what);
        } else {
          assert.deepEqual(stopLines(result.stderr), [`stop: ${file} is mode 0, not 0600`], what);
          assert.equal(nextLine(result.stderr), chmodLine, what);
          assert.doesNotMatch(result.stderr, /docker|daemon/i, what);
        }
      }
      chmodSync(file, 0o600);
      resetCounters(template.record);
      assert.equal((await runDemoAsync(['backup'], template.extra)).status, 0);
    } finally {
      cleanup(template);
    }
  });

  test('restore-env refuses bad input over every damaged demo.env and leaves it as it was', async () => {
    const template = await prepared([['install', 'rel-a']]);
    try {
      for (const [label, damage] of damaged) {
        for (const input of ['', UNRELATED]) {
          const made = cloneHome(template);
          try {
            const file = path.join(made.home, 'demo.env');
            damage(file);
            const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
            const result = await runDemoAsync(['restore-env'], { ...made.extra, input });
            const what = `${label} / ${JSON.stringify(input.slice(0, 5))}\n${result.stderr}`;
            assert.notEqual(result.status, 0, what);
            assert.match(
              stopLines(result.stderr)[0] ?? '',
              /^stop: refused: the input is not a usable demo\.env/,
              what,
            );
            assert.equal(existsSync(file) ? readFileSync(file, 'utf8') : null, before, what);
            assert.deepEqual(
              readdirSync(made.home).filter((name) => name.startsWith('.restore')),
              [],
              what,
            );
          } finally {
            cleanup(made);
          }
        }
      }
    } finally {
      cleanup(template);
    }
  });

  test('restore-env on a missing demo.env puts it back, and pause and status then agree', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const file = path.join(made.home, 'demo.env');
      const saved = demoEnvText(made);
      rmSync(file);
      const before = await runDemoAsync(['status'], made.extra);
      assert.deepEqual(stopLines(before.stderr), ['stop: demo.env is missing']);
      const restored = await runDemoAsync(['restore-env'], { ...made.extra, input: saved });
      assert.equal(restored.status, 0, restored.stderr);
      resetCounters(made.record);
      const after = await runDemoAsync(['status'], made.extra);
      assert.equal(after.status, 0, after.stderr);
    } finally {
      cleanup(made);
    }
  });

  test('discard-database removes an unfinished install’s volume only after the name is typed', async () => {
    const volume = 'prl-unit_staging-postgres-data';
    const made = makeHome();
    try {
      seedRelease(made.home, 'rel-a');
      const extra = {
        ...made.extra,
        DOCKER_VOLUMES: volume,
        DOCKER_NETWORKS: 'net-default\nnet-edge',
        DOCKER_NO_CONNECTOR: '1',
      };
      const wrong = await runDemoAsync(['discard-database'], { ...extra, input: 'yes\n' });
      assert.notEqual(wrong.status, 0);
      assert.deepEqual(stopLines(wrong.stderr), [
        'stop: refused: the name typed was not the volume name; nothing was removed',
      ]);
      assert.doesNotMatch(record(made), / rm | volume rm /);
      resetCounters(made.record);
      const right = await runDemoAsync(['discard-database'], { ...extra, input: `${volume}\n` });
      assert.equal(right.status, 0, right.stderr);
      const calls = record(made).split('\n').filter(Boolean).map(shellWords);
      const removed = calls.findIndex((words) => words[1] === 'rm');
      const dropped = calls.findIndex((words) => words[1] === 'volume' && words[2] === 'rm');
      assert.deepEqual(calls[removed].slice(1, 3), ['rm', '-f']);
      assert.ok(removed !== -1 && removed < dropped, record(made));
      assert.deepEqual(calls[dropped].slice(1), ['volume', 'rm', volume]);
      const unlinked = calls.findIndex((words) => words[1] === 'network' && words[2] === 'rm');
      assert.ok(unlinked > dropped, record(made));
      assert.deepEqual(calls[unlinked].slice(1), ['network', 'rm', 'net-default', 'net-edge']);
      assert.ok(calls.some((words) => words.includes('network') && words.includes('ls')));
      assert.match(
        right.stdout,
        /^done: removed volume \S+; next, run: bash ~\/prl-demo\/prl-demo\.sh setup --replace$/m,
      );
      // Each container's service and state is shown before the name is asked for.
      const shown = calls.findIndex((words) => words[1] === 'ps' && words.some((w) => w.includes('.State')));
      assert.ok(shown !== -1 && shown < removed, record(made));
      assert.ok(right.stdout.indexOf('postgres running') < right.stdout.indexOf('this removes volume'));
      assert.notEqual(right.stdout.indexOf('postgres running'), -1, right.stdout);
      resetCounters(made.record);
      const two = await runDemoAsync(['discard-database'], {
        ...extra,
        DOCKER_VOLUMES: `${volume}\nprl-unit_other`,
        input: `${volume}\n`,
      });
      assert.notEqual(two.status, 0);
      assert.deepEqual(stopLines(two.stderr), [
        'stop: refusing: project prl-unit has 2 volumes, and this removes exactly one',
      ]);
      assert.doesNotMatch(record(made), / rm /);
      resetCounters(made.record);
      const listed = calls.find((words) => words[1] === 'ps');
      assert.ok(listed.includes('label=com.docker.compose.project=prl-unit'));
      // Any sign of a finished install refuses before a name is asked for.
      for (const [label, mark] of [
        [
          'current',
          () => symlinkSync(path.join(made.home, 'releases', 'rel-a'), path.join(made.home, 'current')),
        ],
        ['a dangling current', () => symlinkSync('/nonexistent', path.join(made.home, 'current'))],
        ['previous-release', () => writeFileSync(path.join(made.home, 'previous-release'), 'rel-a\n')],
        [
          'a backup',
          () => {
            mkdirSync(path.join(made.home, 'backups'), { recursive: true });
            writeFileSync(path.join(made.home, 'backups', 'prl-20261201T000000Z-1.dump'), 'x');
          },
        ],
      ]) {
        mark();
        resetCounters(made.record);
        const refused = await runDemoAsync(['discard-database'], { ...extra, input: `${volume}\n` });
        assert.notEqual(refused.status, 0, label);
        assert.deepEqual(
          stopLines(refused.stderr),
          ['stop: refusing: an install finished on this host, so the database holds the demo and its guests'],
          label,
        );
        assert.doesNotMatch(record(made), / rm /, label);
        for (const name of ['current', 'previous-release', 'backups']) {
          rmSync(path.join(made.home, name), { recursive: true, force: true });
        }
      }
    } finally {
      cleanup(made);
    }
  });

  test('publish with no finished install says so before Docker is asked', async () => {
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      const result = await runDemoAsync(['publish'], made.extra);
      assert.notEqual(result.status, 0);
      assert.deepEqual(stopLines(result.stderr), [
        'stop: no install has finished yet, so there is nothing to publish',
      ]);
      assert.equal(nextLine(result.stderr), `next: ${RUN} status`);
      assert.equal(record(made), '');
    } finally {
      cleanup(made);
    }
  });

  test('an update resumed after the switch checks Postgres with the new release’s files', async () => {
    const made = await prepared([['install', 'rel-a']], ['rel-a', 'rel-b']);
    try {
      const failed = await runDemoAsync(['update', 'rel-b'], {
        ...made.extra,
        DOCKER_FAIL_SUBSTR: 'up -d --wait api web proxy',
      });
      assert.notEqual(failed.status, 0);
      assert.equal(readCurrent(made.home), 'rel-b');
      resetCounters(made.record);
      const again = await runDemoAsync(['update', 'rel-b'], made.extra);
      assert.equal(again.status, 0, again.stderr);
      const up = record(made)
        .split('\n')
        .find((line) => line.includes('up -d --wait postgres'));
      assert.ok(up);
      const words = shellWords(up);
      const dir = words[words.indexOf('--project-directory') + 1];
      assert.equal(path.basename(dir), 'rel-b');
    } finally {
      cleanup(made);
    }
  });

  test('revoke with a demo.env the database refuses names the password, not status', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const result = await runDemoAsync(['revoke'], { ...made.extra, DOCKER_DB_LOGIN_FAIL: '1' });
      assert.notEqual(result.status, 0);
      assert.deepEqual(stopLines(result.stderr), [
        'stop: the database refused the password in demo.env; it was installed with another demo.env',
      ]);
      assert.equal(nextLine(result.stderr), RESTORE);
      assert.doesNotMatch(record(made), /REVOKE/);
    } finally {
      cleanup(made);
    }
  });

  test('a transferred copy refuses a PRL_DEMO_HOME that is not its own directory', () => {
    const made = makeHome();
    const elsewhere = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-a');
      const installed = path.join(made.home, 'prl-demo.sh');
      cpSync(prlDemo, installed);
      chmodSync(installed, 0o755);
      // process.env has no PRL_DEMO_HOME, so leaving the key out means the variable is unset.
      const run = (home, extra = {}) =>
        spawnSync(vpsBash, [installed, 'status'], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${made.bin}${path.delimiter}${process.env.PATH}`,
            ...(home === undefined ? {} : { PRL_DEMO_HOME: home }),
            PRL_DEMO_PROJECT: 'prl-unit',
            DOCKER_RECORD: made.record,
            DOCKER_NODE: process.execPath,
            ...extra,
          },
        });
      const split = run(elsewhere.home);
      assert.notEqual(split.status, 0);
      assert.match(split.stderr, /^stop: PRL_DEMO_HOME is \S+, but this prl-demo\.sh is the one in /m);
      assert.match(nextLine(split.stderr), /run: unset PRL_DEMO_HOME, remove the line that sets it/);
      assert.equal(record(made), '');
      assert.equal(existsSync(path.join(elsewhere.home, '.lock')), false);
      // With no variable, another user's HOME is the mismatch.
      const otherUser = run(undefined, { HOME: elsewhere.home });
      assert.notEqual(otherUser.status, 0);
      assert.match(otherUser.stderr, /^stop: this prl-demo\.sh is in \S+, not in this user's ~\/prl-demo$/m);
      assert.match(nextLine(otherUser.stderr), /^next: log in as the user whose home is /);
      assert.equal(record(made), '');
      // Control: the same copy with its own directory gets past the check.
      const own = run(made.home, { DOCKER_NO_CONNECTOR: '1' });
      assert.doesNotMatch(own.stderr, /PRL_DEMO_HOME/);
      assert.match(own.stderr, /stop: no install has finished yet/);
    } finally {
      cleanup(made);
      cleanup(elsewhere);
    }
  });

  test('a connector container counts as a finished install when the home has lost its files', async () => {
    const volume = 'prl-unit_staging-postgres-data';
    // Five project containers, a running connector with no current, and here the volume.
    const made = makeHome();
    try {
      writePrivateEnv(made.home);
      seedRelease(made.home, 'rel-b');
      rmSync(path.join(made.home, 'demo.env'));
      const extra = {
        ...made.extra,
        DOCKER_LOST_CONNECTOR: '1',
        DOCKER_VOLUMES: volume,
        input: `${volume}\n`,
      };
      const discard = await runDemoAsync(['discard-database'], extra);
      assert.notEqual(discard.status, 0);
      assert.deepEqual(stopLines(discard.stderr), [
        'stop: refusing: project prl-unit has a connector container, so an install finished here',
      ]);
      assert.equal(nextLine(discard.stderr), RESTORE);
      assert.doesNotMatch(record(made), / rm /);
      assert.doesNotMatch(discard.stdout, /this removes/);
      resetCounters(made.record);
      const setup = await runDemoAsync(['setup', '--replace'], extra);
      assert.deepEqual(stopLines(setup.stderr), [
        `stop: setup refused: volume ${volume} holds a database that only the old demo.env opens`,
      ]);
      assert.equal(nextLine(setup.stderr), RESTORE);
      assert.equal(existsSync(path.join(made.home, 'demo.env')), false);
      resetCounters(made.record);
      // pause has just found a connector, so its note cannot say that no install has finished.
      const paused = await runDemoAsync(['pause'], extra);
      assert.equal(paused.status, 0, paused.stderr);
      assert.match(paused.stdout, /^stopped connector container cid-connector$/m);
      assert.match(
        paused.stdout,
        /^note: demo\.env is missing; before resume: on the Mac, copy the demo\.env/m,
      );
      assert.doesNotMatch(paused.stdout, /no install has finished/);
      // status and install name the saved note too, not an install or new files.
      for (const args of [['status'], ['install', 'rel-b']]) {
        resetCounters(made.record);
        const result = await runDemoAsync(args, extra);
        assert.deepEqual(stopLines(result.stderr), ['stop: demo.env is missing'], args.join(' '));
        assert.equal(nextLine(result.stderr), RESTORE, args.join(' '));
      }
      resetCounters(made.record);
      const restored = await runDemoAsync(['restore-env'], { ...extra, input: UNRELATED });
      assert.notEqual(restored.status, 0);
      assert.equal(nextLine(restored.stderr), RESTORE);
      writePrivateEnv(made.home);
      // With demo.env back, setup --replace names the file that is still missing.
      rmSync(path.join(made.home, 'tunnel.env'));
      resetCounters(made.record);
      const tunnel = await runDemoAsync(['setup', '--replace'], extra);
      assert.deepEqual(stopLines(tunnel.stderr), [
        `stop: setup refused: volume ${volume} holds the demo's database, and tunnel.env is missing`,
      ]);
      assert.equal(
        nextLine(tunnel.stderr),
        `${RESTORE.replace('demo.env note', 'tunnel.env note').slice(0, -1)} tunnel.env'`,
      );
      writePrivateEnv(made.home);
      // The install line names the release the api container runs, so it migrates nothing.
      seedRelease(made.home, 'rel-c');
      const lost = 'stop: no release is linked as current, but project prl-unit has a connector container';
      for (const [image, line] of [
        ['example-api:rel-b', `next: ${RUN} install rel-b`],
        ['example-api:rel-c', `next: ${RUN} install rel-c`],
      ]) {
        resetCounters(made.record);
        const linked = await runDemoAsync(['status'], { ...extra, DOCKER_IMAGE: image });
        assert.deepEqual(stopLines(linked.stderr), [lost], image);
        assert.equal(nextLine(linked.stderr), line, image);
      }
      for (const [options, why] of [
        [{ DOCKER_IMAGE: 'example-api:gone' }, 'its api container runs none of the transferred releases'],
        [{ DOCKER_NO_API: '1' }, 'no api container'],
        [{ DOCKER_TWO_API: '1' }, 'more than one api container'],
      ]) {
        resetCounters(made.record);
        const unknown = await runDemoAsync(['status'], { ...extra, ...options });
        assert.deepEqual(stopLines(unknown.stderr), [`${lost}, and ${why}`]);
        assert.doesNotMatch(unknown.stderr, /prl-demo\.sh install/);
        assert.match(nextLine(unknown.stderr), /^next: install nothing, since an install could migrate/);
      }
      // install itself refuses there, before it touches the database, unless it starts the running release.
      const refusal = `stop: install refuses: ${lost.slice('stop: '.length)}`;
      for (const options of [
        { DOCKER_IMAGE: 'example-api:rel-b' },
        { DOCKER_IMAGE: 'example-api:gone' },
        { DOCKER_NO_API: '1' },
        { DOCKER_TWO_API: '1', DOCKER_IMAGE: 'example-api:rel-c' },
      ]) {
        resetCounters(made.record);
        const install = await runDemoAsync(['install', 'rel-c'], { ...extra, ...options });
        const label = JSON.stringify(options);
        assert.notEqual(install.status, 0, label);
        assert.deepEqual(stopLines(install.stderr), [refusal], label);
        assert.equal(
          nextLine(install.stderr),
          `next: ${RUN} status, which names the one release install may start here, if any`,
          label,
        );
        assert.doesNotMatch(record(made), / compose /, label);
        assert.equal(existsSync(path.join(made.home, 'current')), false, label);
      }
      // The stub's DOCKER_IMAGE answers for web too, so this install stops later; it got past the refusal.
      resetCounters(made.record);
      const same = await runDemoAsync(['install', 'rel-c'], { ...extra, DOCKER_IMAGE: 'example-api:rel-c' });
      assert.doesNotMatch(same.stderr, /install refuses/);
      assert.match(record(made), / compose .* config --quiet/);
    } finally {
      cleanup(made);
    }
  });

  test('a name set twice is fixed by deleting one line, which keeps the edit, not by a restore', async () => {
    const installed = await prepared([['install', 'rel-a']]);
    const fresh = makeHome();
    try {
      writePrivateEnv(fresh.home);
      seedRelease(fresh.home, 'rel-b');
      for (const [made, args] of [
        [installed, ['status']],
        [fresh, ['install', 'rel-b']],
        [fresh, ['setup']],
      ]) {
        for (const [name, key, extraLine] of [
          ['demo.env', 'PRL_DEMO_EDGE_SUBNET', 'PRL_DEMO_EDGE_SUBNET=172.30.9.0/29'],
          ['tunnel.env', 'TUNNEL_TOKEN', 'TUNNEL_TOKEN=x'],
        ]) {
          const file = path.join(made.home, name);
          const saved = readFileSync(file, 'utf8');
          const first = saved.split('\n').findIndex((line) => line.startsWith(`${key}=`)) + 1;
          const last = saved.trimEnd().split('\n').length + 1;
          writeFileSync(file, `${saved}${extraLine}\n`, { mode: 0o600 });
          resetCounters(made.record);
          const result = await runDemoAsync(args, { ...made.extra, DOCKER_NO_CONNECTOR: '1' });
          const what = `${args.join(' ')} ${name}\n${result.stderr}`;
          assert.deepEqual(
            stopLines(result.stderr),
            [`stop: ${name} is unusable: line ${last}, ${key}, repeats a name set on line ${first}`],
            what,
          );
          assert.equal(
            nextLine(result.stderr),
            `next: edit ${file}, keep the one you want of lines ${first} and ${last} and delete the other, ` +
              'then run the same command again',
            what,
          );
          writeFileSync(file, saved, { mode: 0o600 });
        }
      }
      // pause prints the same fix as a note, ending in resume.
      const file = path.join(installed.home, 'demo.env');
      const saved = readFileSync(file, 'utf8');
      writeFileSync(file, `${saved}PRL_DEMO_EDGE_SUBNET=172.30.9.0/29\n`, { mode: 0o600 });
      resetCounters(installed.record);
      const paused = await runDemoAsync(['pause'], installed.extra);
      assert.equal(paused.status, 0, paused.stderr);
      assert.match(
        paused.stdout,
        /^note: demo\.env is unusable: .* repeats a name .*; before resume: edit .* delete the other, then run: bash ~\/prl-demo\/prl-demo\.sh resume$/m,
      );
      writeFileSync(file, saved, { mode: 0o600 });
    } finally {
      cleanup(installed);
      cleanup(fresh);
    }
  });

  test('restore-env and status refuse a demo.env Compose would not read, and never print its values', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const file = path.join(made.home, 'demo.env');
      const saved = demoEnvText(made);
      const sentinel = 'Sentinel Value 77';
      const lines = saved.trimEnd().split('\n');
      const at = (name) => lines.findIndex((line) => line.startsWith(`${name}=`)) + 1;
      const swap = (name, text) =>
        lines.map((line) => (line.startsWith(`${name}=`) ? text : line)).join('\n');
      const region = at('PRL_LEGAL_HOSTING_REGION');
      const operator = at('PRL_LEGAL_OPERATOR');
      for (const [label, input, reason] of [
        [
          'a cut inside the quoted last line',
          `${[...lines.filter((line) => !line.startsWith('PRL_LEGAL_HOSTING_REGION=')), `PRL_LEGAL_HOSTING_REGION="${sentinel}`].join('\n')}`,
          `line ${lines.length}, PRL_LEGAL_HOSTING_REGION, opens a quote that does not close on that line`,
        ],
        [
          'an unterminated quote mid-file',
          swap('PRL_LEGAL_OPERATOR', `PRL_LEGAL_OPERATOR="${sentinel}`),
          `line ${operator}, PRL_LEGAL_OPERATOR, opens a quote that does not close on that line`,
        ],
        [
          'a single-quoted value cut short',
          swap('PRL_LEGAL_HOSTING_REGION', `PRL_LEGAL_HOSTING_REGION='${sentinel}`),
          `line ${region}, PRL_LEGAL_HOSTING_REGION, opens a quote that does not close on that line`,
        ],
        [
          'a quote inside a quoted value',
          swap('PRL_LEGAL_OPERATOR', `PRL_LEGAL_OPERATOR="${sentinel}" "x"`),
          `line ${operator}, PRL_LEGAL_OPERATOR, has a quote inside its quoted value`,
        ],
        // A name the demo does not use may be part of some other secret, so only its line is named.
        [
          'an unknown name repeated',
          `SentinelName=1\n${saved}SentinelName=2\n`,
          `line ${lines.length + 2} repeats a name set on line 1`,
        ],
        [
          'an unknown name with an open quote',
          `${saved}SentinelName="x\n`,
          `line ${lines.length + 1} opens a quote that does not close on that line`,
        ],
        [
          'text after the closing quote',
          swap('PRL_LEGAL_OPERATOR', `PRL_LEGAL_OPERATOR="${sentinel}" # note`),
          `line ${operator}, PRL_LEGAL_OPERATOR, has text after its closing quote`,
        ],
        [
          'a later empty duplicate',
          `${saved}PRL_STAGING_DB_PORT=\n`,
          `line ${lines.length + 1}, PRL_STAGING_DB_PORT, repeats a name set on line ${at('PRL_STAGING_DB_PORT')}`,
        ],
      ]) {
        resetCounters(made.record);
        const result = await runDemoAsync(['restore-env'], { ...made.extra, input });
        const what = `${label}\n${result.stderr}`;
        assert.notEqual(result.status, 0, what);
        assert.deepEqual(
          stopLines(result.stderr),
          [`stop: refused: the input is not a usable demo.env (${reason}); demo.env was not changed`],
          what,
        );
        assert.equal(demoEnvText(made), saved, what);
        assert.doesNotMatch(result.stdout + result.stderr, /Sentinel|a{64}/, what);
        // status names the same file the same way.
        writeFileSync(file, input, { mode: 0o600 });
        const status = await runDemoAsync(['status'], made.extra);
        assert.deepEqual(stopLines(status.stderr), [`stop: demo.env is unusable: ${reason}`], label);
        assert.doesNotMatch(status.stdout + status.stderr, /Sentinel/, label);
        writeFileSync(file, saved, { mode: 0o600 });
      }
      // Compose refusing a file the check passed: only the line number reaches the output.
      resetCounters(made.record);
      const other = swap('PRL_LEGAL_OPERATOR', 'PRL_LEGAL_OPERATOR=Someone Else');
      const composed = await runDemoAsync(['restore-env'], {
        ...made.extra,
        input: other,
        DOCKER_FAIL_SUBSTR: 'config --quiet',
        DOCKER_FAIL_STDERR: `failed to read @ENV_FILE@: line 20: unterminated quoted value "${sentinel}`,
      });
      assert.notEqual(composed.status, 0);
      assert.deepEqual(stopLines(composed.stderr), [
        'stop: refused: Compose cannot read the input as demo.env (at line 20); demo.env was not changed',
      ]);
      assert.equal(nextLine(composed.stderr), RESTORE);
      assert.doesNotMatch(composed.stdout + composed.stderr, /Sentinel|unterminated/);
      assert.equal(demoEnvText(made), saved);
      assert.deepEqual(
        readdirSync(made.home).filter((name) => name.startsWith('.restore')),
        [],
      );
      assert.doesNotMatch(record(made), /docker version/);
    } finally {
      cleanup(made);
    }
  });

  test('restore-env asks Compose without asking the daemon, bounded, and names only demo names', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const saved = demoEnvText(made);
      const other = saved.replace(/^PRL_LEGAL_OPERATOR=.*$/m, 'PRL_LEGAL_OPERATOR=Someone Else');
      const refusedAs = (where) =>
        `stop: refused: Compose cannot read the input as demo.env${where}; demo.env was not changed`;
      const restore = (extra) => runDemoAsync(['restore-env'], { ...made.extra, input: other, ...extra });
      const rejects = { DOCKER_FAIL_SUBSTR: 'config --quiet' };
      // Compose reads the file without the daemon, so a daemon that is down still gets a refusal.
      resetCounters(made.record);
      const down = await restore({
        ...rejects,
        DOCKER_VERSION_ERR: 'Cannot connect to the Docker daemon',
        DOCKER_FAIL_STDERR: 'failed to read @ENV_FILE@: line 4: unexpected character',
      });
      assert.deepEqual(stopLines(down.stderr), [refusedAs(' (at line 4)')], down.stderr);
      assert.equal(demoEnvText(made), saved);
      assert.doesNotMatch(record(made), /docker version/);
      for (const [stderr, where] of [
        // A ${NAME:?} inside a pasted value names part of that value.
        ['required variable Rf9xSecretTail is missing a value', ''],
        // Only the prefix Compose writes before the file's own text carries a line number.
        ['WARN The "is" variable is not set.\nline 7: bad', ''],
        [`failed to read @ENV_FILE@: Invalid template: "abc\${line 5}"`, ''],
        ['failed to read @ENV_FILE@: required variable B_n is missing a value: line 4', ''],
        ['failed to read /elsewhere/demo.env: line 6: bad', ''],
        ['WARN x\nfailed to read @ENV_FILE@: line 9: unterminated quoted value "abc', ' (at line 9)'],
        ['required variable PRL_LEGAL_OPERATOR is missing a value', ' (at variable PRL_LEGAL_OPERATOR)'],
      ]) {
        resetCounters(made.record);
        const result = await restore({ ...rejects, DOCKER_FAIL_STDERR: stderr });
        assert.deepEqual(stopLines(result.stderr), [refusedAs(where)], stderr);
        assert.doesNotMatch(result.stdout + result.stderr, /Rf9x|variable is|line [4-6]/, stderr);
        assert.equal(demoEnvText(made), saved);
      }
      resetCounters(made.record);
      // Docker CLI 29.6.1 with no plugin: it fails on compose's flags, exit 125, and never says why.
      const plugin = await restore({
        DOCKER_FAIL_SUBSTR: ' compose ',
        DOCKER_FAIL_STDERR: "unknown shorthand flag: 'p' in -p",
      });
      assert.deepEqual(stopLines(plugin.stderr), [
        'stop: refused: the Docker Compose plugin is not installed, so Compose did not read the input; ' +
          'demo.env was not changed',
      ]);
      assert.equal(demoEnvText(made), saved);
      // A Compose that hangs holds the lock pause needs, so it is cut off and the file stays.
      addTimeoutStub(made);
      resetCounters(made.record);
      const started = Date.now();
      const hung = await restore({ DOCKER_SLEEP: '8', DOCKER_SLEEP_ON: 'config --quiet' });
      assert.ok(Date.now() - started < 6000, `restore-env took ${Date.now() - started} ms`);
      assert.deepEqual(stopLines(hung.stderr), [
        'stop: refused: Compose did not answer within 60 s, so Compose did not read the input; ' +
          'demo.env was not changed',
      ]);
      assert.match(
        readFileSync(`${made.record}.timeout`, 'utf8'),
        /^--foreground 60 docker compose .* config --quiet$/m,
      );
      assert.equal(demoEnvText(made), saved);
      // busybox's timeout has no --foreground and exits with Compose's own 130 once it TERMs it.
      addTimeoutStub(made, { busybox: true, termStatus: 130 });
      resetCounters(made.record);
      const busybox = await restore({ DOCKER_SLEEP: '8', DOCKER_SLEEP_ON: 'config --quiet' });
      assert.deepEqual(stopLines(busybox.stderr), [
        'stop: refused: Compose did not answer within 60 s, so Compose did not read the input; ' +
          'demo.env was not changed',
      ]);
      assert.match(readFileSync(`${made.record}.timeout`, 'utf8'), /^60 docker compose .* config --quiet$/m);
      assert.equal(demoEnvText(made), saved);
      rmSync(path.join(made.bin, 'timeout'));
      // A docker that is not on the PATH: the shell's 127, not the stub's answer.
      writeFileSync(path.join(made.bin, 'docker'), '#!/bin/bash\nexit 127\n', { mode: 0o755 });
      const missing = await restore({});
      assert.deepEqual(stopLines(missing.stderr), [
        'stop: refused: docker is not installed, so Compose did not read the input; demo.env was not changed',
      ]);
      assert.equal(demoEnvText(made), saved);
    } finally {
      cleanup(made);
    }
  });

  test('restore-env keeps the file it replaces, mode 0600, under a name it prints', async () => {
    const made = await prepared([['install', 'rel-a']]);
    try {
      const file = path.join(made.home, 'demo.env');
      const saved = demoEnvText(made);
      const older = saved.replace(/^PRL_LEGAL_OPERATOR=.*$/m, 'PRL_LEGAL_OPERATOR=Older');
      const oldest = saved.replace(/^PRL_LEGAL_OPERATOR=.*$/m, 'PRL_LEGAL_OPERATOR=Oldest');
      writeFileSync(file, oldest);
      chmodSync(file, 0o644);
      const first = await runDemoAsync(['restore-env'], { ...made.extra, input: older });
      assert.equal(first.status, 0, first.stderr);
      const kept = `${file}.before-restore`;
      assert.match(
        first.stdout,
        new RegExp(`^kept the old demo\\.env as ${kept.replace(/[.]/g, '\\.')}$`, 'm'),
      );
      assert.equal(readFileSync(kept, 'utf8'), oldest);
      assert.equal(statSync(kept).mode & 0o777, 0o600);
      assert.equal(demoEnvText(made), older);
      // A second restore keeps the first copy and takes the next name.
      const second = await runDemoAsync(['restore-env'], { ...made.extra, input: saved });
      assert.equal(second.status, 0, second.stderr);
      assert.match(second.stdout, /^kept the old demo\.env as \S+\/demo\.env\.before-restore\.2$/m);
      assert.equal(readFileSync(kept, 'utf8'), oldest);
      assert.equal(readFileSync(`${kept}.2`, 'utf8'), older);
      assert.equal(demoEnvText(made), saved);
      // The same note again changes nothing and keeps nothing more.
      const same = await runDemoAsync(['restore-env'], { ...made.extra, input: saved });
      assert.equal(same.status, 0, same.stderr);
      assert.match(same.stdout, /^done: demo\.env already holds this copy; nothing was changed$/m);
      assert.equal(existsSync(`${kept}.3`), false);
      // A refused note keeps nothing, so a kept file is always one that was replaced.
      const refused = await runDemoAsync(['restore-env'], { ...made.extra, input: UNRELATED });
      assert.notEqual(refused.status, 0);
      assert.equal(existsSync(`${kept}.3`), false);
    } finally {
      cleanup(made);
    }
  });

  test('before any install, a refused restore-env names setup --replace, not a step-7 note', async () => {
    const made = makeHome();
    try {
      seedRelease(made.home, 'rel-a');
      const result = await runDemoAsync(['restore-env'], {
        ...made.extra,
        DOCKER_NO_CONNECTOR: '1',
        input: UNRELATED,
      });
      assert.notEqual(result.status, 0);
      assert.match(stopLines(result.stderr)[0] ?? '', /^stop: refused: the input is not a usable demo\.env/);
      assert.match(nextLine(result.stderr), /prl-demo\.sh setup --replace, which writes new files/);
      assert.doesNotMatch(result.stderr, /step 7/);
    } finally {
      cleanup(made);
    }
  });

  test('restore-env waiting on its pipe holds no lock, so pause still works', async () => {
    const made = await prepared([['install', 'rel-a']]);
    const saved = demoEnvText(made);
    const child = spawn(vpsBash, [prlDemo, 'restore-env'], { cwd: repo, env: demoEnv(made.extra) });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    const closed = new Promise((resolve) => child.on('close', (status) => resolve(status)));
    try {
      // Either sign that restore-env is under way: its temp file, or a lock taken too early.
      const deadline = Date.now() + 5000;
      const started = () =>
        readdirSync(made.home).some((name) => name.startsWith('.restore') || name === '.lock');
      while (!started()) {
        if (Date.now() > deadline) throw new Error('restore-env never started');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const paused = await runDemoAsync(['pause'], made.extra);
      assert.equal(paused.status, 0, paused.stderr);
      assert.match(paused.stdout, /^done: connector stopped$/m);
      child.stdin.end(saved);
      assert.equal(await closed, 0);
      assert.match(stdout, /^done: demo\.env already holds this copy; nothing was changed$/m);
    } finally {
      child.kill('SIGKILL');
      cleanup(made);
    }
  });

  test('discard-database says what it removed, and a rerun removes the networks left behind', async () => {
    const volume = 'prl-unit_staging-postgres-data';
    const made = makeHome();
    try {
      seedRelease(made.home, 'rel-a');
      const extra = {
        ...made.extra,
        DOCKER_VOLUMES: volume,
        DOCKER_NETWORKS: 'net-default\nnet-edge',
        DOCKER_NO_CONNECTOR: '1',
      };
      const failed = await runDemoAsync(['discard-database'], {
        ...extra,
        DOCKER_FAIL_SUBSTR: 'network rm',
        input: `${volume}\n`,
      });
      assert.notEqual(failed.status, 0);
      assert.match(failed.stdout, new RegExp(`^removed volume ${volume}$`, 'm'));
      assert.deepEqual(stopLines(failed.stderr), ['stop: discard-database failed']);
      assert.doesNotMatch(failed.stderr, /nothing was removed/);
      assert.match(nextLine(failed.stderr), /the volume is gone, so run the same line again/);
      // The volume is gone now; the rerun still removes the networks, and says no volume went.
      resetCounters(made.record);
      const again = await runDemoAsync(['discard-database'], { ...extra, DOCKER_VOLUMES: '', input: '' });
      assert.equal(again.status, 0, again.stderr);
      const calls = record(made).split('\n').filter(Boolean).map(shellWords);
      const unlinked = calls.find((words) => words[1] === 'network' && words[2] === 'rm');
      assert.deepEqual(unlinked?.slice(1), ['network', 'rm', 'net-default', 'net-edge']);
      assert.match(again.stdout, /^removed the networks of project prl-unit$/m);
      assert.match(again.stdout, /^done: project prl-unit has no database volume; no volume was removed$/m);
      assert.doesNotMatch(again.stdout, /nothing was removed/);
    } finally {
      cleanup(made);
    }
  });
});
