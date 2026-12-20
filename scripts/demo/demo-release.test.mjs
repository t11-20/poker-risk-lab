import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { RELEASE_RECORD_PATHS } from '../staging.mjs';
import { demoRelease, here, nextLine, repo, stopLines, writeExecutable } from './demo-test-harness.mjs';

const FIXED_TIME = '20261220T000000Z';
// The line the owner copies.
const PRINTED = 'bash ~/prl-demo/prl-demo.sh';

function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function releaseRepo(withNotice = true) {
  const work = mkdtempSync(path.join(tmpdir(), 'prl-relrepo-'));
  const files = {
    'docker-compose.staging.yml': 'services: {}\n',
    'deploy/staging/nginx.conf': 'events {}\n',
    'apps/api/scripts/migrate.mjs': 'process.exit(0);\n',
    'apps/api/src/migration-files.ts': 'export {};\n',
    'db/roles/0001_privilege_roles.sql': '-- roles\n',
    'db/migrations/0001_initial.sql': '-- fixture\n',
    'deploy/demo/demo.yaml': 'services: {}\n',
    'scripts/demo/make-demo-nginx.mjs': '// fixture\n',
    'scripts/demo/scram-roles.mjs': '// fixture\n',
    'apps/web/src/notice.txt': withNotice
      ? 'Read this first\nIt is written for adults. It does not ask your age.\n'
      : 'Hello\n',
  };
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(work, name)), { recursive: true });
    writeFileSync(path.join(work, name), body);
  }
  cpSync(demoRelease, path.join(work, 'scripts/demo/demo-release.sh'));
  cpSync(path.join(here, 'prl-demo.sh'), path.join(work, 'scripts/demo/prl-demo.sh'));
  git(work, 'init', '-q');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'fixture');
  const sha = git(work, 'rev-parse', 'HEAD');
  const record = {
    commit: { sha },
    registry: '127.0.0.1:5001',
    images: {
      api: { repository: 'prl-api', registryDigest: `sha256:${'a'.repeat(64)}` },
      web: { repository: 'prl-web', registryDigest: `sha256:${'b'.repeat(64)}` },
    },
  };
  writeFileSync(path.join(work, 'deploy/staging/release-signatures.json'), JSON.stringify(record));
  return { work, record, id: `${FIXED_TIME}-${sha.slice(0, 12)}` };
}

// The Mac side's tools, and a stand-in VPS: ssh joins its arguments and hands them to sh -c,
// as the VPS login shell would, with only the remote bin directory on PATH.
function stand(options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'prl-stand-'));
  const mac = path.join(root, 'mac-bin');
  const remote = path.join(root, 'vps-bin');
  const vpsHome = path.join(root, options.spacedHome ? 'vps home' : 'vps-home');
  const sshLog = path.join(root, 'ssh-log');
  for (const dir of [mac, remote, vpsHome]) mkdirSync(dir, { recursive: true });
  writeFileSync(sshLog, '');
  const provenance = options.provenance ?? 0;
  const containers = options.containers ?? 0;
  writeExecutable(
    path.join(mac, 'pnpm'),
    `#!/bin/bash
case "\${2:-}" in
  security:image-provenance) exit ${provenance} ;;
  security:containers)
    [ ${containers} -eq 0 ] || printf 'stub: security:containers refused\\n' >&2
    exit ${containers}
    ;;
esac
exit 1
`,
  );
  writeExecutable(path.join(mac, 'curl'), '#!/bin/bash\nexit 0\n');
  writeExecutable(path.join(mac, 'date'), `#!/bin/bash\nprintf '%s\\n' ${FIXED_TIME}\n`);
  // VPS_PRL_DEMO_HOME stands for a PRL_DEMO_HOME set on the VPS, which the Mac never sees.
  writeExecutable(
    path.join(mac, 'ssh'),
    `#!/bin/bash
shift
printf '%s\\n' "$*" >> ${JSON.stringify(sshLog)}
case "$*" in
  *'rm -rf'*) [ -z "\${SSH_FAIL_RM:-}" ] || exit 255 ;;
esac
vars=(HOME="$VPS_HOME" PATH="$VPS_PATH")
for key in REMOTE_SS REMOTE_LSOF REMOTE_ARCH_API REMOTE_ARCH_WEB REMOTE_TAR_SLEEP; do
  if [ -n "\${!key+x}" ]; then
    vars+=("$key=\${!key}")
  fi
done
if [ -n "\${VPS_PRL_DEMO_HOME:-}" ]; then
  vars+=("PRL_DEMO_HOME=$VPS_PRL_DEMO_HOME")
fi
exec /usr/bin/env -i "\${vars[@]}" /bin/sh -c "$*"
`,
  );
  writeExecutable(
    path.join(mac, 'scp'),
    `#!/bin/bash\nprintf 'scp %s\\n' "$*" >> ${JSON.stringify(sshLog)}\n`,
  );
  for (const tool of ['bash', 'sh', 'mkdir', 'rm', 'mv', 'cp', 'chmod', 'cat']) {
    const found = spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    assert.ok(found.startsWith('/'), tool);
    symlinkSync(found, path.join(remote, tool));
  }
  const realTar = spawnSync('/bin/sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).stdout.trim();
  writeExecutable(
    path.join(remote, 'tar'),
    `#!/bin/bash\n[ -z "\${REMOTE_TAR_SLEEP:-}" ] || /bin/sleep "$REMOTE_TAR_SLEEP"\nexec ${realTar} "$@"\n`,
  );
  writeExecutable(
    path.join(remote, 'docker'),
    `#!/bin/bash
case "$1 $2" in
  'pull '*) exit 0 ;;
  'image inspect')
    for ref in "$@"; do :; done
    case "$ref" in
      *prl-web*) printf '%s\\n' "\${REMOTE_ARCH_WEB:-linux/arm64}" ;;
      *) printf '%s\\n' "\${REMOTE_ARCH_API:-linux/arm64}" ;;
    esac
    ;;
esac
`,
  );
  if (options.lsof) {
    writeExecutable(path.join(remote, 'lsof'), '#!/bin/bash\nprintf "%s\\n" "$REMOTE_LSOF"\n');
  } else {
    writeExecutable(path.join(remote, 'ss'), '#!/bin/bash\nprintf "%s\\n" "$REMOTE_SS"\n');
  }
  return { root, mac, remote, vpsHome, sshLog };
}

const listening = 'LISTEN 0 128 127.0.0.1:15001 0.0.0.0:*';

// spawn, not spawnSync, so the tests in the describe below share the machine.
function runRelease(work, standIn, extra = {}, flags = []) {
  return new Promise((resolve) => {
    const script = path.join(work, 'scripts/demo/demo-release.sh');
    const child = spawn('/bin/bash', [script, ...flags, 'prl-vps'], {
      cwd: work,
      env: {
        ...process.env,
        PATH: `${standIn.mac}${path.delimiter}${process.env.PATH}`,
        VPS_HOME: standIn.vpsHome,
        VPS_PATH: standIn.remote,
        REMOTE_SS: listening,
        ...extra,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdin.end();
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function demoDir(standIn) {
  return path.join(standIn.vpsHome, 'prl-demo');
}

function releases(standIn) {
  const dir = path.join(demoDir(standIn), 'releases');
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

function printedLine(stdout) {
  const lines = stdout.split('\n');
  const at = lines.indexOf('next: on the VPS, run the line below');
  return at === -1 ? '' : lines[at + 1];
}

describe('demo-release.sh', { concurrency: availableParallelism() }, () => {
  test('a gate that fails transfers nothing, and so does an extra argument', async () => {
    const fixture = releaseRepo();
    const containers = stand({ containers: 1 });
    const provenance = stand({ provenance: 1 });
    try {
      const scan = await runRelease(fixture.work, containers);
      assert.notEqual(scan.status, 0);
      assert.deepEqual(stopLines(scan.stderr), [
        `stop: a release gate failed (security:containers); do not transfer release ${fixture.id}`,
      ]);
      assert.match(scan.stderr, /nothing was transferred/);
      const signed = await runRelease(fixture.work, provenance);
      assert.match(signed.stderr, /stop: a release gate failed \(security:image-provenance/);
      const extraArg = spawnSync('/bin/bash', [demoRelease, 'prl-vps', '--skip-scan'], {
        encoding: 'utf8',
        cwd: repo,
        env: { ...process.env, PATH: `${provenance.mac}${path.delimiter}${process.env.PATH}` },
      });
      assert.match(extraArg.stderr, /stop: usage: demo-release.sh \[--older-release\] <ssh-alias>/);
      for (const standIn of [containers, provenance]) assert.equal(readFileSync(standIn.sshLog, 'utf8'), '');
    } finally {
      for (const dir of [fixture.work, containers.root, provenance.root])
        rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the notice lines come from the release commit, and dirty tools or a bad record refuse', async () => {
    const shows = releaseRepo(true);
    const hides = releaseRepo(false);
    const standIn = stand();
    try {
      const withNotice = await runRelease(shows.work, standIn);
      assert.match(withNotice.stdout, /^this release shows the Read this first notice$/m);
      assert.match(withNotice.stdout, /^this release shows the adult sentence$/m);
      const without = await runRelease(hides.work, standIn);
      assert.match(without.stdout, /^this release does not show the Read this first notice$/m);
      assert.match(without.stdout, /^this release does not show the adult sentence$/m);
      writeFileSync(standIn.sshLog, '');
      writeFileSync(path.join(shows.work, 'deploy/demo/demo.yaml'), 'services: {edited: {}}\n');
      const dirty = await runRelease(shows.work, standIn);
      assert.match(dirty.stderr, /stop: a release gate failed \(deploy-tools-dirty\)/);
      const bad = { ...hides.record, registry: 'registry.example.com' };
      writeFileSync(path.join(hides.work, 'deploy/staging/release-signatures.json'), JSON.stringify(bad));
      const badRecord = await runRelease(hides.work, standIn);
      assert.match(badRecord.stderr, /stop: a release gate failed \(release-record\)/);
      assert.equal(readFileSync(standIn.sshLog, 'utf8'), '');
    } finally {
      for (const dir of [shows.work, hides.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a release older than the checkout is refused unless asked for, and a record commit is not older', async () => {
    const fixture = releaseRepo();
    const standIn = stand();
    try {
      const built = fixture.record.commit.sha;
      git(fixture.work, 'add', 'deploy/staging/release-signatures.json');
      git(fixture.work, 'commit', '-qm', 'record the signatures');
      const recorded = await runRelease(fixture.work, standIn);
      assert.equal(recorded.status, 0, recorded.stderr);
      assert.deepEqual(releases(standIn), [fixture.id]);
      rmSync(demoDir(standIn), { recursive: true });
      writeFileSync(standIn.sshLog, '');
      writeFileSync(path.join(fixture.work, 'apps/web/src/notice.txt'), 'Read this first, now shorter\n');
      git(fixture.work, 'commit', '-qam', 'a later app change');
      const head = git(fixture.work, 'rev-parse', 'HEAD');
      const old = await runRelease(fixture.work, standIn);
      assert.notEqual(old.status, 0);
      assert.deepEqual(stopLines(old.stderr), [
        `stop: the signed release was built from ${built}, not this checkout ${head} ` +
          '(HEAD is 2 commit(s) past it)',
      ]);
      assert.equal(
        nextLine(old.stderr),
        'next: build and sign a release from this checkout (go-live.md 2.1 to 2.4), then run ' +
          'demo-release.sh again; to ship the older one on purpose, run demo-release.sh --older-release prl-vps',
      );
      assert.equal(readFileSync(standIn.sshLog, 'utf8'), '');
      const asked = await runRelease(fixture.work, standIn, {}, ['--older-release']);
      assert.equal(asked.status, 0, asked.stderr);
      assert.match(asked.stdout, new RegExp(`^note: shipping the older release ${built} on purpose`, 'm'));
      assert.deepEqual(releases(standIn), [fixture.id]);
      // The flag skips only this check: a gate that fails still stops the transfer.
      const scan = stand({ containers: 1 });
      try {
        const refused = await runRelease(fixture.work, scan, {}, ['--older-release']);
        assert.match(refused.stderr, /stop: a release gate failed \(security:containers\)/);
        assert.equal(readFileSync(scan.sshLog, 'utf8'), '');
      } finally {
        rmSync(scan.root, { recursive: true, force: true });
      }
    } finally {
      for (const dir of [fixture.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a git diff that fails, or lists nothing, refuses the release', async () => {
    const fixture = releaseRepo();
    const standIn = stand();
    const failing = path.join(standIn.root, 'failing-git');
    mkdirSync(failing);
    const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeExecutable(
      path.join(failing, 'git'),
      `#!/bin/bash\nif [ "$1" = diff ]; then\n  printf 'fatal: stub diff failed\\n' >&2\n  exit 128\nfi\n` +
        `exec ${realGit} "$@"\n`,
    );
    try {
      const built = fixture.record.commit.sha;
      // Nothing changed since the release, yet HEAD is past it: staging.mjs refuses this too.
      git(fixture.work, 'commit', '-q', '--allow-empty', '-m', 'an empty commit');
      const empty = await runRelease(fixture.work, standIn);
      assert.notEqual(empty.status, 0);
      assert.match(
        stopLines(empty.stderr)[0],
        new RegExp(`^stop: the signed release was built from ${built},`),
      );
      git(fixture.work, 'add', 'deploy/staging/release-signatures.json');
      git(fixture.work, 'commit', '-qm', 'record the signatures');
      writeFileSync(path.join(fixture.work, 'apps/web/src/notice.txt'), 'Read this first, now shorter\n');
      git(fixture.work, 'commit', '-qam', 'a later app change');
      const broken = await runRelease(fixture.work, standIn, {
        PATH: `${failing}${path.delimiter}${standIn.mac}${path.delimiter}${process.env.PATH}`,
      });
      assert.notEqual(broken.status, 0);
      assert.deepEqual(stopLines(broken.stderr), [
        `stop: git could not list the files changed since the release commit ${built}`,
      ]);
      assert.equal(
        nextLine(broken.stderr),
        `next: run: git diff --name-only ${built} HEAD to see why, repair this checkout, then run ` +
          'demo-release.sh again',
      );
      // --older-release ships an older app on purpose, not past a checkout git cannot read.
      const older = await runRelease(
        fixture.work,
        standIn,
        { PATH: `${failing}${path.delimiter}${standIn.mac}${path.delimiter}${process.env.PATH}` },
        ['--older-release'],
      );
      assert.notEqual(older.status, 0);
      assert.deepEqual(stopLines(older.stderr), stopLines(broken.stderr));
      assert.equal(readFileSync(standIn.sshLog, 'utf8'), '');
      assert.deepEqual(releases(standIn), []);
    } finally {
      for (const dir of [fixture.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the release record paths are the list staging.mjs uses', () => {
    const source = readFileSync(demoRelease, 'utf8');
    const lines = source.split('\n').filter((line) => line.startsWith('RELEASE_RECORD_PATHS='));
    assert.equal(lines.length, 1);
    const match = /^RELEASE_RECORD_PATHS='([^']*)'$/.exec(lines[0]);
    assert.ok(match, lines[0]);
    const listed = match[1].split(' ');
    assert.ok(listed.length > 0 && listed.every((entry) => entry !== ''), lines[0]);
    assert.deepEqual(listed, [...RELEASE_RECORD_PATHS]);
  });

  test('a first transfer prints install, and the VPS script is replaced by a rename', async () => {
    const fixture = releaseRepo();
    const standIn = stand({ spacedHome: true });
    try {
      mkdirSync(demoDir(standIn), { recursive: true });
      writeFileSync(path.join(demoDir(standIn), 'prl-demo.sh'), '# an older copy\n');
      const before = statSync(path.join(demoDir(standIn), 'prl-demo.sh')).ino;
      const result = await runRelease(fixture.work, standIn);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(printedLine(result.stdout), `${PRINTED} install ${fixture.id}`);
      assert.match(result.stdout, new RegExp(`^done: transferred ${fixture.id}$`, 'm'));
      assert.deepEqual(releases(standIn), [fixture.id]);
      const dir = path.join(demoDir(standIn), 'releases', fixture.id);
      assert.equal(
        readFileSync(path.join(dir, 'images.env'), 'utf8'),
        `PRL_API_IMAGE=127.0.0.1:15001/prl-api@sha256:${'a'.repeat(64)}\n` +
          `PRL_WEB_IMAGE=127.0.0.1:15001/prl-web@sha256:${'b'.repeat(64)}\n`,
      );
      assert.equal(existsSync(path.join(dir, 'release-signatures.json')), true);
      assert.equal(existsSync(path.join(dir, 'db/migrations/0001_initial.sql')), true);
      const script = path.join(demoDir(standIn), 'prl-demo.sh');
      assert.notEqual(statSync(script).ino, before);
      assert.equal(statSync(script).mode & 0o777, 0o755);
      assert.equal(readFileSync(script, 'utf8'), readFileSync(path.join(here, 'prl-demo.sh'), 'utf8'));
      assert.equal(existsSync(path.join(demoDir(standIn), '.prl-demo.sh.new')), false);
      assert.doesNotMatch(readFileSync(standIn.sshLog, 'utf8'), /^scp /m);
    } finally {
      for (const dir of [fixture.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the verb is update only once an install has linked current', async () => {
    const fixture = releaseRepo();
    const standIn = stand();
    try {
      mkdirSync(path.join(demoDir(standIn), 'releases', 'older'), { recursive: true });
      const unfinished = await runRelease(fixture.work, standIn);
      assert.equal(unfinished.status, 0, unfinished.stderr);
      assert.equal(printedLine(unfinished.stdout), `${PRINTED} install ${fixture.id}`);
      rmSync(path.join(demoDir(standIn), 'releases', fixture.id), { recursive: true });
      symlinkSync(path.join(demoDir(standIn), 'releases', 'older'), path.join(demoDir(standIn), 'current'));
      const installed = await runRelease(fixture.work, standIn);
      assert.equal(installed.status, 0, installed.stderr);
      assert.equal(printedLine(installed.stdout), `${PRINTED} update ${fixture.id}`);
    } finally {
      for (const dir of [fixture.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const [label, options, extra, message] of [
    [
      'a forward on every address',
      {},
      { REMOTE_SS: 'LISTEN 0 128 0.0.0.0:15001 0.0.0.0:*' },
      /beyond 127\.0\.0\.1/,
    ],
    ['no forward', {}, { REMOTE_SS: '' }, /nothing listens on 127\.0\.0\.1:15001/],
    [
      'a wildcard forward seen by lsof',
      { lsof: true },
      { REMOTE_LSOF: 'p1\nn*:15001' },
      /beyond 127\.0\.0\.1/,
    ],
    ['an amd64 api image', {}, { REMOTE_ARCH_API: 'linux/amd64' }, /api image is linux\/amd64/],
    ['an amd64 web image', {}, { REMOTE_ARCH_WEB: 'linux/amd64' }, /web image is linux\/amd64/],
  ]) {
    test(`the VPS half refuses ${label} and leaves nothing behind`, async () => {
      const fixture = releaseRepo();
      const standIn = stand(options);
      try {
        const result = await runRelease(fixture.work, standIn, extra);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, message);
        assert.equal(stopLines(result.stderr).length, 1, result.stderr);
        assert.match(nextLine(result.stderr), /run demo-release\.sh again/);
        assert.deepEqual(releases(standIn), []);
        assert.equal(existsSync(path.join(demoDir(standIn), 'prl-demo.sh')), false);
      } finally {
        for (const dir of [fixture.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  test('a loopback forward seen by lsof passes', async () => {
    const fixture = releaseRepo();
    const standIn = stand({ lsof: true });
    try {
      const result = await runRelease(fixture.work, standIn, { REMOTE_LSOF: 'p1\nn127.0.0.1:15001' });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(releases(standIn), [fixture.id]);
    } finally {
      for (const dir of [fixture.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an existing release directory is refused and left as it was', async () => {
    const fixture = releaseRepo();
    const standIn = stand();
    try {
      const dir = path.join(demoDir(standIn), 'releases', fixture.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'marker'), 'kept\n');
      const result = await runRelease(fixture.work, standIn);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(`release directory ${fixture.id} exists on the VPS`));
      assert.deepEqual(readdirSync(dir), ['marker']);
      assert.deepEqual(releases(standIn), [fixture.id]);
    } finally {
      for (const dir of [fixture.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('PRL_DEMO_HOME is refused on the Mac, and on the VPS unless it is ~/prl-demo', async () => {
    const fixture = releaseRepo();
    const standIn = stand();
    try {
      const elsewhere = path.join(standIn.root, 'elsewhere');
      const mac = await runRelease(fixture.work, standIn, { PRL_DEMO_HOME: elsewhere });
      assert.notEqual(mac.status, 0);
      assert.match(
        mac.stderr,
        /stop: PRL_DEMO_HOME is set on this Mac; the demo always lives in ~\/prl-demo/,
      );
      assert.equal(readFileSync(standIn.sshLog, 'utf8'), '');
      for (const value of [elsewhere, 'prl-demo']) {
        const split = await runRelease(fixture.work, standIn, { VPS_PRL_DEMO_HOME: value });
        assert.notEqual(split.status, 0, value);
        assert.match(split.stderr, /PRL_DEMO_HOME is set on the VPS; remove that setting/, value);
        assert.equal(stopLines(split.stderr).length, 1, split.stderr);
        assert.equal(existsSync(elsewhere), false);
        assert.deepEqual(releases(standIn), []);
      }
      // Control: the same value as the home the scripts use is not a split.
      const same = await runRelease(fixture.work, standIn, { VPS_PRL_DEMO_HOME: demoDir(standIn) });
      assert.equal(same.status, 0, same.stderr);
      assert.deepEqual(releases(standIn), [fixture.id]);
    } finally {
      for (const dir of [fixture.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const failRm of [false, true]) {
    test(`Ctrl-C during the transfer ${failRm ? 'says when it could not remove' : 'removes'} the incoming directory`, async () => {
      const fixture = releaseRepo();
      const standIn = stand();
      try {
        const child = spawn(
          '/bin/bash',
          [path.join(fixture.work, 'scripts/demo/demo-release.sh'), 'prl-vps'],
          {
            cwd: fixture.work,
            detached: true,
            env: {
              ...process.env,
              PATH: `${standIn.mac}${path.delimiter}${process.env.PATH}`,
              VPS_HOME: standIn.vpsHome,
              VPS_PATH: standIn.remote,
              REMOTE_SS: listening,
              REMOTE_TAR_SLEEP: '5',
              ...(failRm ? { SSH_FAIL_RM: '1' } : {}),
            },
          },
        );
        let stderr = '';
        child.stderr.on('data', (chunk) => {
          stderr += chunk;
        });
        const closed = new Promise((resolve) => child.on('close', (status) => resolve(status)));
        const incoming = path.join(demoDir(standIn), 'releases', `.incoming-${fixture.id}`);
        const deadline = Date.now() + 20000;
        while (!existsSync(incoming)) {
          if (Date.now() > deadline) throw new Error('the transfer never started');
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        process.kill(-child.pid, 'SIGINT');
        const status = await closed;
        assert.notEqual(status, 0);
        assert.deepEqual(stopLines(stderr), ['stop: transfer was interrupted'], stderr);
        const byHand = `ssh prl-vps 'rm -rf ~/prl-demo/releases/.incoming-${fixture.id}'`;
        assert.match(
          stderr,
          new RegExp(`if this does not finish, run: ${byHand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
        );
        if (failRm) {
          assert.match(stderr, /could not remove releases\/\.incoming-/);
          assert.doesNotMatch(stderr, /^removed /m);
          assert.equal(
            nextLine(stderr),
            `next: run: ${byHand}, then run demo-release.sh again; release ${fixture.id} was not installed`,
          );
          assert.equal(existsSync(incoming), true);
          // The printed line is the whole fix.
          const line = nextLine(stderr).match(/^next: run: ssh prl-vps (.*), then run demo-release/);
          const fixed = spawnSync('/bin/sh', [
            '-c',
            `HOME=${JSON.stringify(standIn.vpsHome)} sh -c ${line[1]}`,
          ]);
          assert.equal(fixed.status, 0);
          assert.equal(existsSync(incoming), false);
        } else {
          assert.match(stderr, /^removed releases\/\.incoming-/m);
          assert.equal(existsSync(incoming), false);
        }
        assert.deepEqual(releases(standIn), []);
      } finally {
        for (const dir of [fixture.work, standIn.root]) rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
