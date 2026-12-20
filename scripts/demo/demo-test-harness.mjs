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
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const repo = path.resolve(here, '../..');
export const prlDemo = path.join(here, 'prl-demo.sh');
export const demoRelease = path.join(here, 'demo-release.sh');
export const tokenMarker = 'not-a-real-token-value';
const pinDigest = '1984c699f48667554b8249e4f4953bf3d217ec20a9f6974a3770fb79712087e4';

// CI's Ubuntu image provides bash 4.4 or newer at /bin/bash. This Mac does not.
const bashCandidates = [
  '/usr/local/opt/bash/bin/bash',
  '/opt/homebrew/bin/bash',
  '/usr/local/bin/bash',
  'bash',
];

export function bashVersion(bin) {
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

export function bashAtLeast44(info) {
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
export const vpsBash = vpsBashInfo.bin;

// Each answer has a DOCKER_* override, so a test can hand prl-demo.sh exactly the wrong value.
// Builtins only on the hot path: on macOS a fork costs more than the work.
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
n=0
if [ -f "$calls" ]; then
  read -r n < "$calls"
fi
n=$((n + 1))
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
    *"$DOCKER_SLEEP_ON"*) /bin/sleep "$DOCKER_SLEEP" </dev/null >/dev/null 2>&1 ;;
  esac
fi
got=
line=
drain() {
  while IFS= read -r line || [ -n "$line" ]; do
    got="$got$line
"
    line=
  done
}
if [ "$do_fail" -eq 1 ]; then
  drain
  if [ -n "\${DOCKER_FAIL_STDERR:-}" ]; then
    # @ENV_FILE@ is the last --env-file, so a message can name a temp file the test never sees.
    env_file=
    prev=
    for arg in "$@"; do
      [ "$prev" != --env-file ] || env_file=$arg
      prev=$arg
    done
    printf '%s\\n' "\${DOCKER_FAIL_STDERR//@ENV_FILE@/$env_file}" >&2
  fi
  exit 1
fi

# Sets host to the host path of a container path, without a subshell.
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
  host=$result
}

handle_inspect() {
  fmt=
  ids=
  while [ $# -gt 0 ]; do
    case "$1" in
      --format)
        fmt=$2
        shift 2
        ;;
      *)
        ids="$ids $1"
        shift
        ;;
    esac
  done
  case "$fmt" in
    *Config.Image*)
      if [ -n "\${DOCKER_IMAGE:-}" ]; then
        printf '%s\\n' "$DOCKER_IMAGE"
        return
      fi
      key=PRL_API_IMAGE
      case "$ids" in
        *web*) key=PRL_WEB_IMAGE ;;
      esac
      [ -f "$rec.dir" ] || return 0
      read -r dir < "$rec.dir"
      while IFS= read -r line; do
        case "$line" in
          "$key="*) printf '%s\\n' "\${line#*=}" ;;
        esac
      done < "$dir/images.env"
      ;;
    *IPAMConfig*)
      if [ -n "\${DOCKER_CONNECTOR_IP:-}" ]; then
        printf '%s \\n' "$DOCKER_CONNECTOR_IP"
      else
        sed -n 's/^PRL_DEMO_CONNECTOR_IP=//p' "\${PRL_DEMO_HOME:?}/demo.env"
      fi
      ;;
    *PortBindings*)
      first=1
      for id in $ids; do
        if [ "$first" -eq 1 ] && [ -n "\${DOCKER_BINDINGS:-}" ]; then
          printf '/%s %s {}\\n' "$id" "$DOCKER_BINDINGS"
        else
          printf '/%s {} {"3000/tcp":null}\\n' "$id"
        fi
        first=0
      done
      ;;
    *State.Status*)
      state_calls="$rec.state"
      k=0
      if [ -f "$state_calls" ]; then
        read -r k < "$state_calls"
      fi
      k=$((k + 1))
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
  count=0
  last=
  pattern='^[0-9]{4}_[a-z0-9]+(_[a-z0-9]+)*\\.sql$'
  for file in "$1"/db/migrations/*.sql; do
    [ -f "$file" ] || continue
    base=\${file##*/}
    if [[ $base =~ $pattern ]]; then
      count=$((count + 1))
      last=$base
    fi
  done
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
  printf '%s\\n' "$dir" > "$rec.dir"
  rest=" $* "
  case "$sub" in
    ps)
      case "$rest" in
        *' -q '*)
          svc=
          for svc in "$@"; do :; done
          printf 'cid-%s\\n' "$svc"
          ;;
        *Service*)
          for svc in postgres api web proxy connector; do
            state=running
            case " \${DOCKER_DOWN:-} " in
              *" $svc "*) state=exited ;;
            esac
            printf '%s %s\\n' "$svc" "$state"
          done
          ;;
        *)
          printf 'NAME STATUS\\nstub up\\n'
          ;;
      esac
      ;;
    exec|run)
      drain
      case "$got" in
        *STDIN-SENTINEL*) printf 'SENTINEL-READ %s\\n' "$sub" >> "$rec.stdin" ;;
      esac
      case "$rest" in
        *has_database_privilege*) printf '%s\\n' "\${DOCKER_DB_PRIV:-f}" ;;
        *has_schema_privilege*) printf '%s\\n' "\${DOCKER_SCHEMA_PRIV:-t|f}" ;;
        *current_database*)
          if [ -n "\${DOCKER_DB_LOGIN_FAIL:-}" ]; then
            printf 'psql: error: FATAL:  password authentication failed for user "prl_admin"\\n' >&2
            exit 2
          fi
          printf '%s\\n' "\${DOCKER_DB_NAME:-prl}"
          ;;
        *schema_migrations*)
          if [ -n "\${DOCKER_LEDGER:-}" ]; then
            printf '%s\\n' "$DOCKER_LEDGER"
          else
            ledger_of "$dir"
          fi
          ;;
        *pg_dump*) printf 'TABLE DATA stub\\n' ;;
        *pg_restore*)
          k=0
          while [ "$k" -lt "\${DOCKER_TABLE_DATA:-2}" ]; do
            printf 'TABLE DATA %s\\n' "$k"
            k=$((k + 1))
          done
          printf 'SCHEMA - prl\\n'
          ;;
        *http_code*) printf '%s\\n' "\${DOCKER_HTTP_CODE:-200}" ;;
        *'/api/v1/ready'*)
          if [ -n "\${DOCKER_READY:-}" ]; then
            printf '%s\\n' "$DOCKER_READY"
          else
            printf '{"status":"ready"}\\n'
          fi
          ;;
        *) ;;
      esac
      ;;
    *)
      drain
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
    drain
    exit 0
  fi
  host_of "$script"
  host_script=$host
  a1=
  if [ $# -ge 1 ]; then
    host_of "$1"
    a1=$host
  fi
  if [ -n "$a1" ]; then
    exec "\${DOCKER_NODE:?}" "$host_script" "$a1"
  fi
  exec "\${DOCKER_NODE:?}" "$host_script"
}

cmd=\${1:-}
shift || true
case "$cmd" in
  version)
    if [ -n "\${DOCKER_VERSION_ERR:-}" ]; then
      printf '%s\\n' "$DOCKER_VERSION_ERR" >&2
      exit 1
    fi
    printf '27.0.0\\n'
    ;;
  pull)
    drain
    if [ -n "$got" ]; then
      printf 'PULL-READ\\n' >> "$rec.stdin"
    fi
    ;;
  ps)
    # Only publish and resume make a connector, and they need current, so a home without current has
    # one only when DOCKER_LOST_CONNECTOR says the home lost its link. It runs until a docker stop
    # that DOCKER_STOP_IGNORED does not swallow.
    no_connector=\${DOCKER_NO_CONNECTOR:-}
    if [ -z "\${DOCKER_LOST_CONNECTOR:-}" ] && [ ! -e "\${PRL_DEMO_HOME:-$HOME/prl-demo}/current" ] &&
      [ ! -L "\${PRL_DEMO_HOME:-$HOME/prl-demo}/current" ]; then
      no_connector=1
    fi
    connector=running
    if [ -e "$rec.stopped" ] || [ -n "$no_connector" ]; then
      connector=exited
    fi
    case "$joined" in
      *com.docker.compose.service=api*)
        [ -n "\${DOCKER_NO_API:-}" ] || printf 'cid-api\\n'
        [ -z "\${DOCKER_TWO_API:-}" ] || printf 'cid-api-2\\n'
        ;;
      *com.docker.compose.service=connector*)
        if [ -n "$no_connector" ]; then
          :
        elif [ "$connector" = running ]; then
          printf 'cid-connector\\n'
        else
          case "$joined" in
            *' -a '*) printf 'cid-connector\\n' ;;
          esac
        fi
        ;;
      *'.Label'*)
        for svc in postgres api web proxy; do
          state=running
          case " \${DOCKER_DOWN:-} " in
            *" $svc "*) state=exited ;;
          esac
          printf '%s %s\\n' "$svc" "$state"
        done
        [ -n "$no_connector" ] || printf 'connector %s\\n' "$connector"
        ;;
      *)
        k=0
        while [ "$k" -lt "\${DOCKER_PS_COUNT:-5}" ]; do
          printf 'c%s\\n' "$k"
          k=$((k + 1))
        done
        ;;
    esac
    ;;
  stop)
    [ -n "\${DOCKER_STOP_IGNORED:-}" ] || : > "$rec.stopped"
    ;;
  volume)
    if [ -n "\${DOCKER_VOLUMES:-}" ]; then
      printf '%s\\n' "$DOCKER_VOLUMES"
    fi
    ;;
  network)
    if [ "\${1:-}" = ls ] && [ -n "\${DOCKER_NETWORKS:-}" ]; then
      printf '%s\\n' "$DOCKER_NETWORKS"
    fi
    ;;
  inspect) handle_inspect "$@" ;;
  run) handle_run "$@" ;;
  compose) handle_compose "$@" ;;
  *) exit 0 ;;
esac
`;

export function writeExecutable(file, body) {
  writeFileSync(file, body, { mode: 0o755 });
  chmodSync(file, 0o755);
}

function makeBin() {
  const bin = mkdtempSync(path.join(tmpdir(), 'prl-bin-'));
  writeExecutable(path.join(bin, 'docker'), dockerStub);
  // The connector watch sleeps between looks. The stub answers at once, so the wait is idle.
  writeExecutable(path.join(bin, 'sleep'), '#!/bin/bash\nexit 0\n');
  // Ahead of the host's own systemctl, so status prints the same lines on every machine. Like the
  // real one, is-enabled exits non-zero for a unit that is not enabled.
  writeExecutable(
    path.join(bin, 'systemctl'),
    `#!/bin/bash\nstate=\${DOCKER_BOOT_STATE:-enabled}\nprintf "%s\\n" "$state"\n[ "$state" = enabled ]\n`,
  );
  return bin;
}

// GNU timeout's shape, but it gives up after one second whatever it is asked, and logs each use
// with the flags it was given. The busybox shape refuses --foreground and exits with the child's status.
// termStatus is the status docker reports once TERMed: Compose measured 130, the CLI alone 143.
export function addTimeoutStub(made, { busybox = false, termStatus = 143 } = {}) {
  const flags = busybox ? '[ "$1" != --foreground ] || exit 1' : '[ "$1" = --foreground ] && shift';
  writeExecutable(
    path.join(made.bin, 'timeout'),
    `#!/bin/bash
printf '%s\\n' "$*" >> "\${DOCKER_RECORD:?}.timeout"
${flags}
shift
"$@" &
child=$!
( /bin/sleep 1; kill -TERM "$child" 2>/dev/null ) </dev/null >/dev/null 2>&1 &
watcher=$!
wait "$child"
status=$?
kill "$watcher" 2>/dev/null
${busybox ? `[ "$status" -ne 143 ] || exit ${termStatus}` : '[ "$status" -ne 143 ] || exit 124'}
exit "$status"
`,
  );
}

export function demoEnv(extra) {
  const env = {
    ...process.env,
    PATH: `${extra.PATH_BIN}${path.delimiter}${process.env.PATH}`,
    PRL_DEMO_HOME: extra.PRL_DEMO_HOME,
    PRL_DEMO_PROJECT: 'prl-unit',
    DOCKER_NODE: process.execPath,
  };
  for (const [key, value] of Object.entries(extra)) {
    if ((key.startsWith('DOCKER_') || key === 'SUDO_USER') && value !== undefined) env[key] = value;
  }
  return env;
}

export function runDemo(args, extra) {
  return spawnSync(vpsBash, [prlDemo, ...args], {
    encoding: 'utf8',
    env: demoEnv(extra),
    input: extra.input,
    cwd: repo,
  });
}

export function runDemoAsync(args, extra) {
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

export function seedRelease(home, id) {
  const dir = path.join(home, 'releases', id);
  for (const sub of [
    'deploy/staging',
    'deploy/demo',
    'scripts/demo',
    'db/roles',
    'db/migrations',
    'apps/api/scripts',
    'apps/api/src',
  ]) {
    mkdirSync(path.join(dir, sub), { recursive: true });
  }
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
    `PRL_API_IMAGE=example-api:${id}\nPRL_WEB_IMAGE=example-web:${id}\n`,
  );
  return dir;
}

export function writePrivateEnv(home) {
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

export function makeHome() {
  const home = mkdtempSync(path.join(tmpdir(), 'prl-demo-'));
  const record = path.join(home, 'docker-record');
  writeFileSync(record, '');
  const bin = makeBin();
  return { home, record, bin, extra: { PRL_DEMO_HOME: home, PATH_BIN: bin, DOCKER_RECORD: record } };
}

export function linkCurrent(home, id) {
  symlinkSync(path.join(home, 'releases', id), path.join(home, 'current'));
}

export function shellWords(line) {
  const parsed = spawnSync(vpsBash, ['-c', 'eval "set -- $1"; printf "%s\\0" "$@"', 'parse', line], {
    encoding: 'utf8',
  });
  assert.equal(parsed.status, 0, parsed.stderr);
  return parsed.stdout.split('\0').filter((word) => word.length > 0);
}

export function stopLines(stderr) {
  return stderr.split('\n').filter((line) => line.startsWith('stop:'));
}

export function nextLine(stderr) {
  return stderr.split('\n').find((line) => line.startsWith('next:')) ?? '';
}

export function readCurrent(home) {
  const link = path.join(home, 'current');
  if (!existsSync(link)) return '';
  return path.basename(realpathSync(link));
}

export function readPrevious(home) {
  const file = path.join(home, 'previous-release');
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
}

export function assertNoSecrets(text, secrets) {
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false);
  }
}

export function resetCounters(record) {
  for (const suffix of ['.calls', '.state', '.once', '.dir', '.stopped', '.timeout'])
    rmSync(`${record}${suffix}`, { force: true });
  writeFileSync(record, '');
}

export function cleanup(made) {
  rmSync(made.home, { recursive: true, force: true });
  rmSync(made.bin, { recursive: true, force: true });
}

// A home with demo.env, two releases and the given commands already run.
export async function prepared(setup, releases = ['rel-a', 'rel-b']) {
  const made = makeHome();
  writePrivateEnv(made.home);
  for (const id of releases) seedRelease(made.home, id);
  for (const step of setup) {
    const result = await runDemoAsync(step, made.extra);
    assert.equal(result.status, 0, `setup ${step.join(' ')}\n${result.stderr}`);
  }
  resetCounters(made.record);
  return made;
}

// A copy of a prepared home, with current re-pointed into the copy, costs no install run.
export function cloneHome(template) {
  const made = makeHome();
  cpSync(template.home, made.home, { recursive: true, verbatimSymlinks: true });
  const link = path.join(made.home, 'current');
  if (existsSync(path.join(template.home, 'current'))) {
    const name = path.basename(realpathSync(path.join(template.home, 'current')));
    rmSync(link, { force: true });
    symlinkSync(path.join(made.home, 'releases', name), link);
  }
  resetCounters(made.record);
  return made;
}
