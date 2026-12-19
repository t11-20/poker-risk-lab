# Poker Risk Lab on an existing Oracle ARM server

This guide installs, updates and rolls back the public, play-money interview demo. You need an
existing single-operator Oracle Ampere A1 VPS, Bash, a Mac with a signed release and its local
registry, and a domain you control. Stop at the first failed check.
The commands below run on the **VPS** unless marked **Mac**. Use separate terminals for each.
A block that can fail starts with `set +e` and runs its checks in `(...)`. `set -euo pipefail` and
`exit` stay inside that subshell, so a failure prints `stop:` and leaves the login shell and its
variables alone. Anything a later block needs is written under `~/prl-demo` or assigned after the
subshell. A block that needs `ID`, `PRL_DEMO_RELEASE` or `OLD` prints a `stop:` line naming the
missing one and does nothing else.

The browser sees one HTTPS hostname. A named Cloudflare Tunnel reaches nginx over a dedicated
Docker bridge on the same host. nginx sends `/api/`, including `/api/v1/ws`, to one API process
and other requests to Next.js. PostgreSQL uses a separate project volume. No service publishes
a host port. The tunnel connector needs outbound access to Cloudflare on port 7844.
There is no Workers build, public image registry or second public hostname.
A release shows a short **Read this first** notice on each new browser tab, and says it is
written for adults, only when that release's own source contains those sentences. The notice
asks the visitor for nothing. Step 2 prints one line for each. Decide what to publish from
those two lines before step 8.

The repository's [legal review register](legal-review-requirements.md) remains open. The pages
carry draft language and guest activity is stored. The app names no age and has no age check.
The separate [go-live checklist](go-live.md) applies before charging learners.

The database bootstrap and credential generation are for first install only. Step 3 can affect
every service on the domain. The app starts privately in step 6 and goes public in step 8.
Later releases follow §9, which reuses steps 2 and 4.

Everything lives in `~/prl-demo`. `demo.env` and `tunnel.env` there are shared by every release.
Each release gets its own `releases/<id>` directory holding its archive, signature record,
`images.env`, `demo-nginx.conf` and `demo.yaml`, and `current` points at the one that runs.

## 1. Check the existing machine

In OCI, open **Compute → Instances → your instance**. Confirm the shape, running status,
region, boot volume and public SSH address. Check the tenancy's cost analysis and current
[Always Free allowance][oci-free].
The published A1 allowance is now 2 OCPUs and 12 GB across the tenancy. Check actual charges
for an older 24 GB instance. Leave its shape and other services alone.

[oci-free]: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

On the **Mac**, use your existing SSH alias or replace the example with the correct login and host.
Check the host key against your records. Keep this terminal open.

```bash
VPS=your-oracle-ssh-alias
ssh "$VPS"
```

On the VPS, check the OS, available memory and space, workloads and routes.

```bash
uname -m
cat /etc/os-release
free -h
df -h "$HOME"
docker info --format '{{.Architecture}} {{.DockerRootDir}}'
docker compose version
docker compose ls -a
docker ps --format '{{.Names}} {{.Status}} {{.Ports}}'
docker network inspect $(docker network ls -q) --format '{{.Name}} {{json .IPAM.Config}}'
docker stats --no-stream
ip route
ss -lnt
python3 --version
```

Expect `aarch64`, Python 3.9+, a working Docker Engine and Compose **2.24.4+**
([override syntax](https://docs.docker.com/reference/compose-file/merge/)). If missing, use
the [installation guide for the detected Linux distribution](https://docs.docker.com/engine/install/)
and [Compose plugin instructions](https://docs.docker.com/compose/install/linux/). Avoid replacing
an existing engine on a shared machine. Confirm space on the Docker data filesystem too.
Leave a few GB of RAM and disk headroom for the demo, database growth and image updates.
The example assumes the project name `prl-demo`, TCP port 15001 on loopback and subnet
`172.30.245.0/29` are unused. If the subnet overlaps a Docker network or host route, choose a
free one and change all three `PRL_DEMO_` values in `demo.env` in step 3 before step 4:
`PRL_DEMO_EDGE_SUBNET`, `PRL_DEMO_PROXY_IP` and `PRL_DEMO_CONNECTOR_IP`. Both addresses are fixed,
so neither can take the other's. Step 4 derives nginx's trusted peer and its 403 rule from the
connector address. It refuses the gateway (the subnet's first host), network and broadcast
addresses, and a proxy address equal to the connector's.

## 2. Verify and transfer the release

In a second **Mac** terminal, from the repository root, set the same SSH alias.
Verify the signatures and scan the images using the matching build manifest. The application
files come from the commit named in the verified signature record. The demo overlay and nginx
generator come from this checkout's commit, so a fix to the deploy tooling does not need a
re-signed release. Those two paths must have no local changes. The record is read with Node,
which these gates already require. The registry check discards its body: that body is `{}`
with no trailing newline, so it would otherwise prefix the id. This block does not enable
errexit, so a failed gate leaves the terminal open. It prints one line for the notice and one
for the adult sentence, by searching the release commit. When every gate passed, its last line
is the id and `GATES_OK` is that id. A `stop:` line means do not transfer: `GATES_OK` is empty
and the next block refuses.

```bash
VPS=your-oracle-ssh-alias
RECORD=deploy/staging/release-signatures.json
GATES_OK=
failed=
if ! pnpm run security:image-provenance; then
  failed="security:image-provenance"
fi
if ! pnpm run security:containers; then
  failed="${failed:+$failed }security:containers"
fi
if ! curl -fsS -o /dev/null http://127.0.0.1:5001/v2/; then
  failed="${failed:+$failed }local-registry"
fi
RELEASE=$(node -e '
const fs = require("fs");
const record = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
process.stdout.write(record.commit.sha);
' "$RECORD")
if git cat-file -e "$RELEASE^{commit}"; then
  if git grep -q 'Read this first' "$RELEASE" -- apps/web/src; then
    printf 'this release shows the Read this first notice\n'
  else
    printf 'this release does not show the Read this first notice\n'
  fi
  if git grep -q 'It is written for adults.' "$RELEASE" -- apps/web/src; then
    printf 'this release shows the adult sentence\n'
  else
    printf 'this release does not show the adult sentence\n'
  fi
else
  failed="${failed:+$failed }release-commit"
fi
if git diff --quiet HEAD -- deploy/demo scripts/demo; then
  TOOLS=$(git rev-parse HEAD)
else
  failed="${failed:+$failed }deploy-tools-dirty"
fi
ID=$(date -u +%Y%m%dT%H%M%SZ)-${RELEASE:0:12}
if [ -n "$failed" ]; then
  printf 'stop: a release gate failed (%s); do not transfer release %s\n' "$failed" "$ID" >&2
else
  GATES_OK=$ID
  printf '%s\n' "$ID"
fi
```

Create a **new**, private release directory. On a first install `~/prl-demo` must not exist:
`ssh "$VPS" 'test ! -e prl-demo'` must succeed, otherwise stop and inspect it. The SQL
migrations in the archive give you the expected filenames. The migration job runs the SQL
already bundled in the signed API image.

```bash
set +e
(
  set -euo pipefail
  reason='transfer failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  [ -n "${ID:-}" ] || { reason='ID is unset'; die; }
  [ "${GATES_OK:-}" = "$ID" ] || { reason="gates did not pass for release $ID"; die; }
  ssh "$VPS" "umask 077 && mkdir -p prl-demo/releases prl-demo/backups && mkdir prl-demo/releases/$ID"
  git archive "$RELEASE" docker-compose.staging.yml deploy/staging/nginx.conf \
    apps/api/scripts/migrate.mjs apps/api/src/migration-files.ts db/roles db/migrations |
    ssh "$VPS" "cd prl-demo/releases/$ID && tar -xf -"
  git archive "$TOOLS" deploy/demo/demo.yaml scripts/demo/make-demo-nginx.mjs |
    ssh "$VPS" "cd prl-demo/releases/$ID && tar -xf -"
  scp "$RECORD" "$VPS:prl-demo/releases/$ID/"
)
```

Open a temporary reverse SSH forward from the **Mac**. This gives processes on the VPS
loopback access to the Mac's local registry while this command is running. Use only on a
trusted host with SSH GatewayPorts disabled. Do not open a public registry port.

```bash
ssh -o ExitOnForwardFailure=yes -N -R 127.0.0.1:15001:127.0.0.1:5001 "$VPS"
```

Back on the VPS, set `ID` to the value the Mac printed. Check that the listener is **only** on
127.0.0.1. If it is on all interfaces, end the forward immediately. Pull by the signed digests.
Docker verifies the content on pull.

```bash
ID=paste-the-id-the-mac-printed
set +e
(
  set -euo pipefail
  reason='image pull failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  [ -n "${ID:-}" ] || { reason='ID is unset'; die; }
  cd "$HOME/prl-demo/releases/$ID"
  umask 077
  ss -lnt 'sport = :15001'
  chmod 644 apps/api/scripts/migrate.mjs apps/api/src/migration-files.ts
  python3 - 127.0.0.1:15001 <<'PY'
import json, pathlib, subprocess, sys
release = json.loads(pathlib.Path('release-signatures.json').read_text())
registry = sys.argv[1]
lines = []
for service in ('api', 'web'):
    image = release['images'][service]
    ref = f"{registry}/{image['repository']}@{image['registryDigest']}"
    subprocess.run(['docker', 'pull', ref], check=True)
    arch = subprocess.check_output(['docker', 'image', 'inspect', '--format',
                                    '{{.Os}}/{{.Architecture}}', ref], text=True).strip()
    if arch != 'linux/arm64':
        raise SystemExit(f'{service}: expected linux/arm64, got {arch}')
    lines.append(f'PRL_{service.upper()}_IMAGE={ref}\n')
with open('images.env', 'x') as file:
    file.writelines(lines)
PY
)
```

End the forward with **Ctrl+C** in the second Mac terminal. The VPS uses the local images
with pull policy `never`. Keep the Mac's registry and signing key private and available for recovery.

## 3. Prepare Cloudflare without publishing the URL

1. Choose a first-level hostname such as `poker-risk-lab.example.com`. If the domain already
   uses Cloudflare DNS, skip the nameserver change. Otherwise, export the current DNS records,
   add the domain on the Free plan, and compare every record, including mail, DKIM, SPF, DMARC,
   verification records and unrelated subdomains. Keep unrelated services' proxy settings intact.
   Follow [Cloudflare's DNSSEC transition](https://developers.cloudflare.com/dns/dnssec/) before
   [changing nameservers](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/).
   Check existing websites and mail after activation and restore DNSSEC with the new DS record.
2. In [Networking → Tunnels](https://developers.cloudflare.com/tunnel/get-started/), create
   `prl-demo` and select Docker. Copy just the token from the connector command into your
   password manager. The Compose service below runs the connector. Leave the route unpublished.
3. On the VPS, pull the [pinned cloudflared release][cloudflared-release] from the official image.
   Enter the token at the hidden prompt. This writes `demo.env` and `tunnel.env` once, in
   `~/prl-demo`, for every release to share. Keep both private. If you keep
   local copies in a checkout, use the ignored paths `deploy/demo/demo.env` and
   `deploy/demo/tunnel.env`. Docker administrators can read container environment variables.

[cloudflared-release]: https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2

```bash
set +e
(
  set -euo pipefail
  reason='demo.env was not written'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  cd "$HOME/prl-demo"
  CONNECTOR=cloudflare/cloudflared:2026.12.2
CONNECTOR+=@sha256:1984c699f48667554b8249e4f4953bf3d217ec20a9f6974a3770fb79712087e4
docker pull "$CONNECTOR"
python3 - "$CONNECTOR" <<'PY'
import getpass, os, secrets, sys
os.umask(0o077)
token = getpass.getpass('Cloudflare tunnel token: ').strip()
assert token and not any(c.isspace() for c in token)
with open('tunnel.env', 'x') as file:
    file.write('TUNNEL_TOKEN=' + token + '\n')
with open('demo.env', 'x') as file:
    file.write('CLOUDFLARED_IMAGE=' + sys.argv[1] + '\n')
    for key in ('DB_SUPERUSER_PASSWORD', 'API_DB_PASSWORD', 'SESSION_COOKIE_SECRET', 'METRICS_TOKEN'):
        value = secrets.token_hex(32)
        file.write(f'PRL_STAGING_{key}={value}\n')
    file.write('DEPLOYER_PASSWORD=' + secrets.token_hex(32) + '\n')
    file.write('''PRL_STAGING_DB_SUPERUSER=prl_admin
PRL_STAGING_DB_NAME=prl
PRL_STAGING_API_DB_USER=prl_api
PRL_STAGING_PUBLIC_ORIGIN=https://poker-risk-lab.example.com
PRL_STAGING_LOG_LEVEL=info
PRL_STAGING_DB_PORT=15432
PRL_STAGING_HTTPS_PORT=18443
PRL_LEGAL_OPERATOR=
PRL_LEGAL_CONTACT=
PRL_LEGAL_HOSTING_REGION=
PRL_DEMO_EDGE_SUBNET=172.30.245.0/29
PRL_DEMO_PROXY_IP=172.30.245.3
PRL_DEMO_CONNECTOR_IP=172.30.245.2
''')
PY
)
```

Edit `demo.env` privately. Set the actual public HTTPS origin with no trailing slash,
operator, contact and hosting region. Quote values containing spaces with single quotes.
Change the three `PRL_DEMO_` values together only if step 1 found the subnet in use.
The `PRL_STAGING_` names and two port values satisfy interpolation of the base file.
Both host port mappings are removed below. Never copy the development or staging secrets.

## 4. Configure the private proxy and demo services

Use the same VPS shell, with `ID` still set. Generate an nginx config from this release's
`nginx.conf` that retains its WebSocket handling, privacy logging and HSTS. Cloudflare
terminates HTTPS and the connector reaches nginx over a dedicated Docker bridge. Never publish
nginx's HTTP port on the host. The generator stops if the release's nginx config has changed
shape: an anchor missing, repeated, reordered or not on its own line, or any other directive in
a region the edge block replaces. It also stops if the `PRL_DEMO_` addresses in `demo.env` cannot
work. It prints no other value. Run it with the release's API image, which already has Node.
The image runs as uid 1000 and `demo.env` is mode 0600, so the process runs as the file owner.

```bash
set +e
(
  set -euo pipefail
  reason='proxy config failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  [ -n "${ID:-}" ] || { reason='ID is unset'; die; }
  cd "$HOME/prl-demo/releases/$ID"
  api=$(sed -n 's/^PRL_API_IMAGE=//p' images.env)
  [ -n "$api" ] || { reason='PRL_API_IMAGE is unset'; die; }
  docker run --rm --network none --read-only --user "$(id -u):$(id -g)" \
    --entrypoint node \
    -v "$PWD/scripts/demo:/tools:ro" \
    -v "$HOME/prl-demo/demo.env:/demo.env:ro" \
    -i "$api" /tools/make-demo-nginx.mjs /demo.env \
    < deploy/staging/nginx.conf > demo-nginx.conf.new
  mv demo-nginx.conf.new demo-nginx.conf
  chmod 644 demo-nginx.conf
  test -e demo.yaml || cp deploy/demo/demo.yaml demo.yaml
)
```

The overlay `demo.yaml` holds no secrets. It clears the host port mappings, opens guest seating,
fixes both addresses on the `edge` bridge and gives the deployer login to a one-shot job. The
serving image omits the migration runner and its TypeScript helper, so the job mounts both
read-only from the release archive. Read it before continuing.

On a first install only, point `current` at this release. `-n` makes it refuse an existing link.
The path is absolute, so the link is the release even when the previous block left the shell
inside that directory.

```bash
set +e
(
  set -euo pipefail
  reason='current link failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  [ -n "${ID:-}" ] || { reason='ID is unset'; die; }
  ln -sn "$HOME/prl-demo/releases/$ID" "$HOME/prl-demo/current"
)
```

Write the helpers once. `prl_demo_compose` always uses the same project name.
`PRL_DEMO_RELEASE` selects another release directory for §9. `prl_demo_admin` runs psql in the
database container and does not read stdin unless its first argument is `--sql`. Source the file
again after reconnecting. The quiet check validates the configuration without printing credentials.
On an SELinux-enforcing host, if a bind mount gets a permission denial, assign an appropriate
container file label to these specific new files. Keep SELinux enabled.

```bash
set +e
(
  set -euo pipefail
  reason='demo shell failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  cat > "$HOME/prl-demo/demo-shell.sh" <<'EOF'
# exec -T reads the shell's stdin. Close it unless --sql asks for a heredoc, a file or a pipe,
# so a later line of a pasted block is not swallowed.
prl_demo_compose() {
  local dir
  dir=$(cd -P "${PRL_DEMO_RELEASE:-$HOME/prl-demo/current}" && pwd) || return
  docker compose -p prl-demo --project-directory "$dir" \
    --env-file "$dir/images.env" --env-file "$HOME/prl-demo/demo.env" \
    -f "$dir/docker-compose.staging.yml" -f "$dir/demo.yaml" "$@"
}
prl_demo_admin() {
  if [ "${1:-}" != --sql ]; then
    prl_demo_admin --sql "$@" </dev/null
    return
  fi
  shift
  prl_demo_compose exec -T postgres sh -ec '
    export PGPASSWORD="$POSTGRES_PASSWORD"
    exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
  ' sh "$@"
}
EOF
  source "$HOME/prl-demo/demo-shell.sh"
  prl_demo_compose --profile '*' config --quiet
  prl_demo_compose --profile '*' config --services
  prl_demo_compose --profile '*' config --images
)
```

Confirm there are six services including the one-time job, and the two application image
digests match the Mac's verified record. Keep the full resolved Compose configuration private.

## 5. Initialise an empty demo database once

Start only this project's PostgreSQL instance. The base volume name contains the word
`staging`, but Compose prefixes it with the isolated project name `prl-demo`.
Check that the volume is new and the database has no existing application schema or logins.

```bash
set +e
(
  set -euo pipefail
  reason='database check failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  source "$HOME/prl-demo/demo-shell.sh"
  cd "$HOME/prl-demo/current"
  prl_demo_compose up -d --wait postgres
  prl_demo_compose ps
  prl_demo_admin --sql <<'SQL'
SELECT current_database(), current_user, to_regnamespace('prl');
SELECT rolname FROM pg_roles WHERE rolname IN ('prl_api','prl_deployer','prl_app','prl_migrator');
SQL
)
```

Expect database `prl`, user `prl_admin`, an empty schema result and zero role rows.
If any differ, stop. For a fresh instance create the two privilege roles, then the two
login roles. The block reads the generated hexadecimal passwords from `demo.env` and sends
PostgreSQL only a SCRAM verifier for each, never the password. Nothing is put in command
history. Keep tracing off.

```bash
set +e
(
  set -euo pipefail
  reason='role setup failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  source "$HOME/prl-demo/demo-shell.sh"
  prl_demo_admin --sql < db/roles/0001_privilege_roles.sql
  python3 - <<'PY' | prl_demo_admin --sql
import base64, hashlib, hmac, os, re
from pathlib import Path
env = Path.home() / 'prl-demo' / 'demo.env'
values = dict(line.split('=', 1) for line in env.read_text().splitlines() if '=' in line)

def verifier(password):
    salt, rounds = os.urandom(16), 4096
    salted = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, rounds)
    client = hmac.new(salted, b'Client Key', 'sha256').digest()
    server = hmac.new(salted, b'Server Key', 'sha256').digest()
    stored = hashlib.sha256(client).digest()
    b64 = lambda raw: base64.b64encode(raw).decode()
    return f'SCRAM-SHA-256${rounds}:{b64(salt)}${b64(stored)}:{b64(server)}'

print('BEGIN;')
for role, key, group in (('prl_api', 'PRL_STAGING_API_DB_PASSWORD', 'prl_app'),
                         ('prl_deployer', 'DEPLOYER_PASSWORD', 'prl_migrator')):
    assert re.fullmatch('[0-9a-f]{64}', values[key]), key
    print(f"DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '{role}') THEN "
          f"CREATE ROLE {role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; "
          "END IF; END $$;")
    print(f"ALTER ROLE {role} LOGIN PASSWORD '{verifier(values[key])}';")
    print(f'GRANT {group} TO {role};')
print('COMMIT;')
PY
)
```

Both commands are safe to run again. The first creates only missing privilege roles. The second
is one transaction: an error rolls all of it back, and a re-run creates only missing logins and
sets their passwords from `demo.env` again. If either stopped part-way, read the error and run
both again. A PostgreSQL log line about a failed statement can then hold a verifier at most.

Run the first migration as the deployer. The block grants the bootstrap privilege, runs the
one-shot job, and withdraws the privilege whether or not the job succeeded. If the job failed,
read its output, fix the cause and run the whole block again. The runner skips files already in
its ledger. The API login must have schema usage and no schema creation permission. Do not
load development seeds.

```bash
set +e
(
  set -euo pipefail
  reason='migration block failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  source "$HOME/prl-demo/demo-shell.sh"
  prl_demo_admin -c 'GRANT CREATE ON DATABASE prl TO prl_migrator;'
  # The REVOKE has to run even when the job fails, so the job's status is saved first.
  # A failure in `||` does not fire the ERR trap, which would skip the REVOKE.
  migrated=0
  prl_demo_compose run --rm -T --no-deps migrate </dev/null || migrated=$?
  prl_demo_admin --sql <<'SQL'
REVOKE CREATE ON DATABASE prl FROM prl_migrator;
SELECT has_schema_privilege('prl_api','prl','USAGE') AS can_use,
       has_schema_privilege('prl_api','prl','CREATE') AS can_create;
SQL
  if [ "$migrated" -ne 0 ]; then
    reason='migration job failed'
    die
  fi
  echo 'migration job succeeded'
)
```

Compare the ledger's count and last filename with the release's migration files. Run this
from the release directory whose job you just ran.

```bash
set +e
(
  set -euo pipefail
  reason='ledger check failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  source "$HOME/prl-demo/demo-shell.sh"
  expected=$(python3 -c '
import re
from pathlib import Path
files = sorted(p.name for p in Path("db/migrations").iterdir()
               if p.is_file() and re.fullmatch(r"[0-9]{4}_[a-z0-9]+(?:_[a-z0-9]+)*\.sql", p.name))
print(f"{len(files)}|{files[-1]}")
')
  actual=$(prl_demo_admin -Atc 'SELECT count(*), max(version COLLATE "C") FROM prl.schema_migrations;')
  printf 'Expected %s\nApplied  %s\n' "$expected" "$actual"
  reason='ledger does not match this release'
  test "$actual" = "$expected"
)
```

## 6. Start privately and verify the application

```bash
set +e
(
  set -euo pipefail
  reason='private start failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  source "$HOME/prl-demo/demo-shell.sh"
  prl_demo_compose up -d --wait api web proxy
  prl_demo_compose ps
  prl_demo_compose exec -T proxy nginx -t </dev/null
  prl_demo_compose exec -T proxy curl -fsS -w '\n' http://127.0.0.1:8080/api/v1/ready </dev/null
  prl_demo_compose exec -T proxy curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/ </dev/null
  for service in api web; do
    docker inspect --format '{{.Config.Image}} {{.Image}}' "$(prl_demo_compose ps -q "$service")"
  done
)
```

Check that all four services are healthy, readiness reports `status=ready` with database and
workers OK, the homepage returns 200, and `ps` shows no host port mappings. Compare the app
image references to `images.env`.
If startup fails, inspect `prl_demo_compose logs --tail 50 api web proxy` locally.
A stale schema needs the matching migration job. A port conflict means the overlay was
not applied. Keep exactly one API replica. Restarting it interrupts hands in progress.

## 7. Prepare recovery and monitoring

- Keep a protected copy of the environment settings and the release record in a password manager.
  Keep the signing private key on the build machine. Store backup recovery material separately.
- Arrange encrypted off-host PostgreSQL backups with a retention period that matches the
  privacy notice. The [backup design](backup-restore.md) and [timer examples](../../deploy/backup/README.md)
  need a backup identity and a scheduler. They are **not installed** by this guide. Keep the
  database private. Use a job on the Compose network or an existing trusted backup service.
  Validate a restore on an isolated host before relying on it. Check disk and backup age.
- Prepare an external check for the public homepage and `/api/v1/ready`, including a real
  notification destination. Local containers cannot report an Oracle outage once the host is down.
- Test the first-visit path to Learn, Lab and Record from two different networks before sharing the link.
- Decide what guest history visitors should expect. The [retention sweep][retention-sweep]
  runs periodically and uses 60 days of inactivity for abandoned guests in this release.
  A nightly demo reset is not configured. Avoid promising visitors one.
- Leave one recovery path independent of the VPS, such as the existing local staging environment.
  Staging requires an enrolled user for table play. Rehearse that fallback before an interview.

[retention-sweep]: ../../apps/api/src/maintenance/retention-sweep.ts

## 8. Publish and test the actual URL

This is the public step. Anyone with the URL will be able to create a guest session and play.
If operator or privacy decisions are pending, keep the route unpublished while reviewing them.

1. Run `prl_demo_compose up -d connector`. Check that the tunnel is **Healthy** in Cloudflare.
   For a connection failure, check outbound DNS and TCP/UDP 7844 and the token.
2. Scope the HTTP-to-HTTPS redirect and edge rules to the demo hostname. Check that the edge
   certificate is active and keep [WebSockets][cf-websockets] enabled. To preserve the site's
   Content Security Policy and no-analytics behavior, check these settings before publishing.

   - Use a hostname [Configuration Rule][cf-config] to turn off **Rocket Loader**,
     **Email Obfuscation** and **Automatic HTTPS Rewrites**. The redirect handles HTTP and
     the app already serves HTTPS URLs.
   - Set **Disable Real User Monitoring (RUM)** in the same rule. Cloudflare calls this
     **Web Analytics** and documents **Browser Insights** as the earlier name.
     Check that no analytics snippet is installed for the hostname. [Web Analytics setup][cf-rum]
   - Keep **Bot Fight Mode** off. It runs JavaScript detections and can challenge API clients.
     Free-plan Bot Fight Mode applies to the zone and cannot be skipped by a hostname rule.
     If another site in the zone needs it, use a separate zone for the demo. [Bot Fight Mode][cf-bot]
   - Use **Bypass cache** for the demo hostname except immutable assets under `/_next/static/`.
     HTML, API responses and WebSocket requests should reach the origin. Place the bypass
     after any conflicting broader rule. [Cache settings][cf-cache], [Rule order][cf-cache-order]

   These names and scopes are verified against the linked docs. The live dashboard and edge
   behavior still need checking on your zone.
3. In **Networking → Tunnels → prl-demo → Routes → Add route → Published application**,
   enter the subdomain and choose the domain so the hostname matches `demo.env` exactly, and
   leave the path blank. The form has one **Service URL** field: enter `http://proxy:8080`
   literally. Leave the additional application settings at their defaults. Cloudflare's
   examples use `localhost` or an IP address. Here the connector runs on the `edge` bridge and
   resolves `proxy` through Docker DNS. Select **Add route**. This is the point at which traffic
   can arrive. [Tunnel setup][cf-route]
4. From the **Mac**, replace the example with the real origin. Check HTTPS without bypassing
   certificate verification and verify that plain HTTP redirects to the same hostname.

```bash
ORIGIN=https://poker-risk-lab.example.com
curl -fsS "$ORIGIN/api/v1/ready"
curl -fsS -o /dev/null -w '%{http_code}\n' "$ORIGIN/"
curl -sSI "http://${ORIGIN#https://}/"
```

5. In a fresh private window, open a lesson, submit a Scenario Lab answer, then start a bot
   table as a guest. Verify `/api/v1/ws` upgrades with HTTP 101, complete a hand, open
   Coach and replay the hand. Reload the record. Repeat on mobile data with a different
   browser and confirm records stay separate. Check the HTTPS-only session cookie,
   browser console, operator information and privacy notice. Check that the browser loads
   no injected scripts or analytics beacon, and that HTML and API responses are uncached. A socket close
   `4406` usually means the origin differs. An enrolment error means the overlay is missing.
6. Enable and test the external uptime alert. Share the link only after these checks.
   The local staging smoke result covers a different ingress and enrolment policy.

[cf-route]: https://developers.cloudflare.com/tunnel/get-started/
[cf-websockets]: https://developers.cloudflare.com/network/websockets/
[cf-config]: https://developers.cloudflare.com/rules/configuration-rules/settings/
[cf-rum]: https://developers.cloudflare.com/web-analytics/get-started/
[cf-bot]: https://developers.cloudflare.com/bots/get-started/bot-fight-mode/
[cf-cache]: https://developers.cloudflare.com/cache/how-to/cache-rules/settings/
[cf-cache-order]: https://developers.cloudflare.com/cache/how-to/cache-rules/order/

## 9. Pause, update or roll back

To stop public access without disturbing the database or other projects, run
`prl_demo_compose stop connector`. This disconnects users. To resume, run
`prl_demo_compose up -d connector`. For a longer pause also disable the route in Cloudflare.

### Update to a later signed release

Schedule downtime outside interviews. Each release keeps its own directory, so the previous
one stays intact for a rollback. `demo.env` and `tunnel.env` are not regenerated.

1. On the VPS, print the running release id. This does not write `previous-release`. That file
   is written only when step 6 switches `current`, so an update that stops before the switch
   leaves the previous successful release recorded.

   ```bash
   set +e
   (
     set -euo pipefail
     reason='could not read the running release'
     die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
     trap die ERR
     source "$HOME/prl-demo/demo-shell.sh"
     basename "$(cd -P "$HOME/prl-demo/current" && pwd)"
   )
   ```

2. Repeat step 2 with the new signed record: the Mac checks, transfer, forward and pull. It
   prints a new id only when every check passed, and creates a new release directory with its
   own `images.env`. A `stop:` line means do not transfer.
3. Repeat step 4's first block in the new directory. It generates `demo-nginx.conf` from the
   **new** `nginx.conf` and copies the new `demo.yaml`. Review what changed against the
   running release before going further. Then check the new configuration without switching.

   ```bash
   set +e
   unset PRL_DEMO_RELEASE
   rm -f "$HOME/prl-demo/next-release"
   (
     set -euo pipefail
     reason='update check failed'
     die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
     trap die ERR
     [ -n "${ID:-}" ] || { reason='ID is unset'; die; }
     source "$HOME/prl-demo/demo-shell.sh"
     reason='OLD is unset'
     OLD=$(basename "$(cd -P "$HOME/prl-demo/current" && pwd)")
     [ -n "$OLD" ] || die
     reason='update check failed'
     cd "$HOME/prl-demo/releases/$ID"
     diff -u "../$OLD/docker-compose.staging.yml" docker-compose.staging.yml || test $? -eq 1
     diff -u "../$OLD/demo.yaml" demo.yaml || test $? -eq 1
     diff -u "../$OLD/demo-nginx.conf" demo-nginx.conf || test $? -eq 1
     export PRL_DEMO_RELEASE="$HOME/prl-demo/releases/$ID"
     prl_demo_compose --profile '*' config --quiet
     prl_demo_compose --profile '*' config --images
     printf '%s\n' "$PRL_DEMO_RELEASE" > "$HOME/prl-demo/next-release"
   )
   block_status=$?
   if [ "$block_status" -eq 0 ] && [ -f "$HOME/prl-demo/next-release" ]; then
     PRL_DEMO_RELEASE=$(< "$HOME/prl-demo/next-release")
     export PRL_DEMO_RELEASE
   fi
   test "$block_status" -eq 0
   ```

   A new service, volume or environment variable in the base file may need a matching overlay
   change. Edit this release's `demo.yaml` only, and stop if the change is not understood.
4. Take a backup and check that it can be read. It holds every guest record, so keep it
   private and delete it once the update is confirmed and the off-host backup has run.

   ```bash
   set +e
   (
     set -euo pipefail
     reason='backup failed'
     die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
     trap die ERR
     source "$HOME/prl-demo/demo-shell.sh"
     backup="$HOME/prl-demo/backups/prl-$(date -u +%Y%m%dT%H%M%SZ).dump"
     (set -C; prl_demo_compose exec -T postgres sh -ec '
       export PGPASSWORD="$POSTGRES_PASSWORD"
       exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"
     ' </dev/null > "$backup")
     test -s "$backup"
     prl_demo_compose exec -T postgres pg_restore -l < "$backup" | grep -c 'TABLE DATA'
   )
   ```

5. With `PRL_DEMO_RELEASE` still exported in this shell, run the new release's migration job
   with the new API image, then the ledger comparison from the new directory. The block refuses
   when `PRL_DEMO_RELEASE` is unset, so a new shell cannot migrate whichever release `current`
   still points at. Run step 3 again to export it. The schema already exists, so the bootstrap
   privilege is not granted again.

   ```bash
   set +e
   (
     set -euo pipefail
     reason='update migration failed'
     die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
     trap die ERR
     [ -n "${PRL_DEMO_RELEASE:-}" ] || { reason='PRL_DEMO_RELEASE is unset'; die; }
     source "$HOME/prl-demo/demo-shell.sh"
     prl_demo_compose run --rm -T --no-deps migrate </dev/null
   )
   ```

6. Switch `current` to the new release and start the new pair. Restarting the API interrupts
   hands in progress. If the demo is public, then run `prl_demo_compose up -d connector` so the
   connector takes this release's settings. Leave it stopped if the demo is paused.

   ```bash
   set +e
   (
     set -euo pipefail
     reason='switch failed'
     die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
     trap die ERR
     [ -n "${ID:-}" ] || { reason='ID is unset'; die; }
     source "$HOME/prl-demo/demo-shell.sh"
     reason='OLD is unset'
     old=$(basename "$(cd -P "$HOME/prl-demo/current" && pwd)")
     [ -n "$old" ] || die
     # previous-release changes only with current, so an abandoned update cannot overwrite it.
     printf '%s\n' "$old" > "$HOME/prl-demo/previous-release"
     ln -sfn "$HOME/prl-demo/releases/$ID" "$HOME/prl-demo/current"
     unset PRL_DEMO_RELEASE
     prl_demo_compose up -d --wait api web proxy
   )
   block_status=$?
   unset PRL_DEMO_RELEASE
   test "$block_status" -eq 0
   ```

7. Repeat the checks in step 6 and step 8.4.

### Roll back

Return to the previous release only if its pair supports the schema now in the database. Run
step 5's ledger comparison from `releases/$OLD`. If it matches, no migration was added and the
rollback is safe by construction. If it does not, the previous pair must be shown to run
against the newer schema ([rollback verification](rollback-verification.md)). Never run the
previous release's migration job against a newer ledger. Keep the database volume and schema
intact. Otherwise keep the new release and fix forward, or plan a restore of the step 4 backup
with the [backup design](backup-restore.md). A new session reads the id from `previous-release`.
It refuses when that file is missing, when the release has no `images.env`, or when the id is
the release `current` already points at. The link target is absolute, so that session can be
standing in the home directory.

```bash
set +e
(
  set -euo pipefail
  reason='rollback failed'
  die() { printf 'stop: %s\n' "$reason" >&2; exit 1; }
  trap die ERR
  source "$HOME/prl-demo/demo-shell.sh"
  if [ ! -f "$HOME/prl-demo/previous-release" ]; then
    reason='refusing rollback: OLD is unset'
    die
  fi
  OLD=$(< "$HOME/prl-demo/previous-release")
  if [ -z "$OLD" ] || [ ! -f "$HOME/prl-demo/releases/$OLD/images.env" ]; then
    reason="refusing rollback: no images.env for release ${OLD:-<empty>}"
    die
  fi
  running=$(basename "$(cd -P "$HOME/prl-demo/current" && pwd)")
  if [ "$OLD" = "$running" ]; then
    reason="refusing rollback: ${OLD} is the release already running"
    die
  fi
  ln -sfn "$HOME/prl-demo/releases/$OLD" "$HOME/prl-demo/current"
  unset PRL_DEMO_RELEASE
  prl_demo_compose up -d --wait api web proxy
)
block_status=$?
unset PRL_DEMO_RELEASE
test "$block_status" -eq 0
```

If the demo is public, run `prl_demo_compose up -d connector` as in the update. Then repeat the
checks in step 6 and step 8.4.
