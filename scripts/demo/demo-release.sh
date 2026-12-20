#!/usr/bin/env bash
# Runs on the Mac, including bash 3.2. The release id is printed for the VPS command;
# nothing the next command needs is left in this shell.

set -Eeuo pipefail

STEP=release
NEXT='fix the named gate and run demo-release.sh again; nothing was transferred'
vps_alias=
id=
incoming_made=0
cleanup_next=
record_path=deploy/staging/release-signatures.json
older_release=0
# Commits that touch only these leave the release's images current. The list, and refusing an empty
# diff or a git failure, match staging.mjs (a test holds the lists equal); commit.dirty is not read here.
RELEASE_RECORD_PATHS='deploy/staging/release-signatures.json docs/production/final-readiness-report.md'
# The VPS shell expands this. PRL_DEMO_HOME is not used: an ssh command does not read the
# startup file that would set it, so the demo always lives in ~/prl-demo.
# shellcheck disable=SC2016
REMOTE_HOME='d="$HOME/prl-demo";'

on_err() {
  local code=$?
  trap - ERR
  set +e
  if [ "$code" -eq 0 ]; then
    code=1
  fi
  # A substitution has its own trap. Leaving it quiet means the parent prints one stop line.
  if [ "${BASH_SUBSHELL:-0}" -gt 0 ]; then
    exit "$code"
  fi
  cleanup_incoming
  printf 'stop: %s failed\n' "$STEP" >&2
  printf 'next: %s%s\n' "$cleanup_next" "$NEXT" >&2
  exit "$code"
}

on_signal() {
  trap - ERR INT TERM HUP
  set +e
  cleanup_incoming
  printf 'stop: %s was interrupted\n' "$STEP" >&2
  printf 'next: %s%s\n' "$cleanup_next" "run demo-release.sh again; release ${id:-none} was not installed" >&2
  exit 130
}

trap on_err ERR
trap on_signal INT TERM HUP

stop() {
  printf 'stop: %s\n' "$1" >&2
  printf 'next: %s\n' "$2" >&2
  exit 1
}

cleanup_incoming() {
  local by_hand
  if [ "$incoming_made" -eq 1 ] && [ -n "$vps_alias" ] && [ -n "$id" ]; then
    incoming_made=0
    # $id is checked to be one name, so it needs no quoting on the VPS.
    by_hand="ssh $vps_alias 'rm -rf ~/prl-demo/releases/.incoming-$id'"
    # Printed first, so a second Ctrl-C at a passphrase prompt still leaves the line on screen.
    printf 'removing the half-copied release on the VPS; if this does not finish, run: %s\n' "$by_hand" >&2
    if ssh "$vps_alias" "$REMOTE_HOME rm -rf \"\$d/releases/.incoming-$id\"" </dev/null; then
      printf 'removed releases/.incoming-%s on the VPS\n' "$id" >&2
    else
      printf 'could not remove releases/.incoming-%s on the VPS\n' "$id" >&2
      cleanup_next="run: $by_hand, then "
    fi
  fi
}

remote_bash() {
  # Quoted heredoc: this Mac must not expand the VPS script.
  ssh "$vps_alias" bash -s -- "$@" <<'EOF'
set -Eeuo pipefail
umask 077
demo=$HOME/prl-demo
# prl-demo.sh refuses a PRL_DEMO_HOME that is not where it lives, so a split home stops here first.
if [ -n "${PRL_DEMO_HOME:-}" ] && [ "$PRL_DEMO_HOME" != "$demo" ]; then
  printf 'PRL_DEMO_HOME is set on the VPS; remove that setting, since the demo lives in ~/prl-demo\n' >&2
  exit 1
fi
cmd=$1
shift
check_forward() {
  found=0
  bad=0
  text=
  if command -v ss >/dev/null 2>&1; then
    text=$(ss -lntH 'sport = :15001' 2>/dev/null || true)
  else
    text=$(lsof -nP -iTCP:15001 -sTCP:LISTEN -F n 2>/dev/null || true)
  fi
  old=$IFS
  IFS=$' \t\n'
  for tok in $text; do
    case "$tok" in
      127.0.0.1:15001 | '[::1]:15001' | n127.0.0.1:15001 | 'n[::1]:15001')
        found=1
        ;;
      0.0.0.0:15001 | '[::]:15001' | '*:15001' | n0.0.0.0:15001 | 'n[::]:15001' | 'n*:15001')
        bad=1
        found=1
        ;;
    esac
  done
  IFS=$old
  if [ "$bad" -eq 1 ]; then
    printf 'the registry forward listens beyond 127.0.0.1; close it and use the ssh -R line from step 3\n' >&2
    exit 1
  fi
  if [ "$found" -eq 0 ]; then
    printf 'nothing listens on 127.0.0.1:15001; open the forward with the ssh -R line from step 3\n' >&2
    exit 1
  fi
}
accept_id() {
  case "$1" in
    '' | -* | *[!A-Za-z0-9._-]*)
      printf 'refusing release id\n' >&2
      exit 1
      ;;
  esac
}
case "$cmd" in
  prepare)
    accept_id "$1"
    check_forward
    if [ -e "$demo/releases/$1" ]; then
      printf 'release directory %s exists on the VPS; run demo-release.sh again for a new id\n' "$1" >&2
      exit 1
    fi
    rm -rf "$demo/releases/.incoming-$1"
    mkdir -p "$demo/releases/.incoming-$1" "$demo/backups"
    ;;
  finalize)
    accept_id "$1"
    api=$2
    web=$3
    inc=$demo/releases/.incoming-$1
    chmod 644 "$inc/apps/api/scripts/migrate.mjs" "$inc/apps/api/src/migration-files.ts"
    # This script arrives on stdin. A command that read stdin would swallow the rest of it.
    docker pull "$api" </dev/null >&2
    docker pull "$web" </dev/null >&2
    arch=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$api" </dev/null) || exit 1
    arch=${arch%$'\r'}
    if [ "$arch" != 'linux/arm64' ]; then
      printf 'api image is %s, not the linux/arm64 this VPS runs\n' "$arch" >&2
      exit 1
    fi
    arch=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$web" </dev/null) || exit 1
    arch=${arch%$'\r'}
    if [ "$arch" != 'linux/arm64' ]; then
      printf 'web image is %s, not the linux/arm64 this VPS runs\n' "$arch" >&2
      exit 1
    fi
    printf 'PRL_API_IMAGE=%s\nPRL_WEB_IMAGE=%s\n' "$api" "$web" > "$inc/images.env"
    # A rename, so a prl-demo.sh that is running keeps reading the file it started with.
    cp "$inc/scripts/demo/prl-demo.sh" "$demo/.prl-demo.sh.new"
    chmod 755 "$demo/.prl-demo.sh.new"
    mv "$demo/.prl-demo.sh.new" "$demo/prl-demo.sh"
    mv "$inc" "$demo/releases/$1"
    # prl-demo.sh links current only when an install has finished.
    if [ -e "$demo/current" ]; then
      printf 'update\n'
    else
      printf 'install\n'
    fi
    ;;
  *)
    printf 'unknown remote command\n' >&2
    exit 1
    ;;
esac
EOF
}

# bash 3.2 misparses a heredoc inside $(...), so the heredoc lives in a function.
read_record() {
  node - "$record_path" <<'NODE'
const fs = require("fs");
const record = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
function out(key, value) {
  if (typeof value !== "string" || /[\n\r]/.test(value)) process.exit(2);
  process.stdout.write(key + "=" + value + "\n");
}
if (!record || !record.commit || !record.images || !record.images.api || !record.images.web) {
  process.exit(2);
}
out("sha", record.commit.sha);
out("registry", record.registry);
out("apiRepo", record.images.api.repository);
out("apiDigest", record.images.api.registryDigest);
out("webRepo", record.images.web.repository);
out("webDigest", record.images.web.registryDigest);
NODE
}

# Signing a release is followed by a commit of its record, so HEAD may be past the release by those.
# A process substitution loses git's exit status, so the diff is read into a variable first.
only_records_since() {
  local path names
  git merge-base --is-ancestor "$1" HEAD || return 1
  names=$(git diff --name-only --no-renames "$1" HEAD) ||
    stop "git could not list the files changed since the release commit $1" \
      "run: git diff --name-only $1 HEAD to see why, repair this checkout, then run demo-release.sh again"
  while IFS= read -r path; do
    case " $RELEASE_RECORD_PATHS " in
      *" $path "*) ;;
      *) return 1 ;;
    esac
  done < <(printf '%s\n' "$names")
}

if [ "$#" -eq 2 ] && [ "$1" = --older-release ]; then
  older_release=1
  shift
fi
if [ "$#" -ne 1 ]; then
  stop 'usage: demo-release.sh [--older-release] <ssh-alias>' 'pass the SSH alias and nothing else'
fi
case "$1" in
  '' | -* | *[[:space:]]* | *[!A-Za-z0-9._@:-]*)
    stop "refusing ssh alias $(printf '%q' "$1")" 'pass the alias from your SSH config, with no spaces'
    ;;
esac
vps_alias=$1

if [ -n "${PRL_DEMO_HOME:-}" ]; then
  stop 'PRL_DEMO_HOME is set on this Mac; the demo always lives in ~/prl-demo on the VPS' \
    'run: unset PRL_DEMO_HOME, then run demo-release.sh again'
fi

root=$(git rev-parse --show-toplevel)
cd "$root"

failed=
if ! pnpm run security:image-provenance; then
  failed=security:image-provenance
fi
if ! pnpm run security:containers; then
  failed="${failed:+$failed }security:containers"
fi
if ! curl -fsS -o /dev/null http://127.0.0.1:5001/v2/; then
  failed="${failed:+$failed }local-registry"
fi

sha=
registry=
api_repo=
api_digest=
web_repo=
web_digest=
record_text=
if record_text=$(read_record); then
  record_ok=1
else
  record_ok=0
  failed="${failed:+$failed }release-record"
  record_text=
fi
if [ "$record_ok" -eq 1 ]; then
  while IFS= read -r line; do
    case "$line" in
      sha=*) sha=${line#sha=} ;;
      registry=*) registry=${line#registry=} ;;
      apiRepo=*) api_repo=${line#apiRepo=} ;;
      apiDigest=*) api_digest=${line#apiDigest=} ;;
      webRepo=*) web_repo=${line#webRepo=} ;;
      webDigest=*) web_digest=${line#webDigest=} ;;
      '') ;;
      *) failed="${failed:+$failed }release-record" ;;
    esac
  done <<EOF
$record_text
EOF
  api_hex=${api_digest#sha256:}
  web_hex=${web_digest#sha256:}
  if [ "${#sha}" -ne 40 ] || [ -n "${sha##[0-9a-f]*}" ]; then
    failed="${failed:+$failed }release-record"
  fi
  case "$sha" in
    *[!0-9a-f]*) failed="${failed:+$failed }release-record" ;;
  esac
  if [ "$registry" != '127.0.0.1:5001' ]; then
    failed="${failed:+$failed }release-record"
  fi
  if [ "$api_repo" != 'prl-api' ] || [ "$web_repo" != 'prl-web' ]; then
    failed="${failed:+$failed }release-record"
  fi
  if [ "${#api_hex}" -ne 64 ] || [ "${#web_hex}" -ne 64 ]; then
    failed="${failed:+$failed }release-record"
  fi
  case "$api_hex$web_hex" in
    *[!0-9a-f]*) failed="${failed:+$failed }release-record" ;;
  esac
fi

if [ "${#sha}" -eq 40 ]; then
  id=$(date -u +%Y%m%dT%H%M%SZ)-${sha:0:12}
else
  id=unknown
fi

if [ "${#sha}" -eq 40 ] && git cat-file -e "$sha^{commit}" 2>/dev/null; then
  if git grep -q 'Read this first' "$sha" -- apps/web/src; then
    printf 'this release shows the Read this first notice\n'
  else
    printf 'this release does not show the Read this first notice\n'
  fi
  if git grep -q 'It is written for adults.' "$sha" -- apps/web/src; then
    printf 'this release shows the adult sentence\n'
  else
    printf 'this release does not show the adult sentence\n'
  fi
else
  failed="${failed:+$failed }release-commit"
fi

# The images hold the release commit's app, not this checkout's, so an old record ships an old app.
head=$(git rev-parse HEAD)
if [ "${#sha}" -eq 40 ] && git cat-file -e "$sha^{commit}" 2>/dev/null && [ "$sha" != "$head" ] &&
  ! only_records_since "$sha"; then
  behind=$(git rev-list --count "$sha..HEAD")
  ahead=$(git rev-list --count "HEAD..$sha")
  distance="HEAD is $behind commit(s) past it"
  if [ "$ahead" -gt 0 ]; then
    distance="$distance, and it is $ahead commit(s) HEAD does not have"
  fi
  if [ "$older_release" -eq 1 ]; then
    printf 'note: shipping the older release %s on purpose; this checkout is %s (%s)\n' "$sha" "$head" \
      "$distance"
  else
    rebuild='build and sign a release from this checkout (go-live.md 2.1 to 2.4), then run demo-release.sh'
    stop "the signed release was built from $sha, not this checkout $head ($distance)" \
      "$rebuild again; to ship the older one on purpose, run demo-release.sh --older-release $vps_alias"
  fi
fi

# git archive reads the commit. A local edit of these paths would not be what the VPS runs.
if [ -n "$(git status --porcelain -- deploy/demo scripts/demo)" ]; then
  failed="${failed:+$failed }deploy-tools-dirty"
fi

if [ -n "$failed" ]; then
  stop "a release gate failed ($failed); do not transfer release $id" \
    'fix the named gate and run demo-release.sh again; nothing was transferred'
fi

api_ref="127.0.0.1:15001/${api_repo}@${api_digest}"
web_ref="127.0.0.1:15001/${web_repo}@${web_digest}"
printf 'release: %s\n' "$id"

STEP=transfer
NEXT="read the lines above and run demo-release.sh again; release $id was not installed"
incoming_made=1
remote_bash prepare "$id"
into="$REMOTE_HOME cd \"\$d/releases/.incoming-$id\" &&"
# tar may stop at the end-of-archive blocks (bsdtar does); the rest of git archive's record must still be
# read, or a late write of it dies of SIGPIPE and pipefail stops the transfer with 141.
untar="tar -xf - && cat >/dev/null"
git archive "$sha" \
  docker-compose.staging.yml \
  deploy/staging/nginx.conf \
  apps/api/scripts/migrate.mjs \
  apps/api/src/migration-files.ts \
  db/roles \
  db/migrations | ssh "$vps_alias" "$into $untar"
tools=$(git rev-parse HEAD)
git archive "$tools" \
  deploy/demo/demo.yaml \
  scripts/demo/make-demo-nginx.mjs \
  scripts/demo/scram-roles.mjs \
  scripts/demo/prl-demo.sh | ssh "$vps_alias" "$into $untar"
ssh "$vps_alias" "$into cat > release-signatures.json" < "$record_path"

status=0
verb=$(remote_bash finalize "$id" "$api_ref" "$web_ref") || status=$?
if [ "$status" -ne 0 ]; then
  cleanup_incoming
  stop 'transfer failed' "$cleanup_next$NEXT"
fi
incoming_made=0
case "$verb" in
  install | update) ;;
  *)
    stop "the VPS did not say whether to install or update ($(printf '%q' "$verb"))" \
      'read the lines above and run demo-release.sh again'
    ;;
esac
printf 'next: on the VPS, run the line below\n'
printf 'bash ~/prl-demo/prl-demo.sh %s %s\n' "$verb" "$id"
printf 'done: transferred %s\n' "$id"
