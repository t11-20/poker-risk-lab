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

# -E makes a failing command inside a function run the trap below. Without it the shell
# exits and the stop: line is never printed.
set -Eeuo pipefail

# A failing command inside $(...) must not look like an empty success.
shopt -s inherit_errexit
# Ledger filenames and the database sort agree only in the C locale.
export LC_ALL=C
# Every file this process creates stays private unless a later chmod says otherwise.
umask 077

CF_DIGEST='sha256:1984c699f48667554b8249e4f4953bf3d217ec20a9f6974a3770fb79712087e4'
CLOUDFLARED_IMAGE="cloudflare/cloudflared:2026.12.2@${CF_DIGEST}"

STEP='prl-demo'
NEXT='read the lines above, fix the cause, and run the same command again'
locked=0
lock_dir=''
migrate_needs_revoke=0
migrate_dir=''
allow_schema=0
log_service=''
backup_path=''
replace_env=0
demo_home=''
project=''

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
  printf 'stop: %s failed\n' "$STEP" >&2
  printf 'next: %s\n' "$NEXT" >&2
  exit "$code"
}

finish() {
  local code=$?
  trap - ERR
  set +e
  if [ "$migrate_needs_revoke" -eq 1 ]; then
    if ! revoke_bootstrap; then
      printf 'stop: bootstrap revoke failed\n' >&2
      printf 'next: revoke CREATE on database prl from prl_migrator, then run the same command again\n' >&2
      code=1
    fi
    migrate_needs_revoke=0
  fi
  if [ "$locked" -eq 1 ]; then
    rm -rf "$lock_dir"
    locked=0
  fi
  exit "$code"
}

on_hangup() {
  # The terminal is gone. The revoke in finish still runs, and its lines go to a private file.
  if [ -n "$demo_home" ] && [ -d "$demo_home" ]; then
    exec >>"$demo_home/hangup.log" 2>&1 </dev/null
  else
    exec >/dev/null 2>&1 </dev/null
  fi
  printf 'stop: %s was interrupted by a hangup\n' "$STEP" >&2
  exit 129
}

trap on_err ERR
trap finish EXIT
# Each signal still runs finish, which revokes. These name the step that was cut short.
trap on_hangup HUP
trap 'printf "stop: %s was interrupted\n" "$STEP" >&2; exit 130' INT
trap 'printf "stop: %s was stopped\n" "$STEP" >&2; exit 143' TERM

stop() {
  printf 'stop: %s\n' "$1" >&2
  printf 'next: %s\n' "$2" >&2
  exit 1
}

done_line() {
  printf 'done: %s\n' "$1"
}

usage() {
  stop 'usage: prl-demo.sh <setup|install|publish|update|rollback|status|pause|resume|logs|backup>' \
    'run status to see the running release, including after you reconnect'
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
      stop "$1 is mode $mode, not 0600" "restore the file from your password manager or run setup --replace"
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
  if [ -n "${PRL_DEMO_HOME:-}" ]; then
    case "$PRL_DEMO_HOME" in
      /*) demo_home=$PRL_DEMO_HOME ;;
      *)
        stop 'PRL_DEMO_HOME must be an absolute path' 'unset it or set an absolute directory'
        ;;
    esac
  else
    demo_home=$HOME/prl-demo
  fi
  project=${PRL_DEMO_PROJECT:-prl-demo}
  case "$project" in
    '' | -* | *[!a-z0-9_-]*)
      stop "PRL_DEMO_PROJECT $(printf '%q' "$project") is not a compose project name" \
        'unset it or set a short name such as prl-demo'
      ;;
  esac
}

acquire_lock() {
  lock_dir=$demo_home/.lock
  local attempt=0 holder born now
  while [ "$attempt" -lt 2 ]; do
    if mkdir "$lock_dir" 2>/dev/null; then
      printf '%s\n' "$$" > "$lock_dir/pid"
      locked=1
      return 0
    fi
    holder=$(sed -n '1p' "$lock_dir/pid" 2>/dev/null || true)
    if [ -z "$holder" ]; then
      # The directory exists before its pid file. Removing it here would run two commands.
      now=$(date +%s)
      if ! born=$(stat -c %Y "$lock_dir" 2>/dev/null); then
        born=$(stat -f %m "$lock_dir")
      fi
      if [ $((now - born)) -lt 15 ]; then
        stop 'lock failed' 'another prl-demo.sh is starting; wait, then run the same command again'
      fi
    elif kill -0 "$holder" 2>/dev/null; then
      stop 'lock failed' "pid $holder is running prl-demo.sh; wait, then run the same command again"
    fi
    rm -rf "$lock_dir"
    attempt=$((attempt + 1))
  done
  stop 'lock failed' 'wait, then run the same command again'
}

need_demo() {
  if [ ! -d "$demo_home" ]; then
    stop 'no demo directory' 'run setup on this host first'
  fi
  if [ "$locked" -eq 0 ]; then
    acquire_lock
  fi
}

compose_in() {
  local dir=$1
  shift
  docker compose -p "$project" --project-directory "$dir" \
    --env-file "$dir/images.env" --env-file "$demo_home/demo.env" \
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
      stop "refusing: release id $(printf '%q' "$1") is not a single name" \
        'use the id from the next: line demo-release.sh printed'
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
    stop "refusing: no images.env for release $1" \
      'run demo-release.sh for that id on the Mac, then run this command again'
  fi
}

running_id() {
  basename "$(cd -P "$demo_home/current" && pwd)"
}

require_private_env() {
  if [ ! -f "$demo_home/demo.env" ] || [ ! -f "$demo_home/tunnel.env" ]; then
    stop 'demo.env or tunnel.env is missing' 'run setup, then run this command again'
  fi
  require_mode_600 "$demo_home/demo.env"
  require_mode_600 "$demo_home/tunnel.env"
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
  stop 'SELinux is enforcing' "run: chcon -R -t container_file_t $(printf '%q' "$demo_home")"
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
  local dir=$1 priv query
  STEP=migrate
  NEXT='the bootstrap privilege was revoked; read the lines above and run the same command again'
  migrate_dir=$(physical_dir "$dir")
  # The exit trap revokes when the job fails before schema prl exists.
  migrate_needs_revoke=1
  chmod 644 "$migrate_dir/apps/api/scripts/migrate.mjs" "$migrate_dir/apps/api/src/migration-files.ts"
  psql_c "$migrate_dir" -c 'GRANT CREATE ON DATABASE prl TO prl_migrator;'
  compose_in "$migrate_dir" run --rm -T --no-deps migrate </dev/null
  revoke_bootstrap
  migrate_needs_revoke=0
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
  NEXT='the role SQL failed; fix the error above and run install again'
  psql_sql "$dir" < "$dir/db/roles/0001_privilege_roles.sql"
  api=$(env_value PRL_API_IMAGE "$dir/images.env")
  [ -n "$api" ]
  docker run --rm --network none --read-only --user "$(id -u):$(id -g)" \
    --entrypoint node \
    -v "$dir/scripts/demo/scram-roles.mjs:/tool.mjs:ro" \
    -i "$api" /tool.mjs < "$demo_home/demo.env" | psql_sql "$dir"
}

assert_database_name() {
  local name
  STEP=database
  NEXT='this database is not the empty demo database; stop and inspect it before trying again'
  name=$(psql_at "$1" -c 'SELECT current_database();')
  name=${name%$'\r'}
  [ "$name" = 'prl' ]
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
      NEXT='readiness did not report ready; run logs api, fix the cause, and run the same command again'
      false
      ;;
  esac
  code=$(
    compose_in "$dir" exec -T proxy curl -fsS -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/ </dev/null
  )
  code=${code%$'\r'}
  [ "$code" = '200' ]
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
    [ "$got" = "$want" ]
  done
}

backup_to() {
  local dir=$1 backup_file mode count listing
  STEP=backup
  NEXT='fix the error above and run the same command again; the dump holds guest rows, so keep it private'
  mkdir -p "$demo_home/backups"
  backup_file=$demo_home/backups/prl-$(date -u +%Y%m%dT%H%M%SZ)-$$.dump
  # The login umask is whatever the owner happens to have. The dump lists every guest row.
  umask 077
  compose_in "$dir" exec -T postgres sh -ec \
    'export PGPASSWORD="$POSTGRES_PASSWORD"
     exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
    sh </dev/null > "$backup_file"
  [ -s "$backup_file" ]
  mode=$(file_mode "$backup_file")
  case "$mode" in
    600 | 0600) ;;
    *)
      rm -f "$backup_file"
      NEXT='the backup was removed because its mode was not 0600; run the same command again'
      false
      ;;
  esac
  listing=$(compose_in "$dir" exec -T postgres pg_restore -l < "$backup_file")
  count=$(printf '%s\n' "$listing" | grep -c 'TABLE DATA' || true)
  [ "$count" -ge 1 ]
  # A global, not stdout: $(backup_to) would set STEP in a subshell and lose the step name.
  backup_path=$backup_file
}

link_first_install() {
  local dir=$1 target
  if [ -L "$demo_home/current" ] || [ -d "$demo_home/current" ]; then
    target=$(physical_dir "$demo_home/current")
    if [ "$target" = "$dir" ]; then
      return 0
    fi
    stop "install refuses to move current off $(basename "$target")" \
      'run update for a later release; install only starts the first one'
  fi
  if [ -e "$demo_home/current" ]; then
    stop 'current exists and is not a release link' 'move that path aside, then run install again'
  fi
  ln -s "$dir" "$demo_home/current"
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

cmd_setup() {
  local token origin operator contact region superuser api_db cookie metrics deployer
  STEP=setup
  NEXT='fix the error above and run setup again'
  mkdir -p "$demo_home"
  need_demo
  if [ -e "$demo_home/demo.env" ] || [ -e "$demo_home/tunnel.env" ]; then
    if [ "$replace_env" -ne 1 ]; then
      stop 'demo.env or tunnel.env already exists' \
        'run setup --replace only when you mean to discard those files'
    fi
  fi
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
  local id=$1 dir name
  STEP=install
  need_demo
  require_id "$id"
  require_images "$id"
  require_private_env
  dir=$(physical_dir "$(release_dir "$id")")
  render_nginx "$dir"
  link_first_install "$dir"
  STEP=config
  NEXT='the compose files did not resolve; fix demo.env or demo.yaml and run install again'
  compose_in "$dir" --profile '*' config --quiet </dev/null
  compose_in "$dir" up -d --wait postgres </dev/null
  assert_database_name "$dir"
  apply_roles "$dir"
  migrate_release "$dir"
  require_ledger "$dir"
  STEP=private-start
  NEXT='read the lines above, then run install again'
  assert_private_ready "$dir"
  name=$(running_id)
  done_line "installed $name"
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
  case " $got " in
    *" $ip "*) ;;
    *)
      NEXT="the connector address is ${got:-missing}; expected $ip. Run the same command again"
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

cmd_publish() {
  need_demo
  require_private_env
  if [ ! -e "$demo_home/current" ]; then
    stop 'no release is current' 'run install, then publish'
  fi
  start_connector
}

cmd_pause() {
  STEP=pause
  NEXT='run pause again once the daemon answers'
  need_demo
  if [ ! -e "$demo_home/current" ]; then
    stop 'no release is current' 'there is no connector to pause'
  fi
  compose_in "$(physical_dir "$demo_home/current")" --profile tunnel stop connector </dev/null
  done_line 'connector stopped'
}

cmd_resume() {
  need_demo
  require_private_env
  if [ ! -e "$demo_home/current" ]; then
    stop 'no release is current' 'run install, then resume'
  fi
  start_connector
}

host_ports_ok() {
  local ports=$1
  case "$ports" in
    *'->'*)
      NEXT='a host port is published; check demo.yaml and run status again'
      false
      ;;
  esac
  printf 'no host port is published\n'
  printf 'A value such as 3000/tcp is inside a container. It is not a published host port.\n'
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

cmd_status() {
  local dir id previous ports newest
  STEP=status
  NEXT='run setup if this host has no demo yet, then install the release demo-release.sh printed'
  need_demo
  newest=$(list_releases)
  if [ ! -e "$demo_home/current" ]; then
    if [ -n "$newest" ]; then
      stop 'no release is current' \
        "run: bash \"\${PRL_DEMO_HOME:-\$HOME/prl-demo}/prl-demo.sh\" install $newest"
    fi
    stop 'no release is current' 'run demo-release.sh on the Mac, then the install line it printed'
  fi
  dir=$(physical_dir "$demo_home/current")
  id=$(running_id)
  if [ -f "$demo_home/previous-release" ]; then
    previous=$(sed -n '1p' "$demo_home/previous-release")
  else
    previous=none
  fi
  printf 'release: %s\n' "$id"
  printf 'previous: %s\n' "${previous:-none}"
  compose_in "$dir" --profile tunnel ps -a
  ports=$(compose_in "$dir" --profile tunnel ps --format '{{.Ports}}')
  host_ports_ok "$ports"
  if [ -f "$demo_home/update-state" ]; then
    printf 'update in progress: %s\n' "$(sed -n 's/^id=//p' "$demo_home/update-state")"
  fi
  done_line "status $id"
}

cmd_logs() {
  local dir
  STEP=logs
  NEXT='run status to see which services exist, then run logs again'
  need_demo
  if [ ! -e "$demo_home/current" ]; then
    stop 'no release is current' 'there are no demo logs yet'
  fi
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
  need_demo
  if [ ! -e "$demo_home/current" ]; then
    stop 'no release is current' 'start the demo with install before taking a backup'
  fi
  require_private_env
  dir=$(physical_dir "$demo_home/current")
  backup_to "$dir"
  done_line "wrote $backup_path"
}

prepare_update() {
  local id=$1 dir
  require_id "$id"
  require_images "$id"
  require_private_env
  if [ -f "$demo_home/rollback-state" ]; then
    stop "a rollback to $(sed -n 's/^target=//p' "$demo_home/rollback-state") is unfinished" \
      'run rollback again to finish it, then run this update'
  fi
  if [ -f "$demo_home/update-state" ]; then
    read_update_state
    if [ "$update_id" = "$id" ]; then
      return 0
    fi
    if step_done switch; then
      stop "an update to $update_id already moved current" \
        "run update $update_id to finish it, or rollback to return to $update_from"
    fi
    # current never moved, so the unfinished update can be left behind.
    printf 'replacing the unfinished update to %s; %s is still running\n' "$update_id" "$update_from"
    rm -f "$demo_home/update-state"
  fi
  if [ ! -e "$demo_home/current" ]; then
    stop 'no release is current' 'run install for the first release; update is for a later one'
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
  if [ -f "$demo_home/rollback-state" ]; then
    target=$(sed -n 's/^target=//p' "$demo_home/rollback-state")
    from=$(sed -n 's/^from=//p' "$demo_home/rollback-state")
    phase=$(sed -n 's/^phase=//p' "$demo_home/rollback-state")
    require_id "$target"
    case "$phase" in
      ready | switched) ;;
      *)
        stop "refusing rollback: phase $(printf '%q' "$phase") is not ready or switched" \
          'read rollback-state, then run rollback again'
        ;;
    esac
  else
    if [ -f "$demo_home/update-state" ]; then
      read_update_state
      if ! step_done switch; then
        stop "refusing rollback: the update to $update_id stopped before it moved current" \
          "$update_from is still running; run update $update_id to finish it, or update to a later id"
      fi
    fi
    if [ ! -f "$demo_home/previous-release" ]; then
      stop 'refusing rollback: no previous release' \
        'status shows the running release; there is nothing to roll back to'
    fi
    target=$(sed -n '1p' "$demo_home/previous-release")
    require_id "$target"
    if [ ! -f "$(release_dir "$target")/images.env" ]; then
      stop "refusing rollback: no images.env for release $target" \
        'keep the running release and fix forward'
    fi
    if [ ! -e "$demo_home/current" ]; then
      stop 'no release is current' 'there is nothing to roll back from'
    fi
    from=$(running_id)
    if [ "$target" = "$from" ]; then
      stop "refusing rollback: ${target} is the release already running" \
        'status shows that previous and current are the same release'
    fi
    dir=$(physical_dir "$(release_dir "$target")")
    expected=$(expected_ledger "$dir")
    actual=$(applied_ledger "$dir")
    printf 'ledger release %s\n' "$expected"
    printf 'ledger applied %s\n' "$actual"
    if [ "$actual" != "$expected" ] && [ "$allow_schema" -ne 1 ]; then
      stop "refusing rollback: ledger does not match release $target" \
        'run rollback --allow-schema-ahead if that release is known to run on this schema'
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

no_more_args() {
  if [ "$#" -ne 0 ]; then
    stop "unexpected argument $(printf '%q' "$1")" 'run the command with only the arguments status lists'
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
        *) stop "unexpected argument $(printf '%q' "$1")" 'run: prl-demo.sh setup [--replace]' ;;
      esac
      shift
    done
    cmd_setup
    ;;
  install)
    [ "$#" -eq 1 ] || stop 'install needs the release id' 'run the next: line demo-release.sh printed'
    cmd_install "$1"
    ;;
  update)
    [ "$#" -eq 1 ] || stop 'update needs the release id' 'run the next: line demo-release.sh printed'
    cmd_update "$1"
    ;;
  rollback)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --allow-schema-ahead) allow_schema=1 ;;
        *)
          stop "unexpected argument $(printf '%q' "$1")" \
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
        stop "unknown service $(printf '%q' "$log_service")" \
          'use api, web, proxy, postgres, connector, or omit it'
        ;;
    esac
    cmd_logs
    ;;
  backup)
    no_more_args "$@"
    cmd_backup
    ;;
  *)
    usage
    ;;
esac
