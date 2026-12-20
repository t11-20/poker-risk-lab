#!/usr/bin/env bash
# One demo action per run. The release id and any update in progress live in files, so closing
# the terminal cannot drop them or point a later command at the wrong release.

# Checked before any bash-only syntax, so sh and an old bash both reach this line.
case "${BASH_VERSION:-}" in
  4.[4-9]* | [5-9].* | [1-9][0-9].*) ;;
  *)
    printf 'stop: prl-demo.sh needs bash 4.4 or newer\n' >&2
    printf 'next: run it with bash 4.4 or newer (this is bash %s)\n' "${BASH_VERSION:-unknown}" >&2
    exit 1
    ;;
esac

# -E runs the trap below for a failing command inside a function or $(...). Without it the shell
# exits with no stop: line, and a substitution whose first command fails looks like a success.
set -Eeuo pipefail

# Ledger filenames and the database sort agree only in the C locale.
export LC_ALL=C
# Every file this process creates stays private unless a later chmod says otherwise.
umask 077

CF_DIGEST='sha256:1984c699f48667554b8249e4f4953bf3d217ec20a9f6974a3770fb79712087e4'
CLOUDFLARED_IMAGE="cloudflare/cloudflared:2026.12.2@${CF_DIGEST}"
RUN='run: bash ~/prl-demo/prl-demo.sh'
# shellcheck disable=SC2016
RESTORE="pbpaste | ssh your-oracle-ssh-alias 'bash ~/prl-demo/prl-demo.sh restore-env'"
# The ${NAME:?} names of docker-compose.staging.yml and demo.yaml, less the two in images.env.
DEMO_ENV_KEYS=(
  CLOUDFLARED_IMAGE
  DEPLOYER_PASSWORD
  PRL_DEMO_CONNECTOR_IP
  PRL_DEMO_EDGE_SUBNET
  PRL_DEMO_PROXY_IP
  PRL_LEGAL_CONTACT
  PRL_LEGAL_HOSTING_REGION
  PRL_LEGAL_OPERATOR
  PRL_STAGING_API_DB_PASSWORD
  PRL_STAGING_API_DB_USER
  PRL_STAGING_DB_NAME
  PRL_STAGING_DB_PORT
  PRL_STAGING_DB_SUPERUSER
  PRL_STAGING_DB_SUPERUSER_PASSWORD
  PRL_STAGING_HTTPS_PORT
  PRL_STAGING_LOG_LEVEL
  PRL_STAGING_METRICS_TOKEN
  PRL_STAGING_PUBLIC_ORIGIN
  PRL_STAGING_SESSION_COOKIE_SECRET
)

STEP='prl-demo'
NEXT='read the lines above, fix the cause, and run the same command again'
locked=0
lock_dir=''
migrate_needs_revoke=0
migrate_dir=''
allow_schema=0
apply_prune=0
log_service=''
backup_path=''
partial_backup=''
restore_tmp=''
restore_name=''
replace_env=0
demo_home=''
project=''
connector_seen=0
glanced=0
api_count=0
api_image=''
running_release=''
compose_env=''
compose_runner=docker
NEXT_HUNG=''

on_err() {
  local code=$?
  trap - ERR
  if [ "$code" -eq 0 ]; then
    code=1
  fi
  # A substitution has its own trap. Leaving it quiet means the parent prints one stop line.
  if [ "${BASH_SUBSHELL:-0}" -gt 0 ]; then
    exit "$code"
  fi
  # timeout exits 124, and a daemon that is running but hung is not fixed by starting it.
  if [ "$code" -eq 124 ] && [ -n "$NEXT_HUNG" ]; then
    NEXT=$NEXT_HUNG
  fi
  printf 'stop: %s failed\n' "$STEP" >&2
  printf 'next: %s\n' "$NEXT" >&2
  exit "$code"
}

finish() {
  local code=$?
  trap - ERR
  set +e
  if [ "$migrate_needs_revoke" -eq 1 ]; then
    if revoke_bootstrap; then
      rm -f "$demo_home/migrating"
    else
      printf 'stop: bootstrap revoke failed\n' >&2
      printf 'next: %s revoke\n' "$RUN" >&2
      code=1
    fi
    migrate_needs_revoke=0
  fi
  if [ -n "$partial_backup" ]; then
    rm -f "$partial_backup"
  fi
  if [ -n "$restore_tmp" ]; then
    rm -f "$restore_tmp"
  fi
  if [ "$locked" -eq 1 ]; then
    rm -rf "$lock_dir"
    locked=0
  fi
  exit "$code"
}

# A cut-short pause may have left the connector running, so its next step is the one at Cloudflare.
signal_next() {
  if [ "$STEP" = pause ]; then
    printf 'next: the connector may still run; disable the route in Cloudflare now, then %s\n' \
      'run pause again' >&2
  else
    printf 'next: run the same command again\n' >&2
  fi
}

on_hangup() {
  # The terminal is gone. The revoke in finish still runs, and its lines go to a private file.
  if [ -n "$demo_home" ] && [ -d "$demo_home" ]; then
    exec >>"$demo_home/hangup.log" 2>&1 </dev/null
  else
    exec >/dev/null 2>&1 </dev/null
  fi
  printf 'stop: %s was interrupted by a hangup\n' "$STEP" >&2
  signal_next
  exit 129
}

trap on_err ERR
trap finish EXIT
# Each signal still runs finish, which revokes. These name the step that was cut short.
trap on_hangup HUP
trap 'printf "stop: %s was interrupted\n" "$STEP" >&2; signal_next; exit 130' INT
trap 'printf "stop: %s was stopped\n" "$STEP" >&2; signal_next; exit 143' TERM

stop() {
  printf 'stop: %s\n' "$1" >&2
  printf 'next: %s\n' "$2" >&2
  exit 1
}

done_line() {
  printf 'done: %s\n' "$1"
}

quoted() {
  printf '%q' "$1"
}

# Step 7 saves the copies, and it comes after the first install has finished. A connector
# container counts too: only publish and resume make one, and the home's files can be lost.
ever_installed() {
  [ "$connector_seen" -eq 1 ] || [ -e "$demo_home/current" ] || [ -L "$demo_home/current" ] ||
    [ -f "$demo_home/previous-release" ] || compgen -G "$demo_home/backups/prl-*.dump" >/dev/null
}

# Only to choose a line to print, so a Docker that does not answer leaves the home's files to decide.
# Once per run: a second look under the lock would cost a second timeout against a hung daemon.
glance_for_connector() {
  local ids
  if [ "$glanced" -eq 1 ]; then
    return 0
  fi
  glanced=1
  if ! ever_installed && ids=$(connector_ids -a 2>/dev/null) && [ -n "$ids" ]; then
    connector_seen=1
  fi
}

# Sets connector_seen from Docker. A Docker that does not answer stops the command, because the
# commands that ask would otherwise go on to discard or replace the database.
look_for_connector() {
  local ids
  ids=$(connector_ids -a)
  if [ -n "$ids" ]; then
    connector_seen=1
  fi
}

restore_line() {
  if [ "$1" = demo.env ]; then
    printf '%s\n' "$RESTORE"
  else
    printf "%s %s'\n" "${RESTORE%\'}" "$1"
  fi
}

# The one way back from a demo.env that is lost, damaged or not the one the database was made with.
restore_env_next() {
  local name=${1:-demo.env}
  glance_for_connector
  if ever_installed; then
    printf 'on the Mac, copy the %s note you saved at step 7 of the guide, then run: %s\n' "$name" \
      "$(restore_line "$name")"
  else
    printf '%s setup --replace, which writes new files; no install has finished, so none was saved\n' "$RUN"
  fi
}

usage() {
  local names='setup|install|update|rollback|status|publish|pause|resume|logs|backup|prune|revoke'
  names="$names|restore-env|discard-database"
  stop "usage: prl-demo.sh <$names>" "$RUN status"
}

file_mode() {
  local mode
  # GNU stat and BSD stat do not share a flag for the permission bits.
  if mode=$(stat -c %a "$1" 2>/dev/null); then
    printf '%s\n' "$mode"
    return 0
  fi
  stat -f %OLp "$1"
}

require_mode_600() {
  local mode
  mode=$(file_mode "$1")
  case "$mode" in
    600 | 0600) ;;
    *)
      stop "$1 is mode $mode, not 0600" "run: chmod 600 $(quoted "$1"), then run the same command again"
      ;;
  esac
}

env_value() {
  local key=$1 file=$2 line
  line=$(sed -n "s/^${key}=//p" "$file")
  line=${line%$'\r'}
  line=${line#\"}
  line=${line%\"}
  line=${line#\'}
  line=${line%\'}
  printf '%s\n' "$line"
}

resolve_home() {
  local self want fix
  if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ]; then
    fix='if the line starts with sudo, run it without sudo; in a root shell (sudo -i), run exit,'
    stop "prl-demo.sh is running as root through sudo, for $SUDO_USER; root has another HOME" \
      "$fix then run the line again as $SUDO_USER"
  fi
  if [ -n "${PRL_DEMO_HOME:-}" ]; then
    case "$PRL_DEMO_HOME" in
      /*) demo_home=$PRL_DEMO_HOME ;;
      *)
        stop 'PRL_DEMO_HOME must be an absolute path' \
          'run: unset PRL_DEMO_HOME, then run the same command again'
        ;;
    esac
  else
    demo_home=$HOME/prl-demo
  fi
  # The tests point PRL_DEMO_HOME at a scratch home. A transferred copy acts only on its own home,
  # because an ssh command does not read the startup file that sets the variable for a login.
  self=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  if [ -d "$self/releases" ]; then
    want=$demo_home
    if [ -d "$want" ]; then
      want=$(cd -P "$want" && pwd)
    fi
    if [ "$want" != "$self" ]; then
      if [ -n "${PRL_DEMO_HOME:-}" ]; then
        fix='run: unset PRL_DEMO_HOME, remove the line that sets it from ~/.bashrc or ~/.profile,'
        stop "PRL_DEMO_HOME is $(quoted "$PRL_DEMO_HOME"), but this prl-demo.sh is the one in $self" \
          "$fix then run the same command again"
      fi
      stop "this prl-demo.sh is in $self, not in this user's ~/prl-demo" \
        "log in as the user whose home is $(dirname "$self"), then run the same command again"
    fi
  fi
  project=${PRL_DEMO_PROJECT:-prl-demo}
  case "$project" in
    '' | -* | *[!a-z0-9_-]*)
      stop "PRL_DEMO_PROJECT $(quoted "$project") is not a compose project name" \
        'unset it or set a short name such as prl-demo'
      ;;
  esac
}

proc_start() {
  ps -o lstart= -p "$1" 2>/dev/null || true
}

# While another command holds the lock, pause cannot stop the connector, so the route goes first.
lock_wait() {
  if [ "$STEP" = pause ]; then
    stop "$1" "disable the route in Cloudflare now; then $2"
  fi
  stop "$1" "$2"
}

# A lock that cannot be made is not another command running. docker stop is safe to repeat, so
# pause goes on without it; every other command stops.
lock_unmade() {
  if [ "$STEP" = pause ]; then
    printf 'note: %s, so pause goes on without the lock\n' "$1" >&2
    return 0
  fi
  stop "lock failed: $1" \
    "check that $(quoted "$demo_home") belongs to $(id -un) and df -h ~ shows free space; run it again"
}

acquire_lock() {
  lock_dir=$demo_home/.lock
  local attempt=0 holder started born now
  while [ "$attempt" -lt 3 ]; do
    if mkdir "$lock_dir" 2>/dev/null; then
      locked=1
      # The start time tells this process from a later one that was given the same pid.
      if printf '%s\n%s\n' "$$" "$(proc_start "$$")" 2>/dev/null > "$lock_dir/pid"; then
        return 0
      fi
      lock_unmade "the pid file in $lock_dir could not be written"
      return 0
    fi
    attempt=$((attempt + 1))
    if [ ! -d "$lock_dir" ]; then
      # Gone between two looks means its holder just finished. Gone twice means mkdir itself fails.
      if [ "$attempt" -ge 2 ]; then
        lock_unmade "$lock_dir could not be created"
        return 0
      fi
      continue
    fi
    holder=$(sed -n '1p' "$lock_dir/pid" 2>/dev/null || true)
    started=$(sed -n '2p' "$lock_dir/pid" 2>/dev/null || true)
    if [ -z "$holder" ]; then
      # The directory exists before its pid file. Removing it here would run two commands.
      now=$(date +%s)
      born=$(stat -c %Y "$lock_dir" 2>/dev/null || stat -f %m "$lock_dir" 2>/dev/null || true)
      if [ -z "$born" ]; then
        continue
      fi
      if [ $((now - born)) -lt 15 ]; then
        lock_wait 'lock failed' 'another prl-demo.sh is starting; wait, then run the same command again'
      fi
    elif kill -0 "$holder" 2>/dev/null && [ "$(proc_start "$holder")" = "$started" ]; then
      lock_wait "lock failed: pid $holder is running prl-demo.sh" \
        "wait for it to finish; if ps -fp $holder shows no prl-demo.sh, run: rm -rf $(quoted "$lock_dir")"
    fi
    # Checked first: rm -rf would take the pid file and leave a lock that looks newly made.
    if [ ! -w "$demo_home" ] || ! rm -rf "$lock_dir" 2>/dev/null; then
      lock_unmade "$lock_dir is left by a command that has ended, and could not be removed"
      return 0
    fi
  done
  lock_wait 'lock failed' 'wait, then run the same command again'
}

need_demo() {
  if [ ! -d "$demo_home" ]; then
    stop 'no demo directory' "$RUN setup"
  fi
  if [ "$locked" -eq 0 ]; then
    acquire_lock
  fi
}

require_docker() {
  local out
  if out=$(docker version --format '{{.Server.Version}}' 2>&1 </dev/null); then
    return 0
  fi
  printf '%s\n' "$out" >&2
  case "$out" in
    *'permission denied'*)
      # shellcheck disable=SC2016
      stop 'Docker refused this user (permission denied on its socket)' \
        'run: sudo usermod -aG docker "$USER", log out and back in, then run the same line without sudo'
      ;;
  esac
  stop 'Docker is not answering' 'run: sudo systemctl start docker, then run the same command again'
}

compose_in() {
  local dir=$1
  shift
  "$compose_runner" compose -p "$project" --project-directory "$dir" \
    --env-file "$dir/images.env" --env-file "${compose_env:-$demo_home/demo.env}" \
    -f "$dir/docker-compose.staging.yml" -f "$dir/demo.yaml" "$@"
}

psql_c() {
  local dir=$1
  shift
  compose_in "$dir" exec -T postgres sh -ec \
    'export PGPASSWORD="$POSTGRES_PASSWORD"
     exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' \
    sh "$@" </dev/null
}

psql_at() {
  local dir=$1
  shift
  compose_in "$dir" exec -T postgres sh -ec \
    'export PGPASSWORD="$POSTGRES_PASSWORD"
     exec psql -X -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' \
    sh "$@" </dev/null
}

psql_sql() {
  local dir=$1
  compose_in "$dir" exec -T postgres sh -ec \
    'export PGPASSWORD="$POSTGRES_PASSWORD"
     exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
    sh
}

revoke_bootstrap() {
  local still
  if [ -z "$migrate_dir" ]; then
    return 0
  fi
  psql_c "$migrate_dir" -c 'REVOKE CREATE ON DATABASE prl FROM prl_migrator;'
  # Database privilege is defined before schema prl exists. The schema check is not.
  still=$(psql_at "$migrate_dir" -c "SELECT has_database_privilege('prl_migrator', 'prl', 'CREATE');")
  still=${still%$'\r'}
  [ "$still" = 'f' ]
}

require_id() {
  case "$1" in
    '' | -* | *[!A-Za-z0-9._-]*)
      stop "refusing: release id $(quoted "$1") is not a single name" \
        "$RUN status, which lists the releases on this host"
      ;;
  esac
}

release_dir() {
  printf '%s/releases/%s\n' "$demo_home" "$1"
}

require_images() {
  local dir
  dir=$(release_dir "$1")
  if [ ! -f "$dir/images.env" ]; then
    stop "refusing: release $1 was never transferred to this host" \
      "$RUN status, which lists the releases that were, then use the line for one of them"
  fi
}

running_id() {
  basename "$(cd -P "$demo_home/current" && pwd)"
}

# Prints why a file is not a usable env file, or nothing. Never prints a value: pasted text that
# is not the note may be some other secret. Stricter than Compose, which reads a quote that does not
# close on its line into the next lines, and takes the last of two lines that set one name.
env_file_problem() {
  local file=$1 n=0 line key value quote label
  shift
  local -A filled=() first=() wanted=()
  for key in "$@"; do
    wanted[$key]=1
  done
  if [ ! -s "$file" ]; then
    printf 'it is empty\n'
    return 0
  fi
  # The || clause keeps a last line with no newline, which is how a pasted note usually ends.
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    line=${line%$'\r'}
    case "$line" in
      '' | '#'*) continue ;;
    esac
    if ! [[ $line =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; then
      printf 'line %s is not NAME=value\n' "$n"
      return 0
    fi
    key=${line%%=*}
    value=${line#*=}
    # Only a name the demo needs is printed: a name in pasted text may be part of some other secret.
    label="line $n"
    if [ -n "${wanted[$key]:-}" ]; then
      label="line $n, $key,"
    fi
    if [ -n "${first[$key]:-}" ]; then
      printf '%s repeats a name set on line %s\n' "$label" "${first[$key]}"
      return 0
    fi
    first[$key]=$n
    case "$value" in
      \"* | \'*)
        quote=${value:0:1}
        value=${value:1}
        value=${value%"${value##*[![:blank:]]}"}
        if [ "${value%"$quote"}" = "$value" ]; then
          case "$value" in
            *"$quote"*) printf '%s has text after its closing quote\n' "$label" ;;
            *) printf '%s opens a quote that does not close on that line\n' "$label" ;;
          esac
          return 0
        fi
        value=${value%"$quote"}
        case "$value" in
          *"$quote"*)
            printf '%s has a quote inside its quoted value\n' "$label"
            return 0
            ;;
        esac
        ;;
    esac
    if [ -n "$value" ]; then
      filled[$key]=1
    fi
  done < "$file"
  for key in "$@"; do
    if [ -z "${filled[$key]:-}" ]; then
      printf 'it has no value for %s\n' "$key"
      return 0
    fi
  done
}

# Sets env_problem and env_fix for one of the two private files; env_problem empty means usable.
check_env_file() {
  local name=$1 file=$demo_home/$1 mode
  env_problem=''
  env_fix=''
  if [ ! -e "$file" ]; then
    env_problem="$name is missing"
  elif [ ! -f "$file" ]; then
    env_problem="$name is not a file"
    env_fix="$(restore_env_next "$name")"
    return 0
  elif [ ! -O "$file" ]; then
    env_problem="$name belongs to another user, not $(id -un)"
    env_fix="run: sudo chown $(id -un) $(quoted "$file"), then run the same command again"
    return 0
  else
    mode=$(file_mode "$file")
    case "$mode" in
      600 | 0600) ;;
      *)
        env_problem="$file is mode $mode, not 0600"
        env_fix="run: chmod 600 $(quoted "$file"), then run the same command again"
        return 0
        ;;
    esac
    if [ "$name" = demo.env ]; then
      env_problem=$(env_file_problem "$file" "${DEMO_ENV_KEYS[@]}")
    else
      env_problem=$(env_file_problem "$file" TUNNEL_TOKEN)
    fi
    if [ -n "$env_problem" ]; then
      env_problem="$name is unusable: $env_problem"
    fi
  fi
  # An appended line is the owner's own edit, so the fix keeps it rather than restoring a copy.
  if [[ $env_problem =~ line\ ([0-9]+).*repeats\ a\ name\ set\ on\ line\ ([0-9]+)$ ]]; then
    env_fix="edit $(quoted "$file"), keep the one you want of lines ${BASH_REMATCH[2]} and"
    env_fix="$env_fix ${BASH_REMATCH[1]} and delete the other, then run the same command again"
  elif [ -n "$env_problem" ]; then
    env_fix=$(restore_env_next "$name")
  fi
}

# Every command that hands demo.env or tunnel.env to Compose checks both first, so a damaged
# file is named here and never reported as a Docker failure.
require_private_env() {
  local name
  for name in demo.env tunnel.env; do
    check_env_file "$name"
    if [ -n "$env_problem" ]; then
      stop "$env_problem" "$env_fix"
    fi
  done
}

selinux_check() {
  local mode context
  if ! command -v getenforce >/dev/null 2>&1; then
    return 0
  fi
  mode=$(getenforce 2>/dev/null || true)
  if [ "$mode" != 'Enforcing' ]; then
    return 0
  fi
  # The label is what makes the bind mount allowed. Checking after the mount only shows a denial.
  context=$(ls -Zd "$demo_home" 2>/dev/null || true)
  case "$context" in
    *container_file_t*) return 0 ;;
  esac
  stop 'SELinux is enforcing' "run: chcon -R -t container_file_t $(quoted "$demo_home")"
}

render_nginx() {
  local dir=$1 api
  STEP=proxy-config
  NEXT='fix the nginx or demo.env error above, then run the same command again'
  selinux_check
  api=$(env_value PRL_API_IMAGE "$dir/images.env")
  [ -n "$api" ]
  docker run --rm --network none --read-only --user "$(id -u):$(id -g)" \
    --entrypoint node \
    -v "$dir/scripts/demo:/tools:ro" \
    -v "$demo_home/demo.env:/demo.env:ro" \
    -i "$api" /tools/make-demo-nginx.mjs /demo.env \
    < "$dir/deploy/staging/nginx.conf" > "$dir/demo-nginx.conf.new"
  [ -s "$dir/demo-nginx.conf.new" ]
  # The proxy bind-mounts this one file. Renaming over it leaves a running proxy without it.
  if [ -f "$dir/demo-nginx.conf" ] && cmp -s "$dir/demo-nginx.conf.new" "$dir/demo-nginx.conf"; then
    rm -f "$dir/demo-nginx.conf.new"
  else
    mv "$dir/demo-nginx.conf.new" "$dir/demo-nginx.conf"
    # A file, so a run that stops before the proxy is recreated leaves the next run the job.
    : > "$dir/.proxy-config-changed"
  fi
  chmod 644 "$dir/demo-nginx.conf"
  if [ ! -f "$dir/demo.yaml" ]; then
    cp "$dir/deploy/demo/demo.yaml" "$dir/demo.yaml"
    chmod 644 "$dir/demo.yaml"
  fi
}

physical_dir() {
  cd -P "$1" && pwd
}

expected_ledger() {
  local dir=$1 file base names count last
  names=$(
    for file in "$dir"/db/migrations/*.sql; do
      [ -f "$file" ] || continue
      base=$(basename "$file")
      if printf '%s\n' "$base" | grep -Eq '^[0-9]{4}_[a-z0-9]+(_[a-z0-9]+)*\.sql$'; then
        printf '%s\n' "$base"
      fi
    done | sort
  )
  [ -n "$names" ]
  count=$(printf '%s\n' "$names" | grep -c .)
  last=$(printf '%s\n' "$names" | tail -n 1)
  printf '%s|%s\n' "$count" "$last"
}

applied_ledger() {
  local actual
  actual=$(psql_at "$1" -c \
    "SELECT count(*)::text || '|' || max(version COLLATE \"C\") FROM prl.schema_migrations;")
  actual=${actual%$'\r'}
  printf '%s\n' "$actual"
}

require_ledger() {
  local dir=$1 expected actual
  STEP=ledger
  NEXT='the ledger does not match this release; read the two ledger lines and run the same command again'
  expected=$(expected_ledger "$dir")
  actual=$(applied_ledger "$dir")
  printf 'ledger release %s\n' "$expected"
  printf 'ledger applied %s\n' "$actual"
  [ "$actual" = "$expected" ]
}

migrate_release() {
  local dir=$1 priv query tmp
  STEP=migrate
  NEXT='the bootstrap privilege was revoked; read the lines above and run the same command again'
  migrate_dir=$(physical_dir "$dir")
  # The exit trap revokes when the job fails. The file is for a kill that skips the trap.
  tmp=$(mktemp "$demo_home/.migrating.XXXXXX")
  printf '%s\n' "$migrate_dir" > "$tmp"
  mv "$tmp" "$demo_home/migrating"
  migrate_needs_revoke=1
  chmod 644 "$migrate_dir/apps/api/scripts/migrate.mjs" "$migrate_dir/apps/api/src/migration-files.ts"
  psql_c "$migrate_dir" -c 'GRANT CREATE ON DATABASE prl TO prl_migrator;'
  compose_in "$migrate_dir" run --rm -T --no-deps migrate </dev/null
  revoke_bootstrap
  migrate_needs_revoke=0
  rm -f "$demo_home/migrating"
  NEXT='the bootstrap privilege was revoked; the API login cannot use schema prl'
  # A boolean concatenated with || becomes the words true and false. Two columns stay t and f.
  query="SELECT has_schema_privilege('prl_api','prl','USAGE'),"
  query="$query has_schema_privilege('prl_api','prl','CREATE');"
  priv=$(psql_at "$migrate_dir" -c "$query")
  priv=${priv%$'\r'}
  printf 'schema privileges %s\n' "$priv"
  [ "$priv" = 't|f' ]
}

apply_roles() {
  local dir=$1 api
  STEP=roles
  NEXT='the role SQL failed; fix the error above and run the same command again'
  psql_sql "$dir" < "$dir/db/roles/0001_privilege_roles.sql"
  api=$(env_value PRL_API_IMAGE "$dir/images.env")
  [ -n "$api" ]
  docker run --rm --network none --read-only --user "$(id -u):$(id -g)" \
    --entrypoint node \
    -v "$dir/scripts/demo/scram-roles.mjs:/tool.mjs:ro" \
    -i "$api" /tool.mjs < "$demo_home/demo.env" | psql_sql "$dir"
}

# The first query of a run. A login failure here names the password, not the database.
require_database() {
  local name err status=0
  STEP=database
  NEXT='read the lines above, then run the same command again'
  # Recreates the container only when demo.env changed, so a restored file takes effect here.
  compose_in "$1" up -d --wait postgres </dev/null
  err=$(mktemp "$demo_home/.psql-err.XXXXXX")
  name=$(psql_at "$1" -c 'SELECT current_database();' 2>"$err") || status=$?
  if [ "$status" -ne 0 ]; then
    cat "$err" >&2
    if grep -q 'password authentication failed' "$err"; then
      rm -f "$err"
      stop 'the database refused the password in demo.env; it was installed with another demo.env' \
        "$(restore_env_next demo.env)"
    fi
    rm -f "$err"
    stop 'the database did not answer' "$RUN logs postgres, fix the cause, then run the same command again"
  fi
  rm -f "$err"
  name=${name%$'\r'}
  if [ "$name" != 'prl' ]; then
    stop "the database answered as $(quoted "$name"), not prl" \
      'set PRL_STAGING_DB_NAME=prl in demo.env, then run the same command again'
  fi
}

assert_private_ready() {
  local dir=$1 ready code
  STEP=${STEP:-private-start}
  NEXT=${NEXT:-'read the lines above, then run the same command again'}
  compose_in "$dir" up -d --wait api web proxy </dev/null
  if [ -e "$dir/.proxy-config-changed" ]; then
    compose_in "$dir" up -d --wait --force-recreate proxy </dev/null
    rm -f "$dir/.proxy-config-changed"
  fi
  compose_in "$dir" exec -T proxy nginx -t </dev/null
  ready=$(compose_in "$dir" exec -T proxy curl -fsS http://127.0.0.1:8080/api/v1/ready </dev/null)
  case "$ready" in
    *ready*) ;;
    *)
      printf 'readiness answered: %s\n' "$ready" >&2
      NEXT="readiness did not report ready; $RUN logs api, fix the cause, and run the same command again"
      false
      ;;
  esac
  code=$(
    compose_in "$dir" exec -T proxy curl -fsS -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/ </dev/null
  )
  code=${code%$'\r'}
  if [ "$code" != '200' ]; then
    printf 'the home page answered HTTP %s\n' "$code" >&2
    NEXT="the home page is not 200; $RUN logs web, fix the cause, and run the same command again"
    false
  fi
  check_images "$dir"
}

check_images() {
  local dir=$1 service key want cid got
  for service in api web; do
    case "$service" in
      api) key=PRL_API_IMAGE ;;
      web) key=PRL_WEB_IMAGE ;;
    esac
    want=$(env_value "$key" "$dir/images.env")
    [ -n "$want" ]
    cid=$(compose_in "$dir" ps -q "$service")
    cid=${cid%$'\r'}
    [ -n "$cid" ]
    got=$(docker inspect --format '{{.Config.Image}}' "$cid")
    got=${got%$'\r'}
    if [ "$got" != "$want" ]; then
      printf '%s runs %s, not %s\n' "$service" "$got" "$want" >&2
      NEXT="the running $service is not this release's image; run the same command again"
      false
    fi
  done
}

backup_to() {
  local dir=$1 name mode count listing
  STEP=backup
  NEXT='fix the error above and run the same command again; the dump holds guest rows, so keep it private'
  mkdir -p "$demo_home/backups"
  name=prl-$(date -u +%Y%m%dT%H%M%SZ)-$$.dump
  # A dot name until checked, so a rejected dump never looks like a backup. finish removes it.
  partial_backup=$demo_home/backups/.$name.partial
  # The login umask is whatever the owner happens to have. The dump lists every guest row.
  umask 077
  compose_in "$dir" exec -T postgres sh -ec \
    'export PGPASSWORD="$POSTGRES_PASSWORD"
     exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
    sh </dev/null > "$partial_backup"
  if [ ! -s "$partial_backup" ]; then
    printf 'pg_dump wrote nothing\n' >&2
    false
  fi
  mode=$(file_mode "$partial_backup")
  case "$mode" in
    600 | 0600) ;;
    *)
      printf 'the dump was mode %s\n' "$mode" >&2
      NEXT='the dump was removed because its mode was not 0600; run the same command again'
      false
      ;;
  esac
  listing=$(compose_in "$dir" exec -T postgres pg_restore -l < "$partial_backup")
  count=$(printf '%s\n' "$listing" | grep -c 'TABLE DATA' || true)
  if [ "$count" -lt 1 ]; then
    printf 'the dump lists %s TABLE DATA entries; a migrated demo database has some\n' "$count" >&2
    NEXT="the dump was removed; $RUN status, then the line it prints"
    false
  fi
  mv "$partial_backup" "$demo_home/backups/$name"
  partial_backup=''
  # A global, not stdout: $(backup_to) would set STEP in a subshell and lose the step name.
  backup_path=$demo_home/backups/$name
}

refuse_other_current() {
  local dir=$1 id=$2 target
  if [ -L "$demo_home/current" ] || [ -d "$demo_home/current" ]; then
    target=$(physical_dir "$demo_home/current")
    if [ "$target" != "$dir" ]; then
      stop "install refuses to move current off $(basename "$target"); it only starts the first release" \
        "$RUN update $id"
    fi
  elif [ -e "$demo_home/current" ]; then
    stop 'current exists and is not a release link' \
      "run: mv $(quoted "$demo_home/current") $(quoted "$demo_home/current.aside"), then run install again"
  fi
}

switch_current() {
  local dir=$1
  local id=$2
  local running
  running=$(running_id)
  # previous-release changes only when current moves. A second switch would otherwise record
  # the new id as the one rollback returns to.
  if [ "$running" != "$id" ]; then
    printf '%s\n' "$running" > "$demo_home/.previous-release.new"
    mv "$demo_home/.previous-release.new" "$demo_home/previous-release"
    ln -sfn "$dir" "$demo_home/current"
  fi
}

write_update_state() {
  local tmp
  tmp=$(mktemp "$demo_home/.update-state.XXXXXX")
  printf 'id=%s\nfrom=%s\ndone=%s\n' "$update_id" "$update_from" "$update_done" > "$tmp"
  mv "$tmp" "$demo_home/update-state"
}

read_update_state() {
  update_id=$(sed -n 's/^id=//p' "$demo_home/update-state")
  update_from=$(sed -n 's/^from=//p' "$demo_home/update-state")
  update_done=$(sed -n 's/^done=//p' "$demo_home/update-state")
}

step_done() {
  case ",$update_done," in
    *",$1,"*) return 0 ;;
    *) return 1 ;;
  esac
}

# The link, not the marker: a kill between moving current and writing the marker leaves only this.
update_moved_current() {
  step_done switch || { [ -e "$demo_home/current" ] && [ "$(running_id)" = "$update_id" ]; }
}

mark_step() {
  case ",$update_done," in
    *",$1,"*) ;;
    *) update_done=${update_done:+$update_done,}$1 ;;
  esac
  write_update_state
}

show_diff() {
  local status
  diff -u "$1" "$2" || {
    status=$?
    [ "$status" -eq 1 ]
  }
}

# Command substitution would steal stdin, so the answer is left in $answer.
read_answer() {
  local label=$1 secret=$2
  answer=
  if [ -t 0 ]; then
    if [ "$secret" -eq 1 ]; then
      read -r -s -p "$label: " answer
      printf '\n' >&2
    else
      read -r -p "$label: " answer
    fi
  else
    IFS= read -r answer || true
  fi
}

reject_token() {
  case "$1" in
    '' | *[[:space:]]* | *[!A-Za-z0-9+/=_.-]*)
      stop 'the tunnel token is empty or has a character that is not part of the token' \
        'run setup again and paste only the token'
      ;;
  esac
}

reject_text() {
  local label=$1 value=$2
  if [ -z "$value" ]; then
    stop "setup needs $label" "run setup again and enter $label"
  fi
  case "$value" in
    *[$'\n\r']* | *'"'* | *'$'* | *'`'* | *"'"* | *'\'*)
      stop "$label must be one line without quotes or dollar signs" \
        "run setup again and use a simpler $label"
      ;;
  esac
}

accept_origin() {
  local host
  case "$1" in
    https://*/)
      stop 'the origin must not end with a slash' 'enter https://host with no path'
      ;;
    https://*/*)
      stop 'the origin must not include a path' 'enter https://host with no path'
      ;;
    https://?*) ;;
    *)
      stop 'the origin must be https://host' 'run setup again and enter the public origin'
      ;;
  esac
  host=${1#https://}
  case "$host" in
    *[!A-Za-z0-9._-]*)
      stop 'the origin host has a character this demo does not accept' \
        'enter https://host with no path, port, or user'
      ;;
  esac
}

write_env_line() {
  local key=$1 value=$2
  case "$value" in
    *[!A-Za-z0-9:/._@+-]*) printf '%s="%s"\n' "$key" "$value" ;;
    *) printf '%s=%s\n' "$key" "$value" ;;
  esac
}

new_password() {
  local value
  value=$(openssl rand -hex 32)
  # printf "$(openssl ...)" would write an empty password when openssl fails.
  case "$value" in
    *[!0-9a-f]*) false ;;
  esac
  [ "${#value}" -eq 64 ]
  printf '%s\n' "$value"
}

write_private() {
  local dest=$1 tmp
  tmp=$(mktemp "$demo_home/.secret.XXXXXX")
  cat > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$dest"
}

# New passwords for a database that already exists lock every login out of it.
refuse_live_database() {
  local volumes
  STEP=setup
  NEXT='Docker did not list the volumes; run setup again once it answers'
  volumes=$(project_volumes)
  if [ -z "$volumes" ]; then
    return 0
  fi
  look_for_connector
  if ever_installed; then
    # With demo.env in place, the file to put back is the one that is wrong.
    check_env_file demo.env
    if [ -z "$env_problem" ]; then
      check_env_file tunnel.env
      if [ -n "$env_problem" ]; then
        # setup --replace again would still refuse, so a fix in place is followed by status.
        stop "setup refused: volume ${volumes%%$'\n'*} holds the demo's database, and $env_problem" \
          "${env_fix/run the same command again/$RUN status}"
      fi
    fi
    stop "setup refused: volume ${volumes%%$'\n'*} holds a database that only the old demo.env opens" \
      "$(restore_env_next demo.env)"
  fi
  stop "setup refused: volume ${volumes%%$'\n'*} holds a database from an install that never finished" \
    "$RUN discard-database, which removes it once you type its name, then run setup --replace"
}

project_volumes() {
  docker volume ls -q --filter "label=com.docker.compose.project=$project" </dev/null
}

remove_networks() {
  local networks
  networks=$(docker network ls -q --filter "label=com.docker.compose.project=$project" </dev/null)
  if [ -n "$networks" ]; then
    # shellcheck disable=SC2086
    docker network rm $networks </dev/null >/dev/null
    printf 'removed the networks of project %s\n' "$project"
  fi
}

# Only before any install has finished: after that the volume holds the demo's guests.
cmd_discard_database() {
  local volumes count containers
  STEP=discard-database
  NEXT='Docker did not answer; nothing was removed unless a line above says so; run the same line again'
  need_demo
  require_docker
  look_for_connector
  if [ "$connector_seen" -eq 1 ]; then
    stop "refusing: project $project has a connector container, so an install finished here" \
      "$(restore_env_next demo.env)"
  fi
  if ever_installed; then
    stop 'refusing: an install finished on this host, so the database holds the demo and its guests' \
      "$(restore_env_next demo.env)"
  fi
  volumes=$(project_volumes)
  count=$(printf '%s\n' "$volumes" | grep -c . || true)
  if [ "$count" -eq 0 ]; then
    # A run that stopped after the volume went can have left the networks.
    remove_networks
    done_line "project $project has no database volume; no volume was removed"
    return 0
  fi
  if [ "$count" -ne 1 ]; then
    printf 'volume: %s\n' "${volumes//$'\n'/ }"
    stop "refusing: project $project has $count volumes, and this removes exactly one" \
      'remove nothing; read the volume lines above, then ask for help'
  fi
  docker ps -a --filter "label=com.docker.compose.project=$project" \
    --format 'container: {{.Label "com.docker.compose.service"}} {{.State}}' </dev/null
  printf 'this removes volume %s and every container of project %s\n' "$volumes" "$project"
  read_answer "Type $volumes to remove it" 0
  if [ "$answer" != "$volumes" ]; then
    stop 'refused: the name typed was not the volume name; nothing was removed' \
      "$RUN discard-database again and type $volumes"
  fi
  containers=$(docker ps -aq --filter "label=com.docker.compose.project=$project" </dev/null)
  if [ -n "$containers" ]; then
    # shellcheck disable=SC2086
    docker rm -f $containers </dev/null >/dev/null
    printf 'removed the containers of project %s\n' "$project"
  fi
  docker volume rm "$volumes" </dev/null >/dev/null
  printf 'removed volume %s\n' "$volumes"
  NEXT='Docker did not answer; the volume is gone, so run the same line again to remove the networks'
  remove_networks
  done_line "removed volume $volumes; next, $RUN setup --replace"
}

# setup run again: either there is nothing to do, or the line that fixes the file that is wrong.
setup_again() {
  local name newest
  glance_for_connector
  for name in demo.env tunnel.env; do
    check_env_file "$name"
    if [ -n "$env_problem" ]; then
      stop "$env_problem" "$env_fix"
    fi
  done
  if ever_installed; then
    stop 'demo.env and tunnel.env are in place and usable; setup has nothing to do' "$RUN status"
  fi
  newest=$(list_releases 2>/dev/null)
  if [ -n "$newest" ]; then
    stop 'demo.env and tunnel.env are in place and usable; setup has nothing to do' "$RUN install $newest"
  fi
  stop 'demo.env and tunnel.env are in place and usable; setup has nothing to do' \
    'on the Mac, run demo-release.sh, then the line it prints'
}

cmd_setup() {
  local token origin operator contact region superuser api_db cookie metrics deployer
  STEP=setup
  NEXT='fix the error above and run setup again'
  mkdir -p "$demo_home"
  need_demo
  if [ -e "$demo_home/demo.env" ] || [ -e "$demo_home/tunnel.env" ]; then
    if [ "$replace_env" -ne 1 ]; then
      setup_again
    fi
  fi
  require_docker
  refuse_live_database
  if ! command -v openssl >/dev/null 2>&1; then
    stop 'openssl is not installed' 'install openssl, then run setup again'
  fi
  STEP=cloudflared
  NEXT='check that this host can reach Docker Hub, then run setup again'
  docker pull "$CLOUDFLARED_IMAGE" </dev/null
  STEP=setup
  NEXT='run setup again and answer each prompt'
  read_answer 'Cloudflare tunnel token' 1
  token=$answer
  read_answer 'Public origin' 0
  origin=$answer
  read_answer 'Operator' 0
  operator=$answer
  read_answer 'Contact' 0
  contact=$answer
  read_answer 'Hosting region' 0
  region=$answer
  reject_token "$token"
  accept_origin "$origin"
  reject_text operator "$operator"
  reject_text contact "$contact"
  reject_text 'hosting region' "$region"
  STEP=passwords
  NEXT='openssl rand did not return 64 hex characters; fix openssl and run setup again'
  superuser=$(new_password)
  api_db=$(new_password)
  cookie=$(new_password)
  metrics=$(new_password)
  deployer=$(new_password)
  STEP=setup
  NEXT='fix the error above and run setup again'
  {
    printf 'CLOUDFLARED_IMAGE=%s\n' "$CLOUDFLARED_IMAGE"
    printf 'PRL_STAGING_DB_SUPERUSER_PASSWORD=%s\n' "$superuser"
    printf 'PRL_STAGING_API_DB_PASSWORD=%s\n' "$api_db"
    printf 'PRL_STAGING_SESSION_COOKIE_SECRET=%s\n' "$cookie"
    printf 'PRL_STAGING_METRICS_TOKEN=%s\n' "$metrics"
    printf 'DEPLOYER_PASSWORD=%s\n' "$deployer"
    printf '%s\n' \
      'PRL_STAGING_DB_SUPERUSER=prl_admin' \
      'PRL_STAGING_DB_NAME=prl' \
      'PRL_STAGING_API_DB_USER=prl_api' \
      'PRL_STAGING_LOG_LEVEL=info' \
      'PRL_STAGING_DB_PORT=15432' \
      'PRL_STAGING_HTTPS_PORT=18443' \
      'PRL_DEMO_EDGE_SUBNET=172.30.245.0/29' \
      'PRL_DEMO_PROXY_IP=172.30.245.3' \
      'PRL_DEMO_CONNECTOR_IP=172.30.245.2'
    write_env_line PRL_STAGING_PUBLIC_ORIGIN "$origin"
    write_env_line PRL_LEGAL_OPERATOR "$operator"
    write_env_line PRL_LEGAL_CONTACT "$contact"
    write_env_line PRL_LEGAL_HOSTING_REGION "$region"
  } | write_private "$demo_home/demo.env"
  printf 'TUNNEL_TOKEN=%s\n' "$token" | write_private "$demo_home/tunnel.env"
  require_mode_600 "$demo_home/demo.env"
  require_mode_600 "$demo_home/tunnel.env"
  done_line 'wrote demo.env and tunnel.env'
}

cmd_install() {
  local id=$1 dir
  STEP=install
  need_demo
  require_id "$id"
  require_images "$id"
  require_private_env
  dir=$(physical_dir "$(release_dir "$id")")
  refuse_other_current "$dir" "$id"
  selinux_check
  require_docker
  refuse_lost_home "$dir"
  render_nginx "$dir"
  STEP=config
  NEXT='the compose files did not resolve; fix demo.env or demo.yaml and run install again'
  compose_in "$dir" --profile '*' config --quiet </dev/null
  require_database "$dir"
  apply_roles "$dir"
  migrate_release "$dir"
  require_ledger "$dir"
  STEP=private-start
  NEXT='read the lines above, then run install again'
  assert_private_ready "$dir"
  # Linked last: until here no install has finished, and the next transfer still says install.
  if [ ! -e "$demo_home/current" ]; then
    ln -s "$dir" "$demo_home/current"
  fi
  done_line "installed $id"
}

connector_state() {
  local state
  state=$(docker inspect --format '{{.State.Status}} {{.RestartCount}}' "$1")
  printf '%s\n' "${state%$'\r'}"
}

start_connector() {
  local dir ip cid got state first count=0
  dir=$(physical_dir "$demo_home/current")
  STEP=connector
  NEXT='check the tunnel token and outbound port 7844, then run the same command again'
  compose_in "$dir" --profile tunnel up -d connector </dev/null
  ip=$(env_value PRL_DEMO_CONNECTOR_IP "$demo_home/demo.env")
  cid=$(compose_in "$dir" --profile tunnel ps -a -q connector)
  cid=${cid%$'\r'}
  [ -n "$cid" ]
  # The configured address, not the live one: a restarting container has no live address.
  got=$(docker inspect --format \
    '{{range .NetworkSettings.Networks}}{{with .IPAMConfig}}{{.IPv4Address}} {{end}}{{end}}' "$cid")
  got=${got%$'\r'}
  got=${got% }
  case " $got " in
    *" $ip "*) ;;
    *)
      printf 'the connector address is %s; demo.env says %s\n' "${got:-missing}" "$ip" >&2
      NEXT="$RUN pause, check PRL_DEMO_CONNECTOR_IP in demo.env, then run the same command again"
      false
      ;;
  esac
  printf 'connector address: %s\n' "$ip"
  # cloudflared exits within a second or two on a token it cannot use, and Docker restarts it.
  first=$(connector_state "$cid")
  while [ "$count" -lt 10 ]; do
    state=$(connector_state "$cid")
    case "$state" in
      "running ${first#* }") ;;
      *)
        NEXT='the connector is restarting; run logs connector, correct TUNNEL_TOKEN in tunnel.env,'
        NEXT="$NEXT then run the same command again"
        printf 'connector state: %s\n' "$state" >&2
        false
        ;;
    esac
    sleep 1
    count=$((count + 1))
  done
  done_line "connector is running at $ip"
}

require_current() {
  if [ ! -e "$demo_home/current" ]; then
    stop "no install has finished yet, so there is nothing to $1" "$RUN status"
  fi
}

cmd_publish() {
  STEP=publish
  need_demo
  require_private_env
  require_current publish
  require_docker
  start_connector
}

# Bounded where the host has timeout, so a Docker that hangs cannot hang the kill switch with it.
# GNU's --foreground lets Ctrl-C reach docker; busybox's timeout has no such flag.
bounded_docker() {
  local code=0
  if timeout --foreground 5 true </dev/null >/dev/null 2>&1; then
    timeout --foreground 60 docker "$@"
  elif command -v timeout >/dev/null 2>&1; then
    timeout 60 docker "$@" || code=$?
    # busybox reports the child's own status, and docker cut off by its TERM exits 143 or 130.
    case "$code" in
      130 | 143) return 124 ;;
    esac
    return "$code"
  else
    docker "$@"
  fi
}

connector_ids() {
  bounded_docker ps "$@" -q --filter "label=com.docker.compose.project=$project" \
    --filter 'label=com.docker.compose.service=connector' </dev/null
}

# The kill switch needs no demo.env: it finds the connector by label, so a lost or damaged file
# cannot keep the demo public. It reads demo.env only after the stop, for its note.
cmd_pause() {
  local ids left
  STEP=pause
  NEXT='Docker did not answer, so the connector may still run; disable the route in Cloudflare now,'
  NEXT="$NEXT then run: sudo systemctl start docker, and run pause again"
  NEXT_HUNG='Docker did not answer in time, so the connector may still run; disable the route in'
  NEXT_HUNG="$NEXT_HUNG Cloudflare now, then run pause again"
  need_demo
  ids=$(connector_ids -a)
  if [ -z "$ids" ]; then
    done_line "project $project has no connector container; nothing is public through this host"
    return 0
  fi
  connector_seen=1
  # shellcheck disable=SC2086
  bounded_docker stop $ids </dev/null >/dev/null
  left=$(connector_ids)
  if [ -n "$left" ]; then
    printf 'connector container %s is still running after docker stop\n' "$left" >&2
    false
  fi
  printf 'stopped connector container %s\n' "${ids//$'\n'/ }"
  check_env_file demo.env
  if [ -n "$env_problem" ]; then
    # Here the command to run after the fix is resume, not pause again.
    printf 'note: %s; before resume: %s\n' "$env_problem" \
      "${env_fix/run the same command again/$RUN resume}"
  fi
  done_line 'connector stopped'
}

cmd_resume() {
  STEP=resume
  need_demo
  require_private_env
  require_current resume
  require_docker
  start_connector
}

# Every container of the project, stopped ones too: a stopped container keeps its port bindings.
host_ports_ok() {
  local ids count report lines
  NEXT='Docker did not answer; run status again'
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project" </dev/null)
  count=$(printf '%s\n' "$ids" | grep -c . || true)
  if [ "$count" -lt 4 ]; then
    stop "the demo is DOWN: project $project has $count containers; it needs postgres, api, web, proxy" \
      "$(recovery_line)"
  fi
  # shellcheck disable=SC2086
  report=$(docker inspect --format \
    '{{.Name}} {{json .HostConfig.PortBindings}} {{json .NetworkSettings.Ports}}' $ids </dev/null)
  lines=$(printf '%s\n' "$report" | grep -c . || true)
  if [ "$lines" -ne "$count" ]; then
    printf 'docker inspect described %s of %s containers\n' "$lines" "$count" >&2
    false
  fi
  case "$report" in
    *HostPort*)
      printf '%s\n' "$report" >&2
      stop 'a host port is published' "$RUN pause, then check the ports lines in the release's demo.yaml"
      ;;
  esac
  printf 'no host port is published (%s containers inspected)\n' "$count"
  printf 'A value such as 3000/tcp is inside a container. It is not a published host port.\n'
}

recovery_line() {
  if [ -f "$demo_home/rollback-state" ]; then
    printf '%s rollback\n' "$RUN"
  elif [ -f "$demo_home/update-state" ]; then
    printf '%s update %s\n' "$RUN" "$(sed -n 's/^id=//p' "$demo_home/update-state")"
  else
    printf '%s install %s\n' "$RUN" "$(running_id)"
  fi
}

# Prints each transferred release to stderr and leaves the newest id on stdout.
list_releases() {
  local file name newest=''
  for file in "$demo_home"/releases/*/images.env; do
    [ -f "$file" ] || continue
    name=$(basename "$(dirname "$file")")
    printf 'transferred: %s\n' "$name" >&2
    newest=$name
  done
  printf '%s\n' "$newest"
}

# Sets api_count (2 means more than one), the only api container's image, and the transferred
# release with that image. Globals, because a $(...) would lose all but one of them.
read_api_container() {
  local ids file
  api_count=0
  api_image=''
  running_release=''
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project" \
    --filter 'label=com.docker.compose.service=api' </dev/null)
  if [ -z "$ids" ]; then
    return 0
  fi
  if [ "$ids" != "${ids%%$'\n'*}" ]; then
    api_count=2
    return 0
  fi
  api_count=1
  api_image=$(docker inspect --format '{{.Config.Image}}' "$ids" </dev/null)
  api_image=${api_image%$'\r'}
  for file in "$demo_home"/releases/*/images.env; do
    [ -f "$file" ] || continue
    if grep -qxF "PRL_API_IMAGE=$api_image" "$file"; then
      running_release=$(basename "$(dirname "$file")")
      return 0
    fi
  done
}

# A connector with no current means the home lost its link, not a first install. Only the release
# the api container runs migrates nothing; any other would migrate the live database with no backup.
refuse_lost_home() {
  local dir=$1
  if [ -e "$demo_home/current" ] || [ -L "$demo_home/current" ]; then
    return 0
  fi
  look_for_connector
  if [ "$connector_seen" -eq 0 ]; then
    return 0
  fi
  read_api_container
  if [ "$api_count" -eq 1 ] && grep -qxF "PRL_API_IMAGE=$api_image" "$dir/images.env"; then
    return 0
  fi
  stop "install refuses: no release is linked as current, but project $project has a connector container" \
    "$RUN status, which names the one release install may start here, if any"
}

# What status can still say when Compose cannot read the private files: the labels Docker keeps.
status_without_env() {
  local problem=$1 fix=$2 states svc down=''
  printf '%s, so status reads the containers by their labels\n' "$problem"
  states=$(docker ps -a --filter "label=com.docker.compose.project=$project" \
    --format '{{.Label "com.docker.compose.service"}} {{.State}}' </dev/null)
  printf '%s\n' "${states:-project $project has no containers}"
  for svc in postgres api web proxy; do
    case $'\n'"$states"$'\n' in
      *$'\n'"$svc running"$'\n'*) ;;
      *) down="${down:+$down }$svc" ;;
    esac
  done
  case $'\n'"$states"$'\n' in
    *$'\n''connector running'$'\n'* | *$'\n''connector restarting'$'\n'*)
      printf 'public: the connector is running\n'
      ;;
    *) printf 'public: paused, the connector is not running\n' ;;
  esac
  if [ -n "$down" ]; then
    printf 'not running: %s\n' "$down"
  else
    printf 'running: postgres api web proxy\n'
  fi
  stop "$problem" "$fix"
}

# Every service restarts unless stopped, which brings the demo back after a reboot only if Docker starts.
boot_note() {
  local state
  if ! command -v systemctl >/dev/null 2>&1; then
    return 0
  fi
  state=$(systemctl is-enabled docker 2>/dev/null </dev/null) || true
  case "$state" in
    disabled)
      printf 'note: Docker is disabled at boot, so the demo stays down after a reboot; %s\n' \
        'run: sudo systemctl enable docker'
      ;;
    masked)
      # systemd refuses to enable a masked unit.
      printf 'note: Docker is masked at boot, so the demo stays down after a reboot; %s\n' \
        'run: sudo systemctl unmask docker, then run: sudo systemctl enable docker'
      ;;
  esac
}

cmd_status() {
  local dir id previous newest states svc name problem down=''
  STEP=status
  NEXT='Docker did not answer; read the line above, then run status again'
  need_demo
  require_docker
  boot_note
  newest=$(list_releases)
  if [ ! -e "$demo_home/current" ]; then
    look_for_connector
    if [ "$connector_seen" -eq 1 ]; then
      # The home lost its files, so a missing private file can only come back from the saved note.
      for name in demo.env tunnel.env; do
        check_env_file "$name"
        if [ -n "$env_problem" ]; then
          stop "$env_problem" "$env_fix"
        fi
      done
      problem="no release is linked as current, but project $project has a connector container"
      # Installing the release that already runs migrates nothing, and the update after it backs up.
      read_api_container
      if [ -n "$running_release" ]; then
        stop "$problem" "$RUN install $running_release"
      fi
      if [ -n "$newest" ]; then
        case "$api_count" in
          0) problem="$problem, and no api container" ;;
          1) problem="$problem, and its api container runs none of the transferred releases" ;;
          *) problem="$problem, and more than one api container" ;;
        esac
        stop "$problem" \
          'install nothing, since an install could migrate the database with no backup; ask for help'
      fi
      stop "$problem" 'on the Mac, run demo-release.sh, then the line it prints'
    fi
    if [ -n "$newest" ]; then
      stop 'no install has finished yet' "$RUN install $newest"
    fi
    stop 'no release has been transferred' 'on the Mac, run demo-release.sh, then the line it prints'
  fi
  dir=$(physical_dir "$demo_home/current")
  id=$(running_id)
  for name in demo.env tunnel.env; do
    check_env_file "$name"
    if [ -n "$env_problem" ]; then
      printf 'release: %s\n' "$id"
      status_without_env "$env_problem" "$env_fix"
    fi
  done
  if [ -f "$demo_home/previous-release" ]; then
    previous=$(sed -n '1p' "$demo_home/previous-release")
  else
    previous=none
  fi
  printf 'release: %s\n' "$id"
  printf 'previous: %s\n' "${previous:-none}"
  compose_in "$dir" --profile tunnel ps -a </dev/null
  states=$(compose_in "$dir" --profile tunnel ps -a --format '{{.Service}} {{.State}}' </dev/null)
  host_ports_ok
  for svc in postgres api web proxy; do
    case $'\n'"$states"$'\n' in
      *$'\n'"$svc running"$'\n'*) ;;
      *) down="${down:+$down }$svc" ;;
    esac
  done
  case $'\n'"$states"$'\n' in
    *$'\n''connector running'$'\n'*) printf 'public: the connector is running\n' ;;
    *) printf 'public: paused, the connector is not running\n' ;;
  esac
  if [ -f "$demo_home/update-state" ]; then
    printf 'update in progress: %s\n' "$(sed -n 's/^id=//p' "$demo_home/update-state")"
  fi
  if [ -f "$demo_home/rollback-state" ]; then
    printf 'rollback in progress: %s\n' "$(sed -n 's/^target=//p' "$demo_home/rollback-state")"
  fi
  if [ -f "$demo_home/migrating" ]; then
    stop 'a migration was cut short, and prl_migrator may still hold CREATE on database prl' "$RUN revoke"
  fi
  if [ -n "$down" ]; then
    stop "the demo is DOWN: $down not running" "$(recovery_line)"
  fi
  done_line "status $id: the demo is up"
}

cmd_logs() {
  local dir
  STEP=logs
  NEXT="$RUN status, which shows the services, then run logs again"
  need_demo
  require_current 'show logs for'
  require_private_env
  require_docker
  dir=$(physical_dir "$demo_home/current")
  if [ -n "$log_service" ]; then
    compose_in "$dir" --profile tunnel logs --tail 50 "$log_service" </dev/null
  else
    compose_in "$dir" --profile tunnel logs --tail 50 </dev/null
  fi
  done_line 'logs'
}

cmd_backup() {
  local dir
  STEP=backup
  need_demo
  require_current 'back up'
  require_private_env
  require_docker
  dir=$(physical_dir "$demo_home/current")
  require_database "$dir"
  backup_to "$dir"
  done_line "wrote $backup_path"
}

cmd_revoke() {
  STEP=revoke
  NEXT="$RUN logs postgres, fix the cause, then run revoke again"
  need_demo
  require_private_env
  require_docker
  if [ -f "$demo_home/migrating" ]; then
    migrate_dir=$(sed -n '1p' "$demo_home/migrating")
  elif [ -e "$demo_home/current" ]; then
    migrate_dir=$(physical_dir "$demo_home/current")
  else
    stop 'no release has started a database here' "$RUN status"
  fi
  [ -d "$migrate_dir" ]
  require_database "$migrate_dir"
  STEP=revoke
  NEXT="$RUN logs postgres, fix the cause, then run revoke again"
  revoke_bootstrap
  rm -f "$demo_home/migrating"
  migrate_dir=''
  done_line 'prl_migrator holds no CREATE on database prl'
}

prepare_update() {
  local id=$1
  require_id "$id"
  require_images "$id"
  require_private_env
  if [ -f "$demo_home/rollback-state" ]; then
    stop "a rollback to $(sed -n 's/^target=//p' "$demo_home/rollback-state") is unfinished" \
      "$RUN rollback"
  fi
  if [ ! -e "$demo_home/current" ]; then
    stop 'no install has finished yet; update is for a later release' "$RUN install $id"
  fi
  if [ -f "$demo_home/update-state" ]; then
    read_update_state
    if [ "$update_id" = "$id" ]; then
      return 0
    fi
    if update_moved_current; then
      stop "an update to $update_id already moved current" \
        "$RUN update $update_id, or rollback to return to $update_from"
    fi
    # current never moved, so the unfinished update can be left behind.
    printf 'replacing the unfinished update to %s; %s is still running\n' "$update_id" "$update_from"
    rm -f "$demo_home/update-state"
  fi
  if [ "$(running_id)" = "$id" ]; then
    done_line "release $id already current"
    exit 0
  fi
  update_id=$id
  update_from=$(running_id)
  update_done=''
  write_update_state
}

cmd_update() {
  local id=$1 new_dir old_dir
  STEP=update
  need_demo
  prepare_update "$id"
  selinux_check
  require_docker
  new_dir=$(physical_dir "$(release_dir "$update_id")")
  old_dir=$(physical_dir "$(release_dir "$update_from")")
  if ! step_done config; then
    render_nginx "$new_dir"
    printf 'comparing %s to %s\n' "$update_from" "$update_id"
    show_diff "$old_dir/docker-compose.staging.yml" "$new_dir/docker-compose.staging.yml"
    show_diff "$old_dir/demo.yaml" "$new_dir/demo.yaml"
    show_diff "$old_dir/demo-nginx.conf" "$new_dir/demo-nginx.conf"
    STEP=config
    NEXT='the new compose files did not resolve; fix this release and run update again'
    compose_in "$new_dir" --profile '*' config --quiet </dev/null
    mark_step config
  fi
  # After the switch the old release's files may describe a Postgres this release replaced.
  if update_moved_current; then
    require_database "$new_dir"
  else
    require_database "$old_dir"
  fi
  if ! step_done backup; then
    backup_to "$old_dir"
    printf 'backup: %s\n' "$backup_path"
    mark_step backup
  fi
  if ! step_done migrate; then
    migrate_release "$new_dir"
    mark_step migrate
  fi
  if ! step_done ledger; then
    require_ledger "$new_dir"
    mark_step ledger
  fi
  # Always, not once: switch_current does nothing when current is already this release.
  STEP=switch
  NEXT='run update again; previous-release is written only when current changes'
  switch_current "$new_dir" "$update_id"
  mark_step switch
  if ! step_done up; then
    STEP=up
    NEXT='the new release is current; run update again to start its services'
    assert_private_ready "$new_dir"
    mark_step up
  fi
  rm -f "$demo_home/update-state"
  done_line "updated to $update_id"
}

write_rollback_state() {
  local tmp
  tmp=$(mktemp "$demo_home/.rollback-state.XXXXXX")
  printf 'target=%s\nfrom=%s\nphase=%s\n' "$1" "$2" "$3" > "$tmp"
  mv "$tmp" "$demo_home/rollback-state"
}

cmd_rollback() {
  local target from phase dir expected actual
  STEP=rollback
  NEXT='run rollback again; a stopped rollback keeps the target in rollback-state'
  need_demo
  require_current 'roll back'
  require_private_env
  if [ -f "$demo_home/rollback-state" ]; then
    target=$(sed -n 's/^target=//p' "$demo_home/rollback-state")
    from=$(sed -n 's/^from=//p' "$demo_home/rollback-state")
    phase=$(sed -n 's/^phase=//p' "$demo_home/rollback-state")
    require_id "$target"
    case "$phase" in
      ready | switched) ;;
      *)
        stop "refusing rollback: phase $(quoted "$phase") is not ready or switched" \
          'read rollback-state, then run rollback again'
        ;;
    esac
    require_docker
  else
    if [ -f "$demo_home/update-state" ]; then
      read_update_state
      if ! update_moved_current; then
        stop "refusing rollback: the update to $update_id stopped before moving current off $update_from" \
          "$RUN update $update_id"
      fi
    fi
    if [ ! -f "$demo_home/previous-release" ]; then
      stop 'refusing rollback: no previous release' \
        'there is nothing to roll back to; status shows the running release'
    fi
    target=$(sed -n '1p' "$demo_home/previous-release")
    require_id "$target"
    if [ ! -f "$(release_dir "$target")/images.env" ]; then
      stop "refusing rollback: no images.env for release $target" \
        'keep the running release and fix forward with a later update'
    fi
    from=$(running_id)
    if [ "$target" = "$from" ]; then
      stop "refusing rollback: ${target} is the release already running" \
        'status shows that previous and current are the same release'
    fi
    require_docker
    # The running release's files, so a refused rollback leaves the database as it was.
    require_database "$(physical_dir "$demo_home/current")"
    dir=$(physical_dir "$(release_dir "$target")")
    STEP=rollback
    expected=$(expected_ledger "$dir")
    actual=$(applied_ledger "$dir")
    printf 'ledger release %s\n' "$expected"
    printf 'ledger applied %s\n' "$actual"
    if [ "$actual" != "$expected" ] && [ "$allow_schema" -ne 1 ]; then
      stop "refusing rollback: ledger does not match release $target" \
        "$RUN rollback --allow-schema-ahead, only if that release is known to run on this schema"
    fi
    phase=ready
    write_rollback_state "$target" "$from" "$phase"
  fi
  printf 'rollback from %s to %s\n' "$from" "$target"
  require_images "$target"
  dir=$(physical_dir "$(release_dir "$target")")
  if [ "$(running_id)" != "$target" ]; then
    ln -sfn "$dir" "$demo_home/current"
    phase=switched
    write_rollback_state "$target" "$from" switched
  fi
  # The update that moved current is over. Left behind, it would restart that release.
  rm -f "$demo_home/update-state"
  assert_private_ready "$dir"
  rm -f "$demo_home/rollback-state"
  done_line "rolled back to $target"
}

# Keeps the running and previous release, any release transferred after the running one, and the
# five newest backups. Lists everything before removing anything; a dry run unless --apply.
cmd_prune() {
  local keep_current keep_previous path name backups listed
  local -a plan=()
  STEP=prune
  NEXT='read the lines above, then run prune again'
  need_demo
  require_current prune
  if [ -f "$demo_home/update-state" ] || [ -f "$demo_home/rollback-state" ]; then
    stop 'an update or rollback is unfinished' "$RUN status, then finish it before pruning"
  fi
  keep_current=$(running_id)
  keep_previous=''
  if [ -f "$demo_home/previous-release" ]; then
    keep_previous=$(sed -n '1p' "$demo_home/previous-release")
  fi
  printf 'keeping release %s\n' "$keep_current"
  if [ -n "$keep_previous" ] && [ "$keep_previous" != "$keep_current" ]; then
    printf 'keeping release %s\n' "$keep_previous"
  fi
  for path in "$demo_home"/releases/*/; do
    [ -d "$path" ] || continue
    name=$(basename "$path")
    if [ "$name" = "$keep_current" ] || [ "$name" = "$keep_previous" ]; then
      continue
    fi
    # Ids start with their UTC transfer time, so in the C locale a later id sorts after.
    if [[ $name > $keep_current ]]; then
      printf 'keeping release %s, transferred after %s\n' "$name" "$keep_current"
      continue
    fi
    plan+=("release $name|$path")
  done
  # A transfer takes no lock, so only a half-copied release an hour old is taken to be abandoned.
  if [ -d "$demo_home/releases" ]; then
    while IFS= read -r path; do
      plan+=("unfinished transfer $(basename "$path")|$path")
    done < <(find "$demo_home/releases" -mindepth 1 -maxdepth 1 -type d -name '.incoming-*' -mmin +60 | sort)
  fi
  if [ -d "$demo_home/backups" ]; then
    # Timestamped names sort oldest first, so all but the last five go.
    listed=$(find "$demo_home/backups" -maxdepth 1 -type f -name 'prl-*.dump' | sort)
    backups=$(printf '%s\n' "$listed" | grep -c . || true)
    if [ "$backups" -gt 5 ]; then
      while IFS= read -r path; do
        plan+=("backup $(basename "$path")|$path")
      done < <(printf '%s\n' "$listed" | head -n "$((backups - 5))")
    fi
    # The lock is held, so no backup is being written: a dot file left here was cut short.
    while IFS= read -r path; do
      plan+=("unfinished backup $(basename "$path")|$path")
    done < <(find "$demo_home/backups" -maxdepth 1 -type f -name '.prl-*.dump.partial' | sort)
  fi
  for name in "${plan[@]}"; do
    if [ "$apply_prune" -eq 1 ]; then
      rm -rf "${name#*|}"
      printf 'removed %s\n' "${name%%|*}"
    else
      printf 'would remove %s\n' "${name%%|*}"
    fi
  done
  if [ "$apply_prune" -eq 1 ]; then
    done_line "pruned ${#plan[@]} files and directories"
  else
    done_line "prune would remove ${#plan[@]}; nothing was removed. To remove them, run prune --apply"
  fi
}

# Hands the pasted demo.env to Compose with the running release's files. config needs no daemon,
# and it is bounded because it runs under the lock that pause needs.
compose_accepts() {
  local file=$1 dir err status=0 version=0 match line rest where=''
  local kept='so Compose did not read the input; demo.env was not changed'
  local install='as step 1 of the guide says, then run the same line again'
  if [ ! -e "$demo_home/current" ]; then
    printf 'note: no release is linked as current, so Compose did not read it\n'
    return 0
  fi
  dir=$(physical_dir "$demo_home/current")
  err=$(compose_env=$file compose_runner=bounded_docker compose_in "$dir" config --quiet \
    </dev/null 2>&1 >/dev/null) || status=$?
  # Without the plugin, docker fails on compose's -p flag with a message that does not say why.
  case "$status" in
    0 | 124 | 143 | 127) ;;
    *)
      bounded_docker compose version </dev/null >/dev/null 2>&1 || version=$?
      case "$version" in
        0) ;;
        124 | 143) status=$version ;;
        *)
          stop "refused: the Docker Compose plugin is not installed, $kept" \
            "install the Compose plugin $install"
          ;;
      esac
      ;;
  esac
  case "$status" in
    0) return 0 ;;
    124 | 143) stop "refused: Compose did not answer within 60 s, $kept" 'run the same line again' ;;
    127) stop "refused: docker is not installed, $kept" "install Docker Engine and Compose $install" ;;
  esac
  # Compose's message can quote a value, and a variable inside a value, so only a name the demo
  # needs, or a line number in the prefix Compose itself writes before the file's text, is printed.
  while IFS= read -r line; do
    rest=${line#*"failed to read $file: line "}
    if [ "$rest" != "$line" ] && [[ $rest =~ ^([0-9]+): ]]; then
      where="line ${BASH_REMATCH[1]}"
      break
    fi
  done <<<"$err"
  if [ -z "$where" ]; then
    while IFS= read -r match; do
      if [[ " ${DEMO_ENV_KEYS[*]} " == *" ${match#variable } "* ]]; then
        where=$match
        break
      fi
    done < <(printf '%s\n' "$err" | grep -oE 'variable [A-Za-z_][A-Za-z0-9_]*' || true)
  fi
  stop "refused: Compose cannot read the input as demo.env${where:+ (at $where)}; demo.env was not changed" \
    "$(restore_env_next demo.env)"
}

# A free name beside the file, so a second restore never overwrites the copy the first one kept.
before_restore_name() {
  local base=$1 candidate n=2
  candidate=$base.before-restore
  while [ -e "$candidate" ] || [ -L "$candidate" ]; do
    candidate=$base.before-restore.$n
    n=$((n + 1))
  done
  printf '%s\n' "$candidate"
}

# Reads a saved copy from the pipe and puts it in place only if it is a whole env file, so an empty
# or unrelated clipboard leaves the file that is there untouched. The old file is kept beside it.
cmd_restore_env() {
  local name=$restore_name dest problem kept=''
  STEP=restore-env
  NEXT="read the line above; $name was not changed"
  if [ ! -d "$demo_home" ]; then
    stop 'no demo directory' "$RUN setup"
  fi
  if [ -t 0 ]; then
    stop "restore-env reads $name from a pipe, not from the keyboard" "$(restore_env_next "$name")"
  fi
  dest=$demo_home/$name
  # Read before the lock, so a pipe that never closes cannot hold up pause.
  restore_tmp=$(mktemp "$demo_home/.restore.XXXXXX")
  tr -d '\r' > "$restore_tmp"
  chmod 600 "$restore_tmp"
  need_demo
  if [ "$name" = demo.env ]; then
    problem=$(env_file_problem "$restore_tmp" "${DEMO_ENV_KEYS[@]}")
  else
    problem=$(env_file_problem "$restore_tmp" TUNNEL_TOKEN)
  fi
  if [ -n "$problem" ]; then
    stop "refused: the input is not a usable $name ($problem); $name was not changed" \
      "$(restore_env_next "$name")"
  fi
  if [ "$name" = demo.env ]; then
    compose_accepts "$restore_tmp"
  fi
  if [ -f "$dest" ] && [ ! -L "$dest" ] && [ "$(file_mode "$dest")" = 600 ] &&
    cmp -s "$restore_tmp" "$dest"; then
    done_line "$name already holds this copy; nothing was changed"
    return 0
  fi
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    kept=$(before_restore_name "$dest")
    # A second name for the old file, so there is no moment with no file at all.
    if ! ln "$dest" "$kept" 2>/dev/null; then
      mv "$dest" "$kept"
    fi
  fi
  mv "$restore_tmp" "$dest"
  restore_tmp=''
  if [ -n "$kept" ]; then
    if [ -f "$kept" ] && [ ! -L "$kept" ]; then
      chmod 600 "$kept" 2>/dev/null || printf 'note: %s keeps the mode it had\n' "$kept"
    fi
    printf 'kept the old %s as %s\n' "$name" "$kept"
  fi
  require_mode_600 "$dest"
  done_line "replaced $name; every name the demo needs has a value"
}

no_more_args() {
  if [ "$#" -ne 0 ]; then
    stop "unexpected argument $(quoted "$1")" 'run the command with only the arguments the guide shows'
  fi
}

resolve_home
if [ "$#" -lt 1 ]; then
  usage
fi
cmd=$1
shift
case "$cmd" in
  setup)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --replace) replace_env=1 ;;
        *) stop "unexpected argument $(quoted "$1")" 'run: prl-demo.sh setup [--replace]' ;;
      esac
      shift
    done
    cmd_setup
    ;;
  install)
    [ "$#" -eq 1 ] || stop 'install needs the release id' "$RUN status, which prints the install line"
    cmd_install "$1"
    ;;
  update)
    [ "$#" -eq 1 ] || stop 'update needs the release id' 'run the line demo-release.sh printed'
    cmd_update "$1"
    ;;
  rollback)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --allow-schema-ahead) allow_schema=1 ;;
        *)
          stop "unexpected argument $(quoted "$1")" \
            'run: prl-demo.sh rollback [--allow-schema-ahead]'
          ;;
      esac
      shift
    done
    cmd_rollback
    ;;
  publish)
    no_more_args "$@"
    cmd_publish
    ;;
  pause)
    no_more_args "$@"
    cmd_pause
    ;;
  resume)
    no_more_args "$@"
    cmd_resume
    ;;
  status)
    no_more_args "$@"
    cmd_status
    ;;
  logs)
    if [ "$#" -gt 1 ]; then
      stop 'logs takes at most one service name' 'run: prl-demo.sh logs [api|web|proxy|postgres|connector]'
    fi
    log_service=${1:-}
    case "$log_service" in
      '' | api | web | proxy | postgres | connector) ;;
      *)
        stop "unknown service $(quoted "$log_service")" \
          'use api, web, proxy, postgres, connector, or omit it'
        ;;
    esac
    cmd_logs
    ;;
  backup)
    no_more_args "$@"
    cmd_backup
    ;;
  prune)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --apply) apply_prune=1 ;;
        *) stop "unexpected argument $(quoted "$1")" 'run: prl-demo.sh prune [--apply]' ;;
      esac
      shift
    done
    cmd_prune
    ;;
  revoke)
    no_more_args "$@"
    cmd_revoke
    ;;
  restore-env)
    if [ "$#" -gt 1 ]; then
      stop 'restore-env takes at most one file name' 'run: prl-demo.sh restore-env [demo.env|tunnel.env]'
    fi
    restore_name=${1:-demo.env}
    case "$restore_name" in
      demo.env | tunnel.env) ;;
      *)
        stop "restore-env cannot replace $(quoted "$restore_name")" 'name demo.env or tunnel.env, or omit it'
        ;;
    esac
    cmd_restore_env
    ;;
  discard-database)
    no_more_args "$@"
    cmd_discard_database
    ;;
  *)
    usage
    ;;
esac
