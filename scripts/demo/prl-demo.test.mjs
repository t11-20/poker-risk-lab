import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const prlDemo = path.join(here, 'prl-demo.sh');
const demoRelease = path.join(here, 'demo-release.sh');
const tokenMarker = 'not-a-real-token-value';
const pinDigest = '1984c699f48667554b8249e4f4953bf3d217ec20a9f6974a3770fb79712087e4';

// CI's Ubuntu image provides bash 4.4 or newer at /bin/bash. This Mac does not.
const bashCandidates = [
  '/usr/local/opt/bash/bin/bash',
  '/opt/homebrew/bin/bash',
  '/usr/local/bin/bash',
  'bash',
];

function bashVersion(bin) {
  const script = `printf "%s %s\\n" "\${BASH_VERSINFO[0]}" "\${BASH_VERSINFO[1]}"`;
  const result = spawnSync(bin, ['-c', script], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  const [major, minor] = result.stdout
    .trim()
    .split(' ')
    .map((part) => Number(part));
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return null;
  return { bin, major, minor };
}

function bashAtLeast44(info) {
  return info !== null && (info.major > 4 || (info.major === 4 && info.minor >= 4));
}

const vpsBashInfo = bashCandidates
  .map((candidate) => bashVersion(candidate))
  .find((info) => bashAtLeast44(info));
if (vpsBashInfo === undefined) {
  throw new Error(
    `prl-demo.sh needs bash 4.4 or newer. Looked at ${bashCandidates.join(', ')}. ` +
      'CI Ubuntu uses /bin/bash, which is 4.4 or newer. No quiet skip.',
  );
}
const vpsBash = vpsBashInfo.bin;

const dockerStub = `#!/bin/bash
set -u
rec=\${DOCKER_RECORD:?}
{
  printf '%q' "$0"
  for arg in "$@"; do
    printf ' %q' "$arg"
  done
  printf '\\n'
} >> "$rec"
joined=" $* "
do_fail=0
calls="$rec.calls"
n=$(( $(cat "$calls" 2>/dev/null || printf 0) + 1 ))
printf '%s\\n' "$n" > "$calls"
if [ -n "\${DOCKER_FAIL_AT:-}" ] && [ "$DOCKER_FAIL_AT" = "$n" ]; then
  do_fail=1
fi
if [ -n "\${DOCKER_FAIL_SUBSTR:-}" ]; then
  case "$joined" in
    *"$DOCKER_FAIL_SUBSTR"*) do_fail=1 ;;
  esac
fi
if [ "$do_fail" -eq 1 ] && [ "\${DOCKER_FAIL_ONCE:-}" = 1 ]; then
  mark="$rec.once"
  if [ -e "$mark" ]; then
    do_fail=0
  else
    : > "$mark"
  fi
fi
if [ -n "\${DOCKER_SLEEP:-}" ] && [ -n "\${DOCKER_SLEEP_ON:-}" ]; then
  case "$joined" in
    *"$DOCKER_SLEEP_ON"*) /bin/sleep "$DOCKER_SLEEP" ;;
  esac
fi
if [ "$do_fail" -eq 1 ]; then
  cat >/dev/null || true
  exit 1
fi

host_of() {
  target=$1
  result=$1
  while IFS= read -r spec; do
    [ -n "$spec" ] || continue
    host=\${spec%%:*}
    rest=\${spec#*:}
    cpath=\${rest%%:*}
    if [ "$target" = "$cpath" ]; then
      result=$host
      break
    fi
    case "$target" in
      "$cpath"/*)
        result="$host/\${target#"$cpath"/}"
        break
        ;;
    esac
  done <<EOF
$mounts
EOF
  printf '%s\\n' "$result"
}

handle_inspect() {
  fmt=
  cid=
  while [ $# -gt 0 ]; do
    case "$1" in
      --format)
        fmt=$2
        shift 2
        ;;
      *)
        cid=$1
        shift
        ;;
    esac
  done
  home=\${PRL_DEMO_HOME:?}
  case "$fmt" in
    *Config.Image*)
      key=PRL_API_IMAGE
      case "$cid" in
        *web*) key=PRL_WEB_IMAGE ;;
      esac
      sed -n "s/^\${key}=//p" "$home/current/images.env"
      ;;
    *IPAMConfig*)
      sed -n 's/^PRL_DEMO_CONNECTOR_IP=//p' "$home/demo.env"
      ;;
    *State.Status*)
      state_calls="$rec.state"
      k=$(( $(cat "$state_calls" 2>/dev/null || printf 0) + 1 ))
      printf '%s\\n' "$k" > "$state_calls"
      if [ -n "\${DOCKER_CONNECTOR_RESTARTS:-}" ] && [ "$k" -gt 1 ]; then
        printf 'restarting 1\\n'
      else
        printf 'running 0\\n'
      fi
      ;;
    *)
      printf 'stub\\n'
      ;;
  esac
}

ledger_of() {
  dir=$1
  names=$(
    for file in "$dir"/db/migrations/*.sql; do
      [ -f "$file" ] || continue
      base=$(basename "$file")
      if printf '%s\\n' "$base" | grep -Eq '^[0-9]{4}_[a-z0-9]+(_[a-z0-9]+)*\\.sql$'; then
        printf '%s\\n' "$base"
      fi
    done | sort
  )
  count=$(printf '%s\\n' "$names" | grep -c . || true)
  last=$(printf '%s\\n' "$names" | tail -n 1)
  printf '%s|%s\\n' "$count" "$last"
}

handle_compose() {
  dir=
  sub=
  while [ $# -gt 0 ]; do
    case "$1" in
      --project-directory)
        dir=$2
        shift 2
        ;;
      -p|--env-file|-f|--profile)
        shift 2
        ;;
      exec|run|up|stop|logs|ps|config)
        sub=$1
        shift
        break
        ;;
      *)
        shift
        ;;
    esac
  done
  rest=" $* "
  case "$sub" in
    ps)
      case "$rest" in
        *' -q '*)
          svc=
          for svc in "$@"; do :; done
          printf 'cid-%s\\n' "$svc"
          ;;
        *Ports*)
          if [ -n "\${DOCKER_PORTS:-}" ]; then
            printf '%s\\n' "$DOCKER_PORTS"
          else
            printf '3000/tcp\\n'
          fi
          ;;
        *)
          printf 'NAME STATUS\\nstub up\\n'
          ;;
      esac
      ;;
    exec|run)
      got=$(cat || true)
      case "$got" in
        *STDIN-SENTINEL*) printf 'SENTINEL-READ %s\\n' "$sub" >> "$rec.stdin" ;;
      esac
      case "$rest" in
        *has_database_privilege*) printf 'f\\n' ;;
        *has_schema_privilege*) printf 't|f\\n' ;;
        *current_database*) printf 'prl\\n' ;;
        *schema_migrations*) ledger_of "$dir" ;;
        *pg_dump*) printf 'TABLE DATA stub\\n' ;;
        *pg_restore*) printf 'TABLE DATA one\\nTABLE DATA two\\n' ;;
        *http_code*) printf '200\\n' ;;
        *'/api/v1/ready'*) printf '{"status":"ready"}\\n' ;;
        *) ;;
      esac
      ;;
    *)
      cat >/dev/null || true
      ;;
  esac
}

handle_run() {
  entry=
  mounts=
  while [ $# -gt 0 ]; do
    case "$1" in
      --entrypoint)
        entry=$2
        shift 2
        ;;
      -v)
        mounts="\${mounts}
$2"
        shift 2
        ;;
      --network|--user|--name|--workdir)
        shift 2
        ;;
      --rm|--read-only|-i|-t|-d)
        shift
        ;;
      *)
        break
        ;;
    esac
  done
  script=$2
  shift 2 || true
  if [ "$entry" != node ]; then
    cat >/dev/null || true
    exit 0
  fi
  host_script=$(host_of "$script")
  a1=
  if [ $# -ge 1 ]; then
    a1=$(host_of "$1")
  fi
  if [ -n "$a1" ]; then
    exec "\${DOCKER_NODE:?}" "$host_script" "$a1"
  fi
  exec "\${DOCKER_NODE:?}" "$host_script"
}

cmd=\${1:-}
shift || true
case "$cmd" in
  pull)
    got=$(cat || true)
    if [ -n "$got" ]; then
      printf 'PULL-READ\\n' >> "$rec.stdin"
    fi
    ;;
  inspect) handle_inspect "$@" ;;
  run) handle_run "$@" ;;
  compose) handle_compose "$@" ;;
  *) exit 0 ;;
esac
`;

function writeExecutable(file, body) {
  writeFileSync(file, body, { mode: 0o755 });
  chmodSync(file, 0o755);
}

function makeBin() {
  const bin = mkdtempSync(path.join(tmpdir(), 'prl-bin-'));
  writeExecutable(path.join(bin, 'docker'), dockerStub);
  // The connector watch sleeps between looks. The stub answers at once, so the wait is idle.
  writeExecutable(path.join(bin, 'sleep'), '#!/bin/bash\nexit 0\n');
  return bin;
}

function demoEnv(extra = {}) {
  const home = extra.PRL_DEMO_HOME;
  const bin = extra.PATH_BIN;
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    PRL_DEMO_HOME: home,
    PRL_DEMO_PROJECT: 'prl-unit',
    DOCKER_RECORD: extra.DOCKER_RECORD,
    DOCKER_NODE: process.execPath,
  };
  const dockerKeys = [
    'DOCKER_FAIL_AT',
    'DOCKER_CONNECTOR_RESTARTS',
    'DOCKER_FAIL_SUBSTR',
    'DOCKER_FAIL_ONCE',
    'DOCKER_SLEEP',
    'DOCKER_SLEEP_ON',
    'DOCKER_PORTS',
  ];
  for (const key of dockerKeys) {
    if (extra[key] !== undefined) env[key] = extra[key];
  }
  return env;
}

function runDemo(args, extra) {
  return spawnSync(vpsBash, [prlDemo, ...args], {
    encoding: 'utf8',
    env: demoEnv(extra),
    input: extra.input,
    cwd: repo,
  });
}

function seedRelease(home, id) {
  const dir = path.join(home, 'releases', id);
  mkdirSync(path.join(dir, 'deploy/staging'), { recursive: true });
  mkdirSync(path.join(dir, 'deploy/demo'), { recursive: true });
  mkdirSync(path.join(dir, 'scripts/demo'), { recursive: true });
  mkdirSync(path.join(dir, 'db/roles'), { recursive: true });
  mkdirSync(path.join(dir, 'db/migrations'), { recursive: true });
  mkdirSync(path.join(dir, 'apps/api/scripts'), { recursive: true });
  mkdirSync(path.join(dir, 'apps/api/src'), { recursive: true });
  cpSync(path.join(repo, 'deploy/staging/nginx.conf'), path.join(dir, 'deploy/staging/nginx.conf'));
  cpSync(path.join(repo, 'deploy/demo/demo.yaml'), path.join(dir, 'deploy/demo/demo.yaml'));
  cpSync(path.join(here, 'make-demo-nginx.mjs'), path.join(dir, 'scripts/demo/make-demo-nginx.mjs'));
  cpSync(path.join(here, 'scram-roles.mjs'), path.join(dir, 'scripts/demo/scram-roles.mjs'));
  cpSync(
    path.join(repo, 'db/roles/0001_privilege_roles.sql'),
    path.join(dir, 'db/roles/0001_privilege_roles.sql'),
  );
  writeFileSync(path.join(dir, 'db/migrations/0001_initial.sql'), '-- fixture\n');
  writeFileSync(path.join(dir, 'apps/api/scripts/migrate.mjs'), 'process.exit(0);\n');
  writeFileSync(path.join(dir, 'apps/api/src/migration-files.ts'), 'export {};\n');
  writeFileSync(path.join(dir, 'docker-compose.staging.yml'), 'services: {}\n');
  writeFileSync(
    path.join(dir, 'images.env'),
    'PRL_API_IMAGE=example-api:test\nPRL_WEB_IMAGE=example-web:test\n',
  );
  return dir;
}

function writePrivateEnv(home) {
  const apiPassword = 'a'.repeat(64);
  const deployerPassword = 'b'.repeat(64);
  const pin = `cloudflare/cloudflared:2026.12.2@sha256:${pinDigest}`;
  const lines = [
    `CLOUDFLARED_IMAGE=${pin}`,
    `PRL_STAGING_DB_SUPERUSER_PASSWORD=${apiPassword}`,
    `PRL_STAGING_API_DB_PASSWORD=${apiPassword}`,
    `PRL_STAGING_SESSION_COOKIE_SECRET=${apiPassword}`,
    `PRL_STAGING_METRICS_TOKEN=${deployerPassword}`,
    `DEPLOYER_PASSWORD=${deployerPassword}`,
    'PRL_STAGING_DB_SUPERUSER=prl_admin',
    'PRL_STAGING_DB_NAME=prl',
    'PRL_STAGING_API_DB_USER=prl_api',
    'PRL_STAGING_PUBLIC_ORIGIN=https://poker-risk-lab.example.com',
    'PRL_STAGING_LOG_LEVEL=info',
    'PRL_STAGING_DB_PORT=15432',
    'PRL_STAGING_HTTPS_PORT=18443',
    'PRL_LEGAL_OPERATOR=Op',
    'PRL_LEGAL_CONTACT=owner@example.com',
    'PRL_LEGAL_HOSTING_REGION=ap-sydney',
    'PRL_DEMO_EDGE_SUBNET=172.30.245.0/29',
    'PRL_DEMO_PROXY_IP=172.30.245.3',
    'PRL_DEMO_CONNECTOR_IP=172.30.245.2',
  ];
  writeFileSync(path.join(home, 'demo.env'), `${lines.join('\n')}\n`, { mode: 0o600 });
  writeFileSync(path.join(home, 'tunnel.env'), `TUNNEL_TOKEN=${tokenMarker}\n`, { mode: 0o600 });
  return { apiPassword, deployerPassword, token: tokenMarker };
}

function makeHome() {
  const home = mkdtempSync(path.join(tmpdir(), 'prl-demo-'));
  const record = path.join(home, 'docker-record');
  writeFileSync(record, '');
  const bin = makeBin();
  return { home, record, bin };
}

function linkCurrent(home, id) {
  symlinkSync(path.join(home, 'releases', id), path.join(home, 'current'));
}

function shellWords(line) {
  const parsed = spawnSync(vpsBash, ['-c', 'eval "set -- $1"; printf "%s\\0" "$@"', 'parse', line], {
    encoding: 'utf8',
  });
  assert.equal(parsed.status, 0, parsed.stderr);
  return parsed.stdout.split('\0').filter((word) => word.length > 0);
}

function stopLines(stderr) {
  return stderr.split('\n').filter((line) => line.startsWith('stop:'));
}

function readCurrent(home) {
  const link = path.join(home, 'current');
  if (!existsSync(link)) return '';
  return path.basename(realpathSync(link));
}

function assertNoSecrets(text, secrets) {
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false);
  }
}

test('bash -n accepts both scripts', () => {
  for (const bin of ['/bin/bash', vpsBash]) {
    for (const file of [prlDemo, demoRelease]) {
      const result = spawnSync(bin, ['-n', file], { encoding: 'utf8' });
      assert.equal(result.status, 0, `${bin} ${file}\n${result.stderr}`);
    }
  }
});

test('old bash and sh are refused by name', () => {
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
  const { home, bin, record } = makeHome();
  try {
    const result = runDemo(['status'], { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record });
    assert.doesNotMatch(result.stderr, /needs bash 4\.4/);
    assert.match(result.stderr, /stop:/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('B1 failing compose inside a helper prints stop', () => {
  const { home, record, bin } = makeHome();
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    linkCurrent(home, 'rel-a');
    const result = runDemo(['status'], {
      PRL_DEMO_HOME: home,
      PATH_BIN: bin,
      DOCKER_RECORD: record,
      DOCKER_FAIL_SUBSTR: ' compose ',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /stop: status failed/);
    assert.match(readFileSync(record, 'utf8'), /compose/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('migrate job failure still revokes', () => {
  const { home, record, bin } = makeHome();
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    const result = runDemo(['install', 'rel-a'], {
      PRL_DEMO_HOME: home,
      PATH_BIN: bin,
      DOCKER_RECORD: record,
      DOCKER_FAIL_SUBSTR: '--no-deps migrate',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /stop:/);
    const trace = readFileSync(record, 'utf8');
    assert.match(trace, /REVOKE/);
    assert.match(trace, /prl_migrator/);
    assert.equal(trace.includes('has_schema_privilege'), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('schema privilege SQL is one argument', () => {
  const { home, record, bin } = makeHome();
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    const result = runDemo(['install', 'rel-a'], {
      PRL_DEMO_HOME: home,
      PATH_BIN: bin,
      DOCKER_RECORD: record,
    });
    assert.equal(result.status, 0, result.stderr);
    const line = readFileSync(record, 'utf8')
      .split('\n')
      .find((entry) => entry.includes('has_schema_privilege'));
    assert.ok(line);
    const words = shellWords(line).filter((word) => word.includes('has_schema_privilege'));
    assert.equal(words.length, 1);
    assert.match(words[0], /'USAGE'\),\s*has_schema_privilege\('prl_api','prl','CREATE'\)/);
    assert.doesNotMatch(words[0], /\|\|/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('a failing substitution prints stop once', () => {
  const { home, record, bin } = makeHome();
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    const result = runDemo(['install', 'rel-a'], {
      PRL_DEMO_HOME: home,
      PATH_BIN: bin,
      DOCKER_RECORD: record,
      DOCKER_FAIL_SUBSTR: 'has_schema_privilege',
    });
    assert.notEqual(result.status, 0);
    assert.deepEqual(stopLines(result.stderr), ['stop: migrate failed']);
    assert.match(readFileSync(record, 'utf8'), /REVOKE/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('switching twice keeps previous-release', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    seedRelease(home, 'rel-b');
    const installed = runDemo(['install', 'rel-a'], extra);
    assert.equal(installed.status, 0, installed.stderr);
    const updated = runDemo(['update', 'rel-b'], extra);
    assert.equal(updated.status, 0, updated.stderr);
    assert.equal(readFileSync(path.join(home, 'previous-release'), 'utf8').trim(), 'rel-a');
    writeFileSync(
      path.join(home, 'update-state'),
      'id=rel-b\nfrom=rel-a\ndone=config,backup,migrate,ledger\n',
    );
    const again = runDemo(['update', 'rel-b'], extra);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(readFileSync(path.join(home, 'previous-release'), 'utf8').trim(), 'rel-a');
    const third = runDemo(['update', 'rel-b'], extra);
    assert.equal(third.status, 0, third.stderr);
    assert.match(third.stdout, /already current/);
    assert.equal(readFileSync(path.join(home, 'previous-release'), 'utf8').trim(), 'rel-a');
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('a mistyped id changes nothing', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    const installed = runDemo(['install', 'rel-a'], extra);
    assert.equal(installed.status, 0, installed.stderr);
    const before = readCurrent(home);
    for (const id of ['no-such', '../rel-a', 'rel/a']) {
      const result = runDemo(['update', id], extra);
      assert.notEqual(result.status, 0, id);
      assert.match(result.stderr, /stop:/);
      assert.equal(readCurrent(home), before);
      assert.equal(existsSync(path.join(home, 'update-state')), false);
      assert.equal(existsSync(path.join(home, 'previous-release')), false);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('rollback refuses when there is no previous release', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    const result = runDemo(['rollback'], extra);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /no previous release/);
    assert.equal(readCurrent(home), 'rel-a');
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('rollback refuses when previous is current', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    writeFileSync(path.join(home, 'previous-release'), 'rel-a\n');
    const result = runDemo(['rollback'], extra);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /already running/);
    assert.equal(readCurrent(home), 'rel-a');
    assert.equal(existsSync(path.join(home, 'rollback-state')), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('rollback retry finishes the switch', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    seedRelease(home, 'rel-b');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    assert.equal(runDemo(['update', 'rel-b'], extra).status, 0);
    const stopped = runDemo(['rollback'], {
      ...extra,
      DOCKER_FAIL_SUBSTR: 'up -d --wait api web proxy',
      DOCKER_FAIL_ONCE: '1',
    });
    assert.notEqual(stopped.status, 0);
    assert.match(stopped.stderr, /stop:/);
    assert.equal(readCurrent(home), 'rel-a');
    assert.equal(existsSync(path.join(home, 'rollback-state')), true);
    const retried = runDemo(['rollback'], extra);
    assert.equal(retried.status, 0, retried.stderr);
    assert.match(retried.stdout, /done: rolled back to rel-a/);
    assert.equal(existsSync(path.join(home, 'rollback-state')), false);
    assert.equal(readCurrent(home), 'rel-a');
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('a second command is refused by the lock', async () => {
  const { home, record, bin } = makeHome();
  writePrivateEnv(home);
  seedRelease(home, 'rel-a');
  linkCurrent(home, 'rel-a');
  const child = spawn(vpsBash, [prlDemo, 'status'], {
    cwd: repo,
    detached: true,
    stdio: 'ignore',
    env: demoEnv({
      PRL_DEMO_HOME: home,
      PATH_BIN: bin,
      DOCKER_RECORD: record,
      DOCKER_SLEEP: '20',
      DOCKER_SLEEP_ON: ' ps',
    }),
  });
  try {
    const lock = path.join(home, '.lock');
    const deadline = Date.now() + 5000;
    while (!existsSync(lock)) {
      if (Date.now() > deadline) throw new Error('lock did not appear');
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const second = runDemo(['status'], { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record });
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /stop: lock failed/);
  } finally {
    if (child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The sleeper already exited.
      }
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('secrets stay out of docker argv and output', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  try {
    const secrets = writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    const result = runDemo(['install', 'rel-a'], extra);
    assert.equal(result.status, 0, result.stderr);
    const trace = readFileSync(record, 'utf8');
    assertNoSecrets(`${trace}\n${result.stdout}\n${result.stderr}`, [
      secrets.apiPassword,
      secrets.deployerPassword,
      secrets.token,
    ]);
    assert.match(trace, /make-demo-nginx/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('setup writes mode 0600 and will not overwrite', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  const answers = [
    tokenMarker,
    'https://poker-risk-lab.example.com',
    'Op Name',
    'owner@example.com',
    'ap-sydney',
    '',
  ].join('\n');
  try {
    const result = runDemo(['setup'], { ...extra, input: answers });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /done: wrote demo.env and tunnel.env/);
    assert.equal(statSync(path.join(home, 'demo.env')).mode & 0o777, 0o600);
    assert.equal(statSync(path.join(home, 'tunnel.env')).mode & 0o777, 0o600);
    const demo = readFileSync(path.join(home, 'demo.env'), 'utf8');
    const tunnel = readFileSync(path.join(home, 'tunnel.env'), 'utf8');
    assert.match(demo, /PRL_STAGING_PUBLIC_ORIGIN=https:\/\/poker-risk-lab.example.com/);
    assert.equal(demo.includes(tokenMarker), false);
    assert.equal(tunnel, `TUNNEL_TOKEN=${tokenMarker}\n`);
    assertNoSecrets(readFileSync(record, 'utf8'), [tokenMarker]);
    assert.match(readFileSync(record, 'utf8'), /cloudflare\/cloudflared:2026.12.2/);
    const again = runDemo(['setup'], { ...extra, input: answers });
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /already exists/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('a failed cloudflared pull writes no env file', () => {
  const { home, record, bin } = makeHome();
  try {
    const result = runDemo(['setup'], {
      PRL_DEMO_HOME: home,
      PATH_BIN: bin,
      DOCKER_RECORD: record,
      DOCKER_FAIL_SUBSTR: ' pull ',
      input: `${tokenMarker}\nhttps://poker-risk-lab.example.com\nOp\nowner@example.com\nap-sydney\n`,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /stop:/);
    assert.equal(existsSync(path.join(home, 'demo.env')), false);
    assert.equal(existsSync(path.join(home, 'tunnel.env')), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('backup files are mode 0600', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    const result = runDemo(['backup'], extra);
    assert.equal(result.status, 0, result.stderr);
    const match = result.stdout.match(/done: wrote (\S+)/);
    assert.ok(match, result.stdout);
    assert.equal(statSync(match[1]).mode & 0o777, 0o600);
    assert.ok(statSync(match[1]).size > 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('SELinux enforcing stops before the first bind mount', () => {
  const { home, record, bin } = makeHome();
  writeExecutable(path.join(bin, 'getenforce'), '#!/bin/bash\nprintf "Enforcing\\n"\n');
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    const result = runDemo(['install', 'rel-a'], {
      PRL_DEMO_HOME: home,
      PATH_BIN: bin,
      DOCKER_RECORD: record,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /chcon -R -t container_file_t/);
    assert.equal(readFileSync(record, 'utf8'), '');
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('status says no host port is published', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    linkCurrent(home, 'rel-a');
    const quiet = runDemo(['status'], extra);
    assert.equal(quiet.status, 0, quiet.stderr);
    assert.match(quiet.stdout, /no host port is published/);
    assert.match(quiet.stdout, /3000\/tcp is inside a container/);
    const published = runDemo(['status'], { ...extra, DOCKER_PORTS: '0.0.0.0:8080->8080/tcp' });
    assert.notEqual(published.status, 0);
    assert.match(published.stderr, /stop:/);
    assert.equal(published.stdout.includes('no host port is published'), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('an update continues after a failed migrate', () => {
  const { home, record, bin } = makeHome();
  const extra = { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record };
  try {
    writePrivateEnv(home);
    seedRelease(home, 'rel-a');
    seedRelease(home, 'rel-b');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    const stopped = runDemo(['update', 'rel-b'], { ...extra, DOCKER_FAIL_SUBSTR: '--no-deps migrate' });
    assert.notEqual(stopped.status, 0);
    assert.match(stopped.stderr, /stop:/);
    const state = readFileSync(path.join(home, 'update-state'), 'utf8');
    assert.match(state, /done=config,backup/);
    assert.equal(state.includes('switch'), false);
    assert.equal(existsSync(path.join(home, 'previous-release')), false);
    const continued = runDemo(['update', 'rel-b'], extra);
    assert.equal(continued.status, 0, continued.stderr);
    assert.equal(readFileSync(path.join(home, 'previous-release'), 'utf8').trim(), 'rel-a');
    assert.equal(readCurrent(home), 'rel-b');
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('demo-release.sh transfers nothing when a gate fails', () => {
  const bin = mkdtempSync(path.join(tmpdir(), 'prl-rel-'));
  const sshLog = path.join(bin, 'ssh-log');
  writeFileSync(sshLog, '');
  writeExecutable(
    path.join(bin, 'pnpm'),
    `#!/bin/bash
if [ "\${1:-}" = run ] && [ "\${2:-}" = security:image-provenance ]; then
  exit 0
fi
if [ "\${1:-}" = run ] && [ "\${2:-}" = security:containers ]; then
  printf 'stub: security:containers refused\\n' >&2
  exit 1
fi
printf 'stub pnpm unexpected: %s\\n' "$*" >&2
exit 1
`,
  );
  writeExecutable(
    path.join(bin, 'ssh'),
    `#!/bin/bash
printf '%s\\n' "$*" >> ${JSON.stringify(sshLog)}
exit 0
`,
  );
  writeExecutable(
    path.join(bin, 'scp'),
    `#!/bin/bash
printf '%s\\n' "$*" >> ${JSON.stringify(sshLog)}
exit 0
`,
  );
  const result = spawnSync('/bin/bash', [demoRelease, 'prl-rehearse-r5'], {
    encoding: 'utf8',
    cwd: repo,
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
  try {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /stop:/);
    assert.match(result.stderr, /security:containers/);
    assert.match(result.stderr, /nothing was transferred/);
    assert.equal(readFileSync(sshLog, 'utf8'), '');
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

function runDemoAsync(args, extra) {
  return new Promise((resolve) => {
    const child = spawn(vpsBash, [prlDemo, ...args], { env: demoEnv(extra), cwd: repo });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdin.end(extra.input ?? '');
    child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

function resetCounters(record) {
  for (const suffix of ['.calls', '.state', '.once']) rmSync(`${record}${suffix}`, { force: true });
  writeFileSync(record, '');
}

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
  { name: 'resume', setup: [['install', 'rel-a']], args: ['resume'] },
  { name: 'status', setup: [['install', 'rel-a']], args: ['status'] },
  { name: 'logs', setup: [['install', 'rel-a']], args: ['logs', 'api'] },
];

async function prepared(scenario) {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  writePrivateEnv(made.home);
  seedRelease(made.home, 'rel-a');
  seedRelease(made.home, 'rel-b');
  for (const step of scenario.setup) {
    const result = await runDemoAsync(step, extra);
    assert.equal(result.status, 0, `${scenario.name} setup ${step.join(' ')}\n${result.stderr}`);
  }
  resetCounters(made.record);
  return { ...made, extra };
}

// A copy of a prepared home, with current re-pointed into the copy, costs no install run.
function cloneHome(template) {
  const made = makeHome();
  cpSync(template.home, made.home, { recursive: true, verbatimSymlinks: true });
  const link = path.join(made.home, 'current');
  if (existsSync(path.join(template.home, 'current'))) {
    const name = path.basename(realpathSync(path.join(template.home, 'current')));
    rmSync(link, { force: true });
    symlinkSync(path.join(made.home, 'releases', name), link);
  }
  resetCounters(made.record);
  return { ...made, extra: { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record } };
}

function cleanup(made) {
  rmSync(made.home, { recursive: true, force: true });
  rmSync(made.bin, { recursive: true, force: true });
}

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

test('failing any docker call stops by step name, and the same command then finishes', async () => {
  const jobs = [];
  const templates = [];
  for (const scenario of scenarios) {
    const template = await prepared(scenario);
    templates.push(template);
    const green = cloneHome(template);
    let calls;
    try {
      const result = await runDemoAsync(scenario.args, green.extra);
      assert.equal(result.status, 0, `${scenario.name}\n${result.stderr}`);
      calls = Number(readFileSync(`${green.record}.calls`, 'utf8').trim());
    } finally {
      cleanup(green);
    }
    assert.ok(calls >= 1, `${scenario.name} made no docker call`);
    for (let at = 1; at <= calls; at += 1) {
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
          assert.doesNotMatch(failed.stdout, /^done:/m, label);
          resetCounters(made.record);
          const again = await runDemoAsync(scenario.args, made.extra);
          assert.equal(again.status, 0, `${scenario.name} retry after call ${at}\n${again.stderr}`);
          assert.match(again.stdout, /^done:/m);
          return 1;
        } finally {
          cleanup(made);
        }
      });
    }
  }
  try {
    const done = await pooled(jobs, 6);
    assert.ok(done.length >= scenarios.length, 'a sweep of nothing is not a pass');
  } finally {
    for (const template of templates) cleanup(template);
  }
});

test('no compose exec or run, and no pull, reads the command stdin', async () => {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  try {
    const answers = `${tokenMarker}\nhttps://poker-risk-lab.example.com\nOp\nowner@example.com\nap-sydney\n`;
    const setup = await runDemoAsync(['setup'], { ...extra, input: answers });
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
    ];
    for (const step of steps) {
      const result = await runDemoAsync(step, { ...extra, input: 'STDIN-SENTINEL\n'.repeat(64) });
      assert.equal(result.status, 0, `${step.join(' ')}\n${result.stderr}`);
    }
    assert.match(readFileSync(made.record, 'utf8'), / exec /);
    const leaked = existsSync(`${made.record}.stdin`) ? readFileSync(`${made.record}.stdin`, 'utf8') : '';
    assert.equal(leaked, '');
  } finally {
    cleanup(made);
  }
});

test('no secret reaches docker argv or output across every command', async () => {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  try {
    const answers = `${tokenMarker}\nhttps://poker-risk-lab.example.com\nOp\nowner@example.com\nap-sydney\n`;
    let text = '';
    const setup = await runDemoAsync(['setup'], { ...extra, input: answers });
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
      const result = await runDemoAsync(step, extra);
      assert.equal(result.status, 0, `${step.join(' ')}\n${result.stderr}`);
      text += result.stdout + result.stderr;
    }
    const trace = readFileSync(made.record, 'utf8');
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
        env: demoEnv({
          PRL_DEMO_HOME: made.home,
          PATH_BIN: made.bin,
          DOCKER_RECORD: made.record,
          DOCKER_SLEEP: '2',
          DOCKER_SLEEP_ON: '--no-deps migrate',
        }),
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.stdin.end();
      const closed = new Promise((resolve) => child.on('close', (status) => resolve(status)));
      const deadline = Date.now() + 10000;
      while (!readFileSync(made.record, 'utf8').includes('--no-deps migrate')) {
        if (Date.now() > deadline) throw new Error('the migrate job never started');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      child.kill(signal);
      const status = await closed;
      assert.notEqual(status, 0);
      const trace = readFileSync(made.record, 'utf8');
      const migrateAt = trace.indexOf('--no-deps migrate');
      // The record is %q-quoted, so the SQL appears with escaped spaces.
      assert.ok(
        trace.indexOf('REVOKE\\ CREATE\\ ON\\ DATABASE\\ prl\\ FROM\\ prl_migrator', migrateAt) > migrateAt,
        trace,
      );
      assert.ok(trace.indexOf('has_database_privilege', migrateAt) > migrateAt, trace);
      assert.equal(existsSync(path.join(made.home, '.lock')), false);
      const said = signal === 'SIGHUP' ? readFileSync(path.join(made.home, 'hangup.log'), 'utf8') : stderr;
      assert.match(said, /stop: migrate was/);
    } finally {
      cleanup(made);
    }
  });
}

test('a rollback after a switched update clears that update', () => {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  try {
    writePrivateEnv(made.home);
    seedRelease(made.home, 'rel-a');
    seedRelease(made.home, 'rel-b');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    const stopped = runDemo(['update', 'rel-b'], {
      ...extra,
      DOCKER_FAIL_SUBSTR: 'up -d --wait api web proxy',
      DOCKER_FAIL_ONCE: '1',
    });
    assert.notEqual(stopped.status, 0);
    assert.equal(readCurrent(made.home), 'rel-b');
    assert.match(readFileSync(path.join(made.home, 'update-state'), 'utf8'), /switch/);
    const other = runDemo(['update', 'rel-a'], extra);
    assert.notEqual(other.status, 0);
    assert.match(other.stderr, /already moved current/);
    const back = runDemo(['rollback'], extra);
    assert.equal(back.status, 0, back.stderr);
    assert.equal(readCurrent(made.home), 'rel-a');
    assert.equal(existsSync(path.join(made.home, 'update-state')), false);
    resetCounters(made.record);
    const forward = runDemo(['update', 'rel-b'], extra);
    assert.equal(forward.status, 0, forward.stderr);
    assert.equal(readCurrent(made.home), 'rel-b');
    assert.equal(readFileSync(path.join(made.home, 'previous-release'), 'utf8').trim(), 'rel-a');
    assert.match(readFileSync(made.record, 'utf8'), /--no-deps migrate/);
  } finally {
    cleanup(made);
  }
});

test('an update that stopped before the switch blocks rollback and can be replaced', () => {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  try {
    writePrivateEnv(made.home);
    seedRelease(made.home, 'rel-a');
    seedRelease(made.home, 'rel-b');
    seedRelease(made.home, 'rel-c');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    assert.equal(runDemo(['update', 'rel-b'], extra).status, 0);
    const stopped = runDemo(['update', 'rel-c'], { ...extra, DOCKER_FAIL_SUBSTR: '--no-deps migrate' });
    assert.notEqual(stopped.status, 0);
    const refused = runDemo(['rollback'], extra);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /stopped before it moved current/);
    assert.equal(readCurrent(made.home), 'rel-b');
    assert.equal(existsSync(path.join(made.home, 'rollback-state')), false);
    rmSync(path.join(made.home, 'releases', 'rel-a'), { recursive: true });
    seedRelease(made.home, 'rel-d');
    const replaced = runDemo(['update', 'rel-d'], extra);
    assert.equal(replaced.status, 0, replaced.stderr);
    assert.match(replaced.stdout, /replacing the unfinished update to rel-c; rel-b is still running/);
    assert.equal(readCurrent(made.home), 'rel-d');
    assert.equal(readFileSync(path.join(made.home, 'previous-release'), 'utf8').trim(), 'rel-b');
  } finally {
    cleanup(made);
  }
});

test('update refuses while a rollback is unfinished', () => {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  try {
    writePrivateEnv(made.home);
    seedRelease(made.home, 'rel-a');
    seedRelease(made.home, 'rel-b');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    assert.equal(runDemo(['update', 'rel-b'], extra).status, 0);
    const stopped = runDemo(['rollback'], {
      ...extra,
      DOCKER_FAIL_SUBSTR: 'up -d --wait api web proxy',
      DOCKER_FAIL_ONCE: '1',
    });
    assert.notEqual(stopped.status, 0);
    const refused = runDemo(['update', 'rel-b'], extra);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /a rollback to rel-a is unfinished/);
    assert.equal(readCurrent(made.home), 'rel-a');
  } finally {
    cleanup(made);
  }
});

test('publish stops when the connector restarts', () => {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  try {
    writePrivateEnv(made.home);
    seedRelease(made.home, 'rel-a');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    const restarting = runDemo(['publish'], { ...extra, DOCKER_CONNECTOR_RESTARTS: '1' });
    assert.notEqual(restarting.status, 0);
    assert.deepEqual(stopLines(restarting.stderr), ['stop: connector failed']);
    assert.match(restarting.stderr, /TUNNEL_TOKEN/);
    assert.doesNotMatch(restarting.stdout, /^done:/m);
    resetCounters(made.record);
    const running = runDemo(['publish'], extra);
    assert.equal(running.status, 0, running.stderr);
    assert.match(running.stdout, /done: connector is running at 172\.30\.245\.2/);
  } finally {
    cleanup(made);
  }
});

test('status names the transferred release when nothing is current', () => {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  try {
    writePrivateEnv(made.home);
    seedRelease(made.home, '20261201T000000Z-aaaaaaaaaaaa');
    seedRelease(made.home, '20261219T000000Z-bbbbbbbbbbbb');
    const result = runDemo(['status'], extra);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /transferred: 20261201T000000Z-aaaaaaaaaaaa/);
    assert.match(
      result.stderr,
      /next: run: bash "\$\{PRL_DEMO_HOME:-\$HOME\/prl-demo\}\/prl-demo.sh" install 20261219T000000Z-bbbbbbbbbbbb/,
    );
  } finally {
    cleanup(made);
  }
});

test('install of an unknown id on a fresh home changes nothing', () => {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  try {
    writePrivateEnv(made.home);
    const result = runDemo(['install', 'no-such'], extra);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /refusing: no images.env for release no-such/);
    assert.equal(existsSync(path.join(made.home, 'current')), false);
    assert.equal(readFileSync(made.record, 'utf8'), '');
  } finally {
    cleanup(made);
  }
});

for (const [label, body] of [
  ['fails', '#!/bin/bash\nexit 1\n'],
  ['prints a short value', '#!/bin/bash\nprintf "abc\\n"\n'],
]) {
  test(`setup writes nothing when openssl ${label}`, () => {
    const made = makeHome();
    writeExecutable(path.join(made.bin, 'openssl'), body);
    try {
      const result = runDemo(['setup'], {
        PRL_DEMO_HOME: made.home,
        PATH_BIN: made.bin,
        DOCKER_RECORD: made.record,
        input: `${tokenMarker}\nhttps://poker-risk-lab.example.com\nOp\nowner@example.com\nap-sydney\n`,
      });
      assert.notEqual(result.status, 0);
      assert.deepEqual(stopLines(result.stderr), ['stop: passwords failed']);
      assert.equal(existsSync(path.join(made.home, 'demo.env')), false);
      assert.equal(existsSync(path.join(made.home, 'tunnel.env')), false);
    } finally {
      cleanup(made);
    }
  });
}

function releaseStubs(provenanceStatus) {
  const bin = mkdtempSync(path.join(tmpdir(), 'prl-rel-'));
  const sshLog = path.join(bin, 'ssh-log');
  writeFileSync(sshLog, '');
  writeExecutable(
    path.join(bin, 'pnpm'),
    `#!/bin/bash
if [ "\${1:-}" = run ] && [ "\${2:-}" = security:image-provenance ]; then
  exit ${provenanceStatus}
fi
if [ "\${1:-}" = run ] && [ "\${2:-}" = security:containers ]; then
  exit 0
fi
exit 1
`,
  );
  for (const name of ['ssh', 'scp']) {
    writeExecutable(path.join(bin, name), `#!/bin/bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(sshLog)}\n`);
  }
  return { bin, sshLog };
}

test('demo-release.sh refuses a failing provenance gate and extra arguments', () => {
  const { bin, sshLog } = releaseStubs(1);
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  try {
    const failed = spawnSync('/bin/bash', [demoRelease, 'prl-vps'], { encoding: 'utf8', cwd: repo, env });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /stop: a release gate failed \(security:image-provenance/);
    const extraArg = spawnSync('/bin/bash', [demoRelease, 'prl-vps', '--skip-scan'], {
      encoding: 'utf8',
      cwd: repo,
      env,
    });
    assert.notEqual(extraArg.status, 0);
    assert.match(extraArg.stderr, /stop: usage: demo-release.sh <ssh-alias>/);
    assert.equal(readFileSync(sshLog, 'utf8'), '');
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test('a second install keeps the proxy config file the proxy has mounted', () => {
  const made = makeHome();
  const extra = { PRL_DEMO_HOME: made.home, PATH_BIN: made.bin, DOCKER_RECORD: made.record };
  try {
    writePrivateEnv(made.home);
    const dir = seedRelease(made.home, 'rel-a');
    const conf = path.join(dir, 'demo-nginx.conf');
    assert.equal(runDemo(['install', 'rel-a'], extra).status, 0);
    assert.match(readFileSync(made.record, 'utf8'), /--force-recreate proxy/);
    const inode = statSync(conf).ino;
    resetCounters(made.record);
    const again = runDemo(['install', 'rel-a'], extra);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(statSync(conf).ino, inode);
    assert.doesNotMatch(readFileSync(made.record, 'utf8'), /--force-recreate/);
    const env = readFileSync(path.join(made.home, 'demo.env'), 'utf8');
    writeFileSync(path.join(made.home, 'demo.env'), env.replace('172.30.245.2', '172.30.245.4'), {
      mode: 0o600,
    });
    resetCounters(made.record);
    const changed = runDemo(['install', 'rel-a'], extra);
    assert.equal(changed.status, 0, changed.stderr);
    assert.match(readFileSync(made.record, 'utf8'), /--force-recreate proxy/);
    const next = readFileSync(path.join(made.home, 'demo.env'), 'utf8');
    writeFileSync(path.join(made.home, 'demo.env'), next.replace('172.30.245.4', '172.30.245.5'), {
      mode: 0o600,
    });
    const stopped = runDemo(['install', 'rel-a'], { ...extra, DOCKER_FAIL_SUBSTR: '--no-deps migrate' });
    assert.notEqual(stopped.status, 0);
    resetCounters(made.record);
    const retried = runDemo(['install', 'rel-a'], extra);
    assert.equal(retried.status, 0, retried.stderr);
    assert.match(readFileSync(made.record, 'utf8'), /--force-recreate proxy/);
    assert.equal(existsSync(path.join(dir, '.proxy-config-changed')), false);
  } finally {
    cleanup(made);
  }
});

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function releaseRepo(withNotice) {
  const work = mkdtempSync(path.join(tmpdir(), 'prl-relrepo-'));
  mkdirSync(path.join(work, 'scripts/demo'), { recursive: true });
  mkdirSync(path.join(work, 'deploy/demo'), { recursive: true });
  mkdirSync(path.join(work, 'deploy/staging'), { recursive: true });
  mkdirSync(path.join(work, 'apps/web/src'), { recursive: true });
  cpSync(demoRelease, path.join(work, 'scripts/demo/demo-release.sh'));
  writeFileSync(path.join(work, 'deploy/demo/demo.yaml'), 'services: {}\n');
  const copy = withNotice
    ? 'Read this first\nIt is written for adults. It does not ask your age.\n'
    : 'Hello\n';
  writeFileSync(path.join(work, 'apps/web/src/notice.txt'), copy);
  git(work, 'init', '-q');
  git(work, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '.');
  git(work, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'fixture');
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
  return { work, record };
}

function runRelease(work, bin) {
  return spawnSync('/bin/bash', [path.join(work, 'scripts/demo/demo-release.sh'), 'prl-vps'], {
    encoding: 'utf8',
    cwd: work,
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
}

test('demo-release.sh reads the notice off the release commit and refuses a bad record or dirty tools', () => {
  const { bin, sshLog } = releaseStubs(0);
  writeExecutable(path.join(bin, 'curl'), '#!/bin/bash\nexit 0\n');
  const shows = releaseRepo(true);
  const hides = releaseRepo(false);
  try {
    // ssh is a stub that answers nothing, so the transfer stops; the notice lines come first.
    const withNotice = runRelease(shows.work, bin);
    assert.match(withNotice.stdout, /^this release shows the Read this first notice$/m);
    assert.match(withNotice.stdout, /^this release shows the adult sentence$/m);
    const without = runRelease(hides.work, bin);
    assert.match(without.stdout, /^this release does not show the Read this first notice$/m);
    assert.match(without.stdout, /^this release does not show the adult sentence$/m);
    writeFileSync(path.join(shows.work, 'deploy/demo/demo.yaml'), 'services: {edited: {}}\n');
    writeFileSync(sshLog, '');
    const dirty = runRelease(shows.work, bin);
    assert.notEqual(dirty.status, 0);
    assert.match(dirty.stderr, /stop: a release gate failed \(deploy-tools-dirty\)/);
    assert.equal(readFileSync(sshLog, 'utf8'), '');
    const bad = { ...hides.record, registry: 'registry.example.com' };
    writeFileSync(path.join(hides.work, 'deploy/staging/release-signatures.json'), JSON.stringify(bad));
    const badRecord = runRelease(hides.work, bin);
    assert.notEqual(badRecord.status, 0);
    assert.match(badRecord.stderr, /stop: a release gate failed \(release-record\)/);
    assert.equal(readFileSync(sshLog, 'utf8'), '');
  } finally {
    for (const dir of [bin, shows.work, hides.work]) rmSync(dir, { recursive: true, force: true });
  }
});
