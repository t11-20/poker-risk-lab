#!/usr/bin/env node
/**
 * Seven gates share these helpers, so each gate's busy-port sentence and Chrome command line are pinned
 * here: a shared change would otherwise alter every gate at once and show only when a port collides.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromePath } from './chrome-devtools.mjs';
import { ManagedServer, refuseOccupiedPort } from './gate-servers.mjs';
import { parseWorkflow } from './release-gate-coverage.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRATCH = mkdtempSync(join(tmpdir(), 'prl-gate-helpers-test-'));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));

async function listener() {
  const server = createNetServer((socket) => socket.destroy());
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { port: server.address().port, close: () => new Promise((done) => server.close(done)) };
}

async function freePort() {
  const { port, close } = await listener();
  await close();
  return port;
}

async function refuses(port) {
  const { connect } = await import('node:net');
  return new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      done(false);
    });
    socket.once('error', () => done(true));
  });
}

/** Origins and secrets the developer's shell may carry, which would point a gate somewhere else. */
function gateEnv(extra) {
  const env = { ...process.env, NO_COLOR: '1', ...extra };
  for (const name of Object.keys(env)) {
    if (name.startsWith('PRL_') && !(name in extra)) delete env[name];
  }
  return env;
}

function runGate(script, args, env = {}) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join('scripts', script), ...args], {
      cwd: REPO,
      env: gateEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    // Past check-contrast's fixed 120s readiness budget, so a gate that wrongly starts a server reaches
    // its own `finally` and stops it instead of being killed and orphaning it.
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error(`${script} ${args.join(' ')} ran past 180s:\n${output}`));
    }, 180_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      done({ code, output, pid: child.pid });
    });
  });
}

describe('refuseOccupiedPort', () => {
  it('resolves for a port nothing listens on', async () => {
    const port = await freePort();
    assert.equal(await refuseOccupiedPort(`http://127.0.0.1:${port}`, 'unused'), undefined);
  });

  it('refuses a bound port, names host and port, then gives the advice', async () => {
    const { port, close } = await listener();
    try {
      await assert.rejects(refuseOccupiedPort(`http://127.0.0.1:${port}/some/path`, 'Stop it.'), {
        message: `something is already listening on 127.0.0.1:${port}. Stop it.`,
      });
    } finally {
      await close();
    }
  });

  it('probes the host the URL names, brackets removed', async (t) => {
    const server = createNetServer((socket) => socket.destroy());
    const failure = await new Promise((done) => {
      server.once('error', (err) => done(err));
      server.listen(0, '::1', () => done(null));
    });
    if (failure !== null) {
      t.skip(`IPv6 loopback ::1 cannot be bound on this host (${failure.code ?? failure.message})`);
      return;
    }
    const { port } = server.address();
    try {
      await assert.rejects(refuseOccupiedPort(`http://[::1]:${port}`, 'x'), {
        message: `something is already listening on ::1:${port}. x`,
      });
    } finally {
      await new Promise((done) => server.close(done));
    }
  });
});

describe('refuseOccupiedPort, as each gate words it', () => {
  // A row per refused port: flags that point it at a listener, every earlier port free, and the gate's
  // sentence. `--ready-timeout 1` bounds a run that wrongly starts a server; check-contrast has no such flag.
  const KEYBOARD_REFUSAL =
    '--start drives a server this run started, so it will not score one it did not. Stop it, pass ' +
    'another --web, --api or --offline-web, or leave out --start to drive that server on purpose.';
  const ROWS = [
    {
      script: 'a11y-audit.mjs',
      args: (url) => ['--base-url', url, '--ready-timeout', '1'],
      advice:
        '--start audits a server this run started, so it will not score one it did not. Stop it, pass ' +
        'another --base-url/--api-url, or pass --no-start to audit that server on purpose.',
    },
    {
      script: 'age-gate-audit.mjs',
      args: (_url, port) => ['--port', String(port), '--ready-timeout', '1'],
      advice:
        'This harness starts the servers it measures, so it will not reuse one it did not configure. ' +
        'Stop it, or pass --port/--site-port.',
      needsBuild: true,
    },
    {
      script: 'ax-tree-audit.mjs',
      args: (url) => ['--start', '--base-url', url, '--ready-timeout', '1'],
      advice:
        'This run starts the server it audits there, so it will not score one it did not. Stop it, or ' +
        'pass another --base-url, --api-url, --offline-url, --proxied-url or --proxy-url.',
    },
    {
      script: 'check-contrast.mjs',
      args: (url) => ['--base-url', url],
      advice:
        'This gate starts the web app it measures, so it will not score one it did not. Stop it, pass ' +
        'another --base-url, or pass --no-start to measure that server on purpose.',
    },
    {
      script: 'csp-negative-control.mjs',
      args: (url) => ['--start', '--base-url', url, '--ready-timeout', '1'],
      advice:
        '--start tests a server this run started, so it will not score one it did not. Stop it, pass ' +
        'another --base-url/--api-url, or leave out --start to test that server on purpose.',
    },
    {
      script: 'keyboard-audit.mjs',
      args: (url) => ['--start', '--web', url, '--ready-timeout', '1'],
      advice: KEYBOARD_REFUSAL,
    },
    {
      // The offline web app is refused with the others, before any server starts.
      script: 'keyboard-audit.mjs',
      label: 'its offline web app port',
      args: (url) => ['--start', '--web', 'http://127.0.0.1:1', '--offline-web', url, '--ready-timeout', '1'],
      advice: KEYBOARD_REFUSAL,
    },
    {
      script: 'text-layout-audit.mjs',
      args: (url) => ['--start', '--base-url', url, '--ready-timeout', '1'],
      advice:
        '--start measures a web app this run started, so it will not score one it did not. Stop it, ' +
        'pass another --base-url, or leave out --start to measure that server on purpose.',
    },
  ];
  const built = existsSync(join(REPO, 'apps', 'web', '.next', 'BUILD_ID'));

  for (const row of ROWS) {
    const skip =
      row.needsBuild && !built
        ? `${row.script} reads apps/web/.next/BUILD_ID before it probes a port; run pnpm run build`
        : false;
    it(`${row.script} refuses ${row.label ?? 'with its own sentence'} and exits 1`, { skip }, async () => {
      const { port, close } = await listener();
      try {
        const run = await runGate(row.script, row.args(`http://127.0.0.1:${port}`, port));
        assert.ok(
          run.output.includes(`something is already listening on 127.0.0.1:${port}. ${row.advice}`),
          run.output,
        );
        assert.equal(run.code, 1, run.output);
      } finally {
        await close();
      }
    });
  }
});

describe('keyboard-audit.mjs owns the offline web port only when the run audits it', () => {
  // A `pnpm` that answers as the web app on $PORT, so a run gets past its own web start to the offline one.
  // Its own directory, because the CI-launch rows write a `pnpm` that exits 3 to theirs.
  const BIN = join(SCRATCH, 'fake-web-pnpm-bin');
  mkdirSync(BIN, { recursive: true });
  writeFileSync(
    join(BIN, 'pnpm'),
    `#!/bin/sh\nexec "${process.execPath}" -e "require('node:http').createServer((q, s) => ` +
      `s.end('<div class=prl-app></div>')).listen(Number(process.env.PORT), '127.0.0.1')"\n`,
  );
  chmodSync(join(BIN, 'pnpm'), 0o755);
  const fakePath = { PATH: `${BIN}:${process.env.PATH}` };

  /** Runs the gate against a CDP port that refuses every tab, so no run can go on to drive a browser. */
  async function keyboard(args) {
    const refusing = createHttpServer((_request, response) => response.writeHead(404).end());
    await new Promise((done) => refusing.listen(0, '127.0.0.1', done));
    const cdp = refusing.address().port;
    try {
      const run = await runGate(
        'keyboard-audit.mjs',
        ['--start', ...args, '--cdp-port', String(cdp), '--ready-timeout', '5'],
        fakePath,
      );
      return { ...run, reachedPages: run.output.includes(`could not open a Chrome tab on CDP port ${cdp}`) };
    } finally {
      await new Promise((done) => refusing.close(done));
    }
  }

  async function narrowed(narrowing) {
    const { port, close } = await listener();
    try {
      const web = `http://127.0.0.1:${await freePort()}`;
      const run = await keyboard(['--web', web, '--offline-web', `http://127.0.0.1:${port}`, ...narrowing]);
      // The run reached the page step, so the offline start site was passed, not skipped by a crash.
      assert.ok(run.reachedPages, run.output);
      assert.equal(run.output.includes(`already listening on 127.0.0.1:${port}`), false, run.output);
      assert.equal(run.output.includes('starting a web app with no API behind it'), false, run.output);
      assert.equal(run.code, 1, run.output);
    } finally {
      await close();
    }
  }

  async function refusedBeforeStarting(args, sentence) {
    const run = await keyboard(args);
    assert.ok(run.output.includes(sentence), run.output);
    assert.equal(run.output.includes('starting the'), false, run.output);
    assert.equal(run.code, 1, run.output);
  }

  it('leaves an occupied --offline-web alone for --journey replay-timeline', async () => {
    await narrowed(['--journey', 'replay-timeline']);
  });

  it('leaves an occupied --offline-web alone for --routes /lab', async () => {
    await narrowed(['--routes', '/lab']);
  });

  it('refuses --offline-web on the --web port before starting anything', async () => {
    const port = await freePort();
    await refusedBeforeStarting(
      ['--web', `http://localhost:${port}`, '--offline-web', `http://127.0.0.1:${port}`],
      `--web and --offline-web both name port ${port}`,
    );
  });

  it('refuses --api on the --offline-web port when it starts the API', async () => {
    const origin = `http://127.0.0.1:${await freePort()}`;
    const web = `http://127.0.0.1:${await freePort()}`;
    await refusedBeforeStarting(
      ['--with-api', '--web', web, '--api', origin, '--offline-web', origin],
      `--api and --offline-web both name port ${new URL(origin).port}`,
    );
  });

  it('leaves --api on the --offline-web port alone when it does not start the API', async () => {
    const origin = `http://127.0.0.1:${await freePort()}`;
    const web = `http://127.0.0.1:${await freePort()}`;
    const run = await keyboard(['--web', web, '--api', origin, '--offline-web', origin]);
    assert.ok(run.reachedPages, run.output);
    assert.equal(run.output.includes('both name port'), false, run.output);
    assert.equal(run.code, 1, run.output);
  });

  it('refuses a --routes that matches nothing before starting anything', async () => {
    await refusedBeforeStarting(
      ['--web', `http://127.0.0.1:${await freePort()}`, '--routes', '/no-such-page'],
      '--routes /no-such-page matched nothing',
    );
  });
});

describe('text-layout-audit.mjs refuses each gated server in its own words', () => {
  const ageGate =
    '--start measures a web app this run started, so it will not score one it did not. Stop it, ' +
    'pass another PRL_LAYOUT_AGE_GATE_ORIGIN, or leave out --start to measure that server on purpose.';
  const ageGateError =
    '--start measures a web app this run started, so it will not score one it did not. Stop it, ' +
    'pass another PRL_LAYOUT_AGE_GATE_ERROR_ORIGIN, or leave out --start to measure that server on purpose.';

  async function occupied(flag, advice, envName) {
    const { port, close } = await listener();
    const web = await freePort();
    const other = await freePort();
    try {
      const urls = {
        '--base-url': `http://127.0.0.1:${web}`,
        '--age-gate-url': `http://127.0.0.1:${other}`,
        '--age-gate-error-url': `http://127.0.0.1:${other}`,
      };
      urls[flag] = `http://127.0.0.1:${port}`;
      const run = await runGate('text-layout-audit.mjs', [
        '--start',
        '--base-url',
        urls['--base-url'],
        '--age-gate-url',
        urls['--age-gate-url'],
        '--age-gate-error-url',
        urls['--age-gate-error-url'],
        '--ready-timeout',
        '1',
      ]);
      assert.ok(
        run.output.includes(`something is already listening on 127.0.0.1:${port}. ${advice}`),
        run.output,
      );
      const otherAdvice = envName === 'PRL_LAYOUT_AGE_GATE_ORIGIN' ? ageGateError : ageGate;
      assert.equal(run.output.includes(otherAdvice), false, run.output);
      assert.equal(run.code, 1, run.output);
    } finally {
      await close();
    }
  }

  it('an occupied gated age check names PRL_LAYOUT_AGE_GATE_ORIGIN and exits 1', async () => {
    await occupied('--age-gate-url', ageGate, 'PRL_LAYOUT_AGE_GATE_ORIGIN');
  });

  it('an occupied misread setting names PRL_LAYOUT_AGE_GATE_ERROR_ORIGIN and exits 1', async () => {
    await occupied('--age-gate-error-url', ageGateError, 'PRL_LAYOUT_AGE_GATE_ERROR_ORIGIN');
  });
});

describe('chromePath', () => {
  const INSTALLED = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  const only =
    (...present) =>
    (path) =>
      present.includes(path);

  it('takes CHROME_PATH first when it exists', () => {
    const found = chromePath({ CHROME_PATH: '/opt/x/chrome' }, only('/opt/x/chrome', INSTALLED[0]));
    assert.equal(found, '/opt/x/chrome');
  });

  it('falls through a CHROME_PATH that does not exist, in the listed order', () => {
    assert.equal(chromePath({ CHROME_PATH: '/nope' }, only(INSTALLED[3], INSTALLED[2])), INSTALLED[2]);
    assert.equal(chromePath({}, only(...INSTALLED)), INSTALLED[0]);
    assert.equal(chromePath({ CHROME_PATH: '' }, only(INSTALLED[4])), INSTALLED[4]);
  });

  it('names CHROME_PATH and every candidate when none exists', () => {
    assert.throws(() => chromePath({ CHROME_PATH: '/nope' }, only()), {
      message: `no Chrome found. Set CHROME_PATH, or install one of:\n${['/nope', ...INSTALLED]
        .map((p) => `  ${p}`)
        .join('\n')}`,
    });
  });
});

describe('Chrome, as each gate launches it', () => {
  const LOG = join(SCRATCH, 'chrome-argv.jsonl');
  const FAKE = join(SCRATCH, 'fake-chrome');
  writeFileSync(
    FAKE,
    `#!${process.execPath}\n` +
      "require('node:fs').appendFileSync(process.env.PRL_FAKE_CHROME_LOG, " +
      "JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.exit(3);\n",
  );
  chmodSync(FAKE, 0o755);

  let site = null;
  const siteUrl = async () => {
    if (site === null) {
      // keyboard-audit refuses a landing page without the shell class, the others want any 200.
      const server = createHttpServer((_request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><html><body class="prl-app">stand-in</body></html>');
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', done));
      site = server;
    }
    return `http://127.0.0.1:${site.address().port}`;
  };
  after(() => site?.close());

  const COMMON = ['--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling'];
  // age-gate-audit launches Chrome only after two production servers answer; test:age-gate covers it.
  const ROWS = [
    {
      script: 'ax-tree-audit.mjs',
      args: (url) => ['--base-url', url, '--no-assertions'],
      port: () => 0,
      freshProfile: 'prl-ax-tree-audit-',
      flags: ['--window-size=1440,900'],
    },
    {
      script: 'check-contrast.mjs',
      args: (url) => ['--no-start', '--base-url', url],
      port: () => 0,
      freshProfile: 'prl-contrast-paint-',
      flags: ['--window-size=1440,900'],
    },
    {
      script: 'csp-negative-control.mjs',
      args: (url) => ['--base-url', url],
      port: () => 0,
      freshProfile: 'prl-csp-negative-control-',
      flags: ['--window-size=1440,900'],
    },
    {
      script: 'keyboard-audit.mjs',
      args: (url) => ['--web', url],
      port: () => 0,
      freshProfile: 'prl-keyboard-audit-',
      flags: ['--window-size=1440,900'],
    },
    {
      script: 'text-layout-audit.mjs',
      args: (url) => ['--base-url', url],
      port: () => 0,
      freshProfile: 'prl-text-layout-audit-',
      flags: ['--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1920,1200'],
    },
  ];

  for (const row of ROWS) {
    it(`${row.script} launches CHROME_PATH with its own flags, and reports the exit`, async () => {
      rmSync(LOG, { force: true });
      const run = await runGate(row.script, row.args(await siteUrl()), {
        CHROME_PATH: FAKE,
        PRL_FAKE_CHROME_LOG: LOG,
      });
      const port = row.port(run.pid);
      const launches = readFileSync(LOG, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(launches.length, 1, `Chrome was launched ${launches.length} times`);
      const [argv] = launches;
      const profileFlag = argv.find((arg) => arg.startsWith('--user-data-dir='));
      const profile = profileFlag?.slice('--user-data-dir='.length);
      const before =
        port === 0 ? `wrote ${join(profile, 'DevToolsActivePort')}` : `opened a debugging port on ${port}`;
      assert.ok(run.output.includes(`Chrome exited (code 3, signal null) before it ${before}`), run.output);
      assert.equal(run.code, 1, run.output);

      if (row.freshProfile !== undefined) {
        assert.ok(profile?.startsWith(join(tmpdir(), row.freshProfile)), `profile ${profile}`);
        assert.equal(existsSync(profile), false, `the fresh profile ${profile} was left behind`);
      } else {
        assert.equal(profile, row.profile);
      }
      assert.deepEqual(argv, [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
        ...COMMON,
        ...row.flags,
        'about:blank',
      ]);
    });
  }

  it('text-layout-audit.mjs without --start skips the gated servers and still launches Chrome', async () => {
    rmSync(LOG, { force: true });
    const run = await runGate('text-layout-audit.mjs', ['--base-url', await siteUrl()], {
      CHROME_PATH: FAKE,
      PRL_FAKE_CHROME_LOG: LOG,
    });
    assert.match(
      run.output,
      /not measured: gated \/age-check \(question, refused, error\) and control age-gate-overlap/u,
    );
    assert.match(
      run.output,
      /neither PRL_LAYOUT_AGE_GATE_ORIGIN nor PRL_LAYOUT_AGE_GATE_ERROR_ORIGIN is set/u,
    );
    assert.match(run.output, /--start was not passed/u);
    assert.equal(readFileSync(LOG, 'utf8').trim().split('\n').length, 1);
    assert.equal(run.code, 1, run.output);
  });

  it('text-layout-audit.mjs without --start still requires an origin the caller named', async () => {
    rmSync(LOG, { force: true });
    const run = await runGate('text-layout-audit.mjs', ['--base-url', await siteUrl()], {
      CHROME_PATH: FAKE,
      PRL_FAKE_CHROME_LOG: LOG,
      PRL_LAYOUT_AGE_GATE_ORIGIN: 'http://127.0.0.1:1',
    });
    assert.match(run.output, /http:\/\/127\.0\.0\.1:1 is not serving the gated age check/u);
    assert.match(run.output, /gated \/age-check \(error\)/u);
    assert.equal(existsSync(LOG), false, 'Chrome launched even though the named origin was down');
    assert.equal(run.code, 1, run.output);
  });
});

describe('ManagedServer', () => {
  const FIXTURE = join(SCRATCH, 'fixture-server.mjs');
  writeFileSync(
    FIXTURE,
    "import { spawn } from 'node:child_process';\n" +
      'const [port] = process.argv.slice(2);\n' +
      "console.log('fixture-booting', process.env.PRL_FIXTURE_MARK);\n" +
      // pnpm forwards SIGTERM to its child, so the child ignores it and only a signal to the whole
      // process group reaches the listener, as with `next start` under `pnpm --filter`.
      "process.on('SIGTERM', () => {});\n" +
      // Any status counts as ready, so a 503 must too.
      "const serve = \"require('node:http').createServer((_q, r) => { r.statusCode = 503; r.end(); })" +
      ".listen(Number(process.argv[1]), '127.0.0.1')\";\n" +
      "const listener = spawn(process.execPath, ['-e', serve, port], { stdio: 'inherit' });\n" +
      "listener.on('exit', () => process.exit(0));\n",
  );

  it('is ready on any HTTP answer, runs in the repo with the env merged, and stops the group', async () => {
    const port = await freePort();
    const server = new ManagedServer(
      'fixture',
      ['exec', 'node', FIXTURE, String(port)],
      `http://127.0.0.1:${port}/`,
      {
        PRL_FIXTURE_MARK: 'merged',
      },
    );
    server.start();
    try {
      await server.waitUntilReady(30);
      assert.match(server.output.join(''), /fixture-booting merged/);
    } finally {
      server.stop();
    }
    try {
      for (let i = 0; i < 50 && !(await refuses(port)); i += 1) await delay(100);
      assert.ok(await refuses(port), 'the fixture server was still listening after stop()');
    } finally {
      // A stop() that missed the group would otherwise leave the listener running past the test.
      try {
        process.kill(-server.child.pid, 'SIGKILL');
      } catch {
        // ESRCH: the group is already gone, which is the passing case.
      }
    }
  });

  it('reports an exit before ready with the label and what the child printed', async () => {
    const server = new ManagedServer(
      'doomed',
      ['exec', 'node', '-e', 'console.log("doomed-output"); process.exit(7)'],
      `http://127.0.0.1:${await freePort()}/`,
      {},
    );
    server.start();
    try {
      await assert.rejects(
        server.waitUntilReady(30),
        /^Error: doomed exited \(7\) before it was ready:\n[\s\S]*doomed-output/,
      );
    } finally {
      server.stop();
    }
  });

  it('names the URL and the budget when nothing answers in time', async () => {
    const url = `http://127.0.0.1:${await freePort()}/`;
    const server = new ManagedServer(
      'silent',
      ['exec', 'node', '-e', 'setTimeout(() => {}, 60_000)'],
      url,
      {},
    );
    server.start();
    try {
      await assert.rejects(server.waitUntilReady(1), {
        message: new RegExp(`^silent was not ready at ${url} within 1s:\\n`),
      });
    } finally {
      server.stop();
    }
    for (let i = 0; i < 50 && server.exited === null; i += 1) await delay(100);
    assert.notEqual(server.exited, null, 'stop() did not end the child');
  });

  it('stop() is silent before start and after the child has gone', async () => {
    const lines = [];
    const log = console.log;
    console.log = (...args) => lines.push(args.join(' '));
    try {
      const never = new ManagedServer('never', ['--version'], 'http://127.0.0.1:1/', {});
      never.stop();
      const gone = new ManagedServer('gone', ['--version'], 'http://127.0.0.1:1/', {});
      gone.start();
      for (let i = 0; i < 100 && gone.exited === null; i += 1) await delay(100);
      gone.stop();
    } finally {
      console.log = log;
    }
    assert.deepEqual(lines, []);
  });
});

describe('one copy of each helper', () => {
  const GATES = [
    'a11y-audit.mjs',
    'age-gate-audit.mjs',
    'ax-tree-audit.mjs',
    'check-contrast.mjs',
    'csp-negative-control.mjs',
    'keyboard-audit.mjs',
    'text-layout-audit.mjs',
  ];
  const LOCAL_COPY =
    /^(?:async )?(?:function|class|const) (?:ManagedServer|refuseOccupiedPort|chromePath|CHROME_CANDIDATES)\b/m;

  it('no gate defines its own, and every gate imports the shared one', () => {
    const read = GATES.map((script) => [script, readFileSync(join(REPO, 'scripts', script), 'utf8')]);
    assert.equal(read.length, 7);
    for (const [script, source] of read) {
      assert.doesNotMatch(source, LOCAL_COPY, `${script} carries its own copy`);
      assert.match(
        source,
        /^import \{ ManagedServer, refuseOccupiedPort \} from '\.\/gate-servers\.mjs';$/m,
        script,
      );
      assert.doesNotMatch(source, /--remote-debugging-port/, `${script} launches Chrome itself`);
    }
  });
});

// The a11y job once forced NODE_ENV=production on the API it started, which `loadConfig` refuses without
// secrets that job does not set, so the job exited 78 on every run (fix f5c41437).
const indentOf = (line) => /^ */u.exec(line)[0].length;

/** The `KEY: value` mapping under the `env:` line at `at`, through blank lines and comments. */
function envMapping(lines, at) {
  const indent = indentOf(lines[at]);
  const env = {};
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '' || /^\s*#/u.test(line)) continue;
    if (indentOf(line) <= indent) break;
    const pair = /^ *([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/u.exec(line);
    assert.ok(
      pair !== null && indentOf(line) === indent + 2,
      `cannot read this env line, so it cannot vouch for it: ${line}`,
    );
    const quoted = /^(['"])(.*?)\1\s*(?:#.*)?$/u.exec(pair[2]);
    assert.ok(quoted !== null || !/^[[{|>&*!]/u.test(pair[2]), `cannot read this env value: ${line}`);
    env[pair[1]] = quoted === null ? pair[2].replace(/\s+#.*$/u, '') : quoted[2];
  }
  return env;
}

/** The `env:` block opener at exactly `indent` among `lines`, refusing one this cannot read. */
function envOpener(lines, indent) {
  const openers = lines.flatMap((line, i) => (new RegExp(`^ {${indent}}env:`, 'u').test(line) ? [i] : []));
  assert.ok(openers.length <= 1, `more than one env: at indent ${indent}, which YAML does not allow`);
  const at = openers[0] ?? -1;
  assert.ok(at < 0 || /^ *env:\s*(?:#.*)?$/u.test(lines[at]), `cannot read this env: ${lines[at]}`);
  return at;
}

// Any other action may export env through the runner, which this reader cannot see.
const ACTIONS_BEFORE_A_GATE = new Set(['actions/checkout', 'actions/setup-node']);

/**
 * Layers `next` onto `env` as Actions does, resolving `${{ env.X }}` against the layers below. Any other
 * expression stays literal and its key is recorded in `unresolved`, which refuses it only if the API reads it.
 */
function layer(env, next, unresolved) {
  const merged = { ...env };
  const below = new Map(unresolved);
  for (const [key, value] of Object.entries(next)) {
    unresolved.delete(key);
    merged[key] = value.replace(/\$\{\{\s*([^}]*?)\s*\}\}/gu, (whole, expression) => {
      const name = /^env\.([A-Za-z_][A-Za-z0-9_]*)$/u.exec(expression)?.[1];
      if (name !== undefined && name in env && !below.has(name)) return env[name];
      unresolved.set(key, below.get(name) ?? whole);
      return whole;
    });
  }
  return merged;
}

/** Leading `NAME=value` words of a shell command, and the words after them. */
function assignments(command) {
  const words = command.trim().split(/\s+/u);
  const env = {};
  while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[0])) {
    const [name, ...value] = words.shift().split('=');
    env[name] = value.join('=').replace(/^(['"])(.*)\1$/u, '$2');
  }
  return { env, words };
}

/** What a step running `pnpm run <script>` hands the script: its environment and its argv. */
function launchOf(
  workflow,
  jobId,
  script,
  workflowText = readFileSync(join(REPO, '.github', 'workflows', workflow), 'utf8'),
) {
  // Top-level keys may come in any order, so `env:` after `jobs:` applies as surely as before it.
  const lines = workflowText.split('\n');
  const job = parseWorkflow(workflowText).get(jobId);
  assert.ok(job !== undefined, `${workflow} has no \`${jobId}\` job`);
  // A key this cannot read, quoted or merged in, could be an `env:` the openers below never see.
  const steps = job.body.findIndex((line) => /^ {4}steps:/u.test(line));
  const keyed = [
    ...lines.filter((line) => indentOf(line) === 0),
    ...job.body.filter((line) => indentOf(line) === 4),
    ...job.body.slice(steps + 1).filter((line) => [6, 8].includes(indentOf(line))),
  ];
  for (const line of keyed.filter((text) => text.trim() !== '' && !text.trim().startsWith('#'))) {
    assert.match(line, /^ *(?:- )?[A-Za-z][\w-]*:/u, `cannot read this line of ${workflow}: ${line}`);
  }
  const topEnv = envOpener(lines, 0);
  const jobEnv = envOpener(job.body, 4);
  // A step's first key may sit on its `- ` line; written two spaces in, it reads as the keys below it.
  const body = job.body.map((line) => line.replace(/^( {6})- /u, '$1  '));
  const run = body.findIndex((line) => new RegExp(`^ {8}run: .*pnpm run ${script}( |$)`, 'u').test(line));
  assert.ok(run >= 0, `the \`${jobId}\` job no longer runs \`pnpm run ${script}\` on one line`);
  let stepAt = run;
  while (stepAt > 0 && !/^ {6}- /u.test(job.body[stepAt])) stepAt -= 1;
  const stepEnd = job.body.findIndex((line, i) => i > run && /^ {6}- /u.test(line));
  const step = body.slice(stepAt, stepEnd < 0 ? undefined : stepEnd);
  const stepEnv = envOpener(step, 8);

  for (const line of body.slice(0, stepAt).filter((text) => /^ {8}uses:/u.test(text))) {
    const action = /^ {8}uses:\s*['"]?([^@'"\s#]+)/u.exec(line)?.[1] ?? 'an action it cannot name';
    assert.ok(
      ACTIONS_BEFORE_A_GATE.has(action),
      `${jobId} runs ${action} before ${script}, which may export env this cannot read`,
    );
  }

  // `$GITHUB_ENV` writes land in every later step; only the browser path, which no API reads, passes.
  for (const line of job.body.filter((text) => text.includes('GITHUB_ENV'))) {
    assert.match(
      line,
      /^\s*echo "CHROME_PATH=[^"]*" >> "\$GITHUB_ENV"$/u,
      `${jobId} sets an env this cannot read`,
    );
  }

  const command = assignments(job.body[run].replace(/^ {8}run: /u, ''));
  assert.deepEqual(command.words.slice(0, 3), ['pnpm', 'run', script]);
  const stepArgs = command.words.slice(3).filter((word) => word !== '--');

  const scripts = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).scripts;
  const definition = assignments(scripts[script]);
  assert.equal(definition.words[0], 'node', `${script} no longer runs node directly`);
  const nodeFlags = definition.words
    .slice(1)
    .filter((word) => word.startsWith('--') && word.endsWith('.env'));
  const [entry, ...scriptArgs] = definition.words.slice(1 + nodeFlags.length);
  // CI has no `.env`, so `--env-file-if-exists` adds nothing there and is dropped here.
  assert.ok(
    nodeFlags.every((flag) => flag === '--env-file-if-exists=.env'),
    `${script}: ${nodeFlags}`,
  );

  const unresolved = new Map();
  let env = layer({}, topEnv < 0 ? {} : envMapping(lines, topEnv), unresolved);
  env = layer(env, jobEnv < 0 ? {} : envMapping(job.body, jobEnv), unresolved);
  env = layer(env, stepEnv < 0 ? {} : envMapping(step, stepEnv), unresolved);
  env = layer(env, command.env, unresolved);
  env = layer(env, definition.env, unresolved);
  return { env, entry, args: [...scriptArgs, ...stepArgs], unresolved };
}

describe('layering workflow env as Actions does', () => {
  // Builds `${{ … }}` without writing it in a plain string, which lint reads as a slipped template.
  const x = (inner) => `$\{{ ${inner} }}`;

  it('resolves env. against the layers below and marks every other expression, through indirection', () => {
    const unresolved = new Map();
    let env = layer({}, { MODE: x('vars.MODE'), PORT: '3001' }, unresolved);
    env = layer(env, { NODE_ENV: x('env.MODE'), HOST: x('env.PORT'), SHA: x('github.sha') }, unresolved);
    assert.deepEqual(env.HOST, '3001');
    assert.deepEqual(Object.fromEntries(unresolved), {
      MODE: x('vars.MODE'),
      NODE_ENV: x('vars.MODE'),
      SHA: x('github.sha'),
    });
    // A layer sees only the layers below it, so MODE set beside NODE_ENV does not resolve it.
    layer(env, { MODE: 'production', NODE_ENV: x('env.MODE'), MISSING: x('env.NOWHERE') }, unresolved);
    assert.deepEqual(Object.fromEntries(unresolved), {
      NODE_ENV: x('vars.MODE'),
      SHA: x('github.sha'),
      MISSING: x('env.NOWHERE'),
    });
  });
});

/** The env keys `load` reads off `env`, by any of the ways an object can be asked for a key. */
function readsOf(load, env) {
  const read = new Set();
  const watched = new Proxy(env, {
    get: (target, key) => {
      read.add(key);
      return target[key];
    },
    has: (target, key) => {
      read.add(key);
      return key in target;
    },
    getOwnPropertyDescriptor: (target, key) => {
      read.add(key);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    ownKeys: () => assert.fail('loadConfig enumerates its env, so every key would need a value'),
  });
  let refusal = null;
  try {
    load(watched);
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    refusal = error;
  }
  return { read, refusal };
}

const report = (word) => (['--out', '--json'].includes(word) ? word : null);
const PORTS = {
  'test:a11y': (u) => ['--base-url', u[0], '--api-url', u[1]],
  'test:ax': (u) =>
    ['--base-url', u[0], '--api-url', u[1], '--offline-url', u[2], '--proxied-url', u[3]].concat([
      '--proxy-url',
      u[4],
    ]),
  'test:keyboard': (u) => ['--web', u[0], '--api', u[1], '--offline-web', u[2]],
};

/** Runs `script` as the `job` step in `workflowText` would, and asserts loadConfig accepts the API it starts. */
async function startsAnAcceptedApi(workflow, job, script, workflowText) {
  const tag = `${workflow}-${job}-${script.replace(':', '-')}`;
  const LOG = join(SCRATCH, `pnpm-launches-${tag}.jsonl`);
  const BIN = join(SCRATCH, 'fake-pnpm-bin');
  mkdirSync(BIN, { recursive: true });
  writeFileSync(
    join(BIN, 'pnpm'),
    `#!${process.execPath}\n` +
      "require('node:fs').appendFileSync(process.env.PRL_FAKE_PNPM_LOG, " +
      "JSON.stringify({ argv: process.argv.slice(2), env: process.env }) + '\\n');\nprocess.exit(3);\n",
  );
  chmodSync(join(BIN, 'pnpm'), 0o755);

  const launch = launchOf(workflow, job, script, workflowText);
  assert.ok('DATABASE_URL' in launch.env, `read no DATABASE_URL for ${script}: ${Object.keys(launch.env)}`);
  assert.ok(launch.args.includes('--with-api'), `${script} in ${job} no longer starts an API`);
  // Reports go to the scratch directory rather than the checkout.
  const args = launch.args.map((word, i) =>
    report(launch.args[i - 1]) === null ? word : join(SCRATCH, `${tag}-${word}`),
  );

  rmSync(LOG, { force: true });
  const urls = [];
  for (let i = 0; i < 5; i += 1) urls.push(`http://127.0.0.1:${await freePort()}`);
  const child = spawn(
    process.execPath,
    // No short ready timeout: the fake pnpm exits at once, and a 1 s deadline only adds a loaded-machine flake.
    [launch.entry, ...PORTS[script](urls), ...args],
    {
      cwd: REPO,
      env: { ...launch.env, PATH: `${BIN}:${process.env.PATH}`, NO_COLOR: '1', PRL_FAKE_PNPM_LOG: LOG },
      stdio: 'ignore',
    },
  );
  await new Promise((done) => child.on('exit', done));

  const launches = existsSync(LOG) ? readFileSync(LOG, 'utf8').trim().split('\n').map(JSON.parse) : [];
  const api = launches.find(({ argv }) => argv.join(' ') === '--filter @prl/api start');
  assert.ok(api !== undefined, `no API launch among ${JSON.stringify(launches.map((l) => l.argv))}`);
  const { loadConfig } = await import('../apps/api/src/config.ts');
  const { read, refusal } = readsOf(loadConfig, api.env);
  assert.ok(read.has('NODE_ENV') && read.has('DATABASE_URL'), `saw loadConfig read only ${[...read]}`);
  // CI fills these at run time; this cannot, so one the API reads cannot be vouched for.
  for (const [key, expression] of launch.unresolved) {
    assert.ok(
      !read.has(key) && key !== 'NODE_ENV',
      `cannot evaluate ${expression} in ${key}, which the API reads, so cannot vouch for it`,
    );
  }
  for (const key of read) {
    assert.ok(!String(api.env[key] ?? '').includes('${{'), `the API reads ${key} as ${api.env[key]}`);
  }
  assert.equal(refusal, null, String(refusal?.stack));
}

const GATE_STEPS = [
  { workflow: 'ci.yml', job: 'a11y', script: 'test:a11y' },
  { workflow: 'ci.yml', job: 'ax-tree', script: 'test:ax' },
  { workflow: 'ci.yml', job: 'ax-tree', script: 'test:keyboard' },
  { workflow: 'release.yml', job: 'browser-gates', script: 'test:a11y' },
  { workflow: 'release.yml', job: 'browser-gates', script: 'test:ax' },
  { workflow: 'release.yml', job: 'browser-gates', script: 'test:keyboard' },
];

describe('each gate that starts an API in CI, in the environment of the workflow step that runs it', () => {
  for (const { workflow, job, script } of GATE_STEPS) {
    it(`${script} in the ${workflow} ${job} job starts an API that loadConfig accepts`, () =>
      startsAnAcceptedApi(workflow, job, script));
  }
});

describe('reading which env keys loadConfig asks for', () => {
  it('records a key asked for by get, in, hasOwn or its descriptor, and refuses enumeration', () => {
    const env = { HOST: '127.0.0.1' };
    for (const [how, load] of Object.entries({
      get: (e) => e.HOST,
      in: (e) => 'HOST' in e,
      hasOwn: (e) => Object.hasOwn(e, 'HOST'),
      descriptor: (e) => Object.getOwnPropertyDescriptor(e, 'HOST')?.value,
      'Reflect.has': (e) => Reflect.has(e, 'HOST'),
    })) {
      assert.deepEqual([...readsOf(load, env).read], ['HOST'], how);
    }
    for (const load of [(e) => Object.keys(e), (e) => ({ ...e }), (e) => JSON.stringify(e)]) {
      assert.throws(() => readsOf(load, env), /enumerates its env/u);
    }
  });
});

// Builds `${{ … }}` without writing it in a plain string, which lint reads as a slipped template.
const expr = (inner) => `$\{{ ${inner} }}`;
const A11Y_DB = '      DATABASE_URL_ADMIN: postgres://postgres:postgres@127.0.0.1:5432/poker_risk_lab_a11y\n';
const AX_DB = '      DATABASE_URL_ADMIN: postgres://postgres:postgres@127.0.0.1:5432/poker_risk_lab_ax\n';
const RELEASE_DB =
  '      DATABASE_URL_ADMIN: postgres://postgres:postgres@127.0.0.1:5432/poker_risk_lab_browser\n';
const TOP = "  NPM_CONFIG_UPDATE_NOTIFIER: 'false'\n";
const A11Y_STEP = '      - name: Accessibility audit\n';
const KEYBOARD_RUN = '        run: pnpm run test:keyboard -- --json keyboard-report.json\n';
const A11Y = ['ci.yml', 'a11y', 'test:a11y'];
const AX = ['ci.yml', 'ax-tree', 'test:ax'];
const RELEASE_A11Y = ['release.yml', 'browser-gates', 'test:a11y'];
const REFUSED = /Refusing to start/u;

// The reviewers' mutations of the workflows, each of which once reached a green check, and each refusal.
const MUTANTS = {
  'NODE_ENV after a blank line in the job env': [
    A11Y,
    [A11Y_DB, `${A11Y_DB}\n      # Server mode\n      NODE_ENV: production\n`],
    REFUSED,
  ],
  'NODE_ENV in the step env': [
    A11Y,
    [A11Y_STEP, `${A11Y_STEP}        env:\n          NODE_ENV: production\n`],
    REFUSED,
  ],
  'a step env opener with a comment': [
    A11Y,
    [A11Y_STEP, `${A11Y_STEP}        env: # server mode\n          NODE_ENV: production\n`],
    REFUSED,
  ],
  'a flow-style step env': [
    A11Y,
    [A11Y_STEP, `${A11Y_STEP}        env: { NODE_ENV: production }\n`],
    /cannot read this env:/u,
  ],
  'a job env value with a trailing comment': [
    A11Y,
    [A11Y_DB, `${A11Y_DB}      NODE_ENV: production # server mode\n`],
    REFUSED,
  ],
  'NODE_ENV after a blank line in the ax-tree job env': [
    AX,
    [AX_DB, `${AX_DB}\n      NODE_ENV: production\n`],
    REFUSED,
  ],
  'NODE_ENV from env. in the keyboard step': [
    ['ci.yml', 'ax-tree', 'test:keyboard'],
    [KEYBOARD_RUN, `        env:\n          NODE_ENV: ${expr('env.PRL_MODE')}\n${KEYBOARD_RUN}`],
    REFUSED,
    [AX_DB, `${AX_DB}      PRL_MODE: production\n`],
  ],
  'NODE_ENV in the workflow env after a blank line': [
    A11Y,
    [TOP, `${TOP}\n  NODE_ENV: production\n`],
    REFUSED,
  ],
  'NODE_ENV in the workflow env': [A11Y, [TOP, `${TOP}  NODE_ENV: production\n`], REFUSED],
  'the workflow env moved after jobs:': [
    A11Y,
    ['\nenv:\n  # corepack', '\nx-unused:\n  # corepack'],
    REFUSED,
    [/\n$/u, '\n\nenv:\n  NODE_ENV: production\n'],
  ],
  'a second workflow env at the end of the file': [
    A11Y,
    [/\n$/u, '\n\nenv:\n  NODE_ENV: production\n'],
    /more than one env:/u,
  ],
  'NODE_ENV prefixed on the run line': [
    AX,
    [
      '        run: pnpm run test:ax -- --json',
      '        run: NODE_ENV=production pnpm run test:ax -- --json',
    ],
    REFUSED,
  ],
  'NODE_ENV written to GITHUB_ENV': [
    AX,
    [
      '          done\n          echo "no Chrome on this runner image, so the accessibility TREE',
      '            echo "NODE_ENV=production" >> "$GITHUB_ENV"\n          done\n' +
        '          echo "no Chrome on this runner image, so the accessibility TREE',
    ],
    /ax-tree sets an env this cannot read/u,
  ],
  'NODE_ENV after a blank line in the release job env': [
    RELEASE_A11Y,
    [RELEASE_DB, `${RELEASE_DB}\n      NODE_ENV: production\n`],
    REFUSED,
  ],
  'a quoted NODE_ENV in the release keyboard step': [
    ['release.yml', 'browser-gates', 'test:keyboard'],
    [KEYBOARD_RUN, `        env:\n          NODE_ENV: 'production' # quoted\n${KEYBOARD_RUN}`],
    REFUSED,
  ],
  'NODE_ENV from vars in the job env': [
    A11Y,
    [A11Y_DB, `${A11Y_DB}      NODE_ENV: ${expr('vars.MODE')}\n`],
    /cannot evaluate .* in NODE_ENV/u,
  ],
  'NODE_ENV from vars in the step env': [
    A11Y,
    [A11Y_STEP, `${A11Y_STEP}        env:\n          NODE_ENV: ${expr('vars.MODE')}\n`],
    /cannot evaluate .* in NODE_ENV/u,
  ],
  'NODE_ENV from vars in the workflow env': [
    A11Y,
    [TOP, `${TOP}  NODE_ENV: ${expr('vars.MODE')}\n`],
    /cannot evaluate .* in NODE_ENV/u,
  ],
  'NODE_ENV through env. from vars': [
    A11Y,
    [TOP, `${TOP}  MODE: ${expr('vars.MODE')}\n`],
    /cannot evaluate .*vars\.MODE.* in NODE_ENV/u,
    [A11Y_DB, `${A11Y_DB}      NODE_ENV: ${expr('env.MODE')}\n`],
  ],
  'DATABASE_URL from a secret in the step env': [
    A11Y,
    [A11Y_STEP, `${A11Y_STEP}        env:\n          DATABASE_URL: ${expr('secrets.DATABASE_URL')}\n`],
    /cannot evaluate .* in DATABASE_URL/u,
  ],
  'SESSION_COOKIE_SECRET from a secret in the release job env': [
    RELEASE_A11Y,
    [RELEASE_DB, `${RELEASE_DB}      SESSION_COOKIE_SECRET: ${expr('secrets.SESSION')}\n`],
    /cannot evaluate .* in SESSION_COOKIE_SECRET/u,
  ],
  'a step env on the dash line': [
    A11Y,
    [A11Y_STEP, '      - env:\n          NODE_ENV: production\n        name: Accessibility audit\n'],
    REFUSED,
  ],
  'NODE_ENV exported by an action before the gate': [
    A11Y,
    [
      A11Y_STEP,
      `      - uses: actions/github-script@60a0d83039c74a4aee543508d2ffcb1c3799cdea # v7.0.1\n        with:\n          script: core.exportVariable('NODE_ENV', 'production')\n\n${A11Y_STEP}`,
    ],
    /a11y runs actions\/github-script before test:a11y, which may export env/u,
  ],
  'a quoted workflow env opener': [
    A11Y,
    ['\nenv:\n  # corepack', '\n"env":\n  NODE_ENV: production\n  # corepack'],
    /cannot read this line/u,
  ],
  'a quoted job env opener': [
    A11Y,
    [A11Y_DB, `${A11Y_DB}    "env":\n      NODE_ENV: production\n`],
    /cannot read this line/u,
  ],
  'an action named on the line after uses:': [
    A11Y,
    [
      A11Y_STEP,
      `      - uses:\n          actions/github-script@60a0d83039c74a4aee543508d2ffcb1c3799cdea\n        with:\n          script: core.exportVariable('NODE_ENV', 'production')\n\n${A11Y_STEP}`,
    ],
    /a11y runs an action it cannot name before test:a11y/u,
  ],
  'a flow-style step before the gate': [
    A11Y,
    [
      A11Y_STEP,
      `      - { uses: actions/github-script@60a0d83039c74a4aee543508d2ffcb1c3799cdea, with: { script: x } }\n${A11Y_STEP}`,
    ],
    /cannot read this line of ci\.yml/u,
  ],
};

// Each of these leaves the API's environment as it was, and must still pass.
const UNCHANGED = {
  'github.sha in the job env': [A11Y, [A11Y_DB, `${A11Y_DB}      PRL_BUILD_SHA: ${expr('github.sha')}\n`]],
  'a secret the API does not read, in the step env': [
    A11Y,
    [A11Y_STEP, `${A11Y_STEP}        env:\n          GH_TOKEN: ${expr('secrets.GITHUB_TOKEN')}\n`],
  ],
  'vars in the workflow env': [A11Y, [TOP, `${TOP}  TURBO_TEAM: ${expr('vars.TURBO_TEAM')}\n`]],
  'github.sha in the release job env': [
    RELEASE_A11Y,
    [RELEASE_DB, `${RELEASE_DB}      PRL_BUILD_SHA: ${expr('github.sha')}\n`],
  ],
  'a job comment naming GITHUB_ENV': [
    A11Y,
    [A11Y_STEP, `      # Nothing here writes to $GITHUB_ENV, so every step sees the job env.\n${A11Y_STEP}`],
  ],
  'a step comment naming GITHUB_ENV': [
    A11Y,
    [A11Y_STEP, `${A11Y_STEP}        # no step above writes $GITHUB_ENV\n`],
  ],
  'a step before the gate with run on its dash line': [
    A11Y,
    [A11Y_STEP, `      - run: echo first\n        name: Say first\n\n${A11Y_STEP}`],
  ],
};

/** `workflow`'s text with each `[old, new]` applied, each old found exactly once. */
function mutated(workflow, edits) {
  let text = readFileSync(join(REPO, '.github', 'workflows', workflow), 'utf8');
  for (const [old, replacement] of edits) {
    if (typeof old === 'string') {
      assert.equal(text.split(old).length, 2, `${workflow} no longer holds ${JSON.stringify(old)} once`);
    }
    text = text.replace(old, replacement);
  }
  return text;
}

/** What the gate's check says about a mutated workflow: `accepted`, or the message it refused with. */
async function said([workflow, job, script], edits) {
  try {
    await startsAnAcceptedApi(workflow, job, script, mutated(workflow, edits));
    return 'accepted';
  } catch (error) {
    return String(error?.message);
  }
}

describe('the workflow env reader, against every mutation reviewers made of the workflows', () => {
  it('refuses each one, saying why', async () => {
    assert.equal(Object.keys(MUTANTS).length, 27);
    const wrong = [];
    for (const [name, [step, edit, reason, ...more]] of Object.entries(MUTANTS)) {
      const verdict = await said(step, [edit, ...more]);
      if (!reason.test(verdict)) wrong.push(`${name}: ${verdict.split('\n')[0]}`);
    }
    assert.deepEqual(wrong, []);
  });

  it('accepts each edit that leaves the API environment as it was', async () => {
    assert.equal(Object.keys(UNCHANGED).length, 7);
    const wrong = [];
    for (const [name, [step, edit]] of Object.entries(UNCHANGED)) {
      const verdict = await said(step, [edit]);
      if (verdict !== 'accepted') wrong.push(`${name}: ${verdict.split('\n')[0]}`);
    }
    assert.deepEqual(wrong, []);
  });
});
