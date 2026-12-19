# Poker Risk Lab on an existing Oracle ARM server

This is a first-install guide for the public, play-money interview demo. You need an existing
single-operator Oracle Ampere A1 VPS, Bash, a Mac with a signed release and its local registry,
and a domain you control. Stop at the first failed check.
The commands below run on the **VPS** unless marked **Mac**. Use separate terminals for each.

The browser sees one HTTPS hostname. A named Cloudflare Tunnel reaches nginx over a dedicated
Docker bridge on the same host. nginx sends `/api/`, including `/api/v1/ws`, to one API process
and other requests to Next.js. PostgreSQL uses a separate project volume. No service publishes
a host port. The tunnel connector needs outbound access to Cloudflare on port 7844.
There is no Workers build, public image registry or second public hostname.

The repository's [legal review register](legal-review-requirements.md) remains open. The pages
carry draft language and guest activity is stored. The app says it is written for adults, names
no age and has no age check. Decide what to publish before step 8. The separate
[go-live checklist](go-live.md) applies before charging learners.

The database bootstrap and credential generation are for first install only. Step 3 can affect
every service on the domain. The app starts privately in step 6 and goes public in step 8.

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
free subnet and update the subnet and all connector address spellings in §4, including the regex.

## 2. Verify and transfer the release

In a second **Mac** terminal, from the repository root, set the same SSH alias.
Verify the signatures and scan the images using the matching build manifest. Transfer the
deployment files from the commit named in the verified signature record.

```bash
VPS=your-oracle-ssh-alias
RECORD=deploy/staging/release-signatures.json
pnpm run security:image-provenance
pnpm run security:containers
curl -fsS http://127.0.0.1:5001/v2/
RELEASE=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["commit"]["sha"])' "$RECORD")
git cat-file -e "$RELEASE^{commit}"
```

Create a **new**, private directory. A pre-existing directory means stop and inspect the
existing installation. The SQL migrations in the archive give you the expected filenames.
The migration job runs the SQL already bundled in the signed API image.

```bash
set -o pipefail
ssh "$VPS" 'umask 077 && mkdir "$HOME/prl-demo"' &&
git archive "$RELEASE" docker-compose.staging.yml deploy/staging/nginx.conf \
  apps/api/scripts/migrate.mjs apps/api/src/migration-files.ts db/roles db/migrations |
  ssh "$VPS" 'cd "$HOME/prl-demo" && tar -xf -' &&
scp "$RECORD" "$VPS:prl-demo/"
```

Open a temporary reverse SSH forward from the **Mac**. This gives processes on the VPS
loopback access to the Mac's local registry while this command is running. Use only on a
trusted host with SSH GatewayPorts disabled. Do not open a public registry port.

```bash
ssh -o ExitOnForwardFailure=yes -N -R 127.0.0.1:15001:127.0.0.1:5001 "$VPS"
```

Back on the VPS, check that the listener is **only** on 127.0.0.1. If it is on all interfaces,
end the forward immediately. Pull by the signed digests. Docker verifies the content on pull.

```bash
cd "$HOME/prl-demo"
umask 077
set -o pipefail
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
   Enter the token at the hidden prompt. Keep `demo.env` and `tunnel.env` private. If you keep
   local copies in a checkout, use the ignored paths `deploy/demo/demo.env` and
   `deploy/demo/tunnel.env`. Docker administrators can read container environment variables.

[cloudflared-release]: https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2

```bash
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
''')
PY
```

Edit `demo.env` privately. Set the actual public HTTPS origin with no trailing slash,
operator, contact and hosting region. Quote values containing spaces with single quotes.
The `PRL_STAGING_` names and two port values satisfy interpolation of the base file.
Both host port mappings are removed below. Never copy the development or staging secrets.

## 4. Configure the private proxy and demo services

Use the same VPS shell in `~/prl-demo`. Generate an nginx config that retains the release's
WebSocket handling, privacy logging and HSTS. Cloudflare terminates HTTPS and the connector
reaches nginx over a dedicated Docker bridge. Never publish nginx's HTTP port on the host.

```bash
python3 - <<'PY'
from pathlib import Path
s = Path('deploy/staging/nginx.conf').read_text()
start = s.index('    # 8443, not 443:')
end = s.index('    # Drop the upstream', start)
s = s[s.index('pid /tmp/nginx.pid;'):start] + '''    listen 8080;
    server_name _;
    set_real_ip_from 172.30.245.2;
    real_ip_header CF-Connecting-IP;
    if ($realip_remote_addr !~ "^(172[.]30[.]245[.]2|127[.]0[.]0[.]1)$") { return 403; }

''' + s[end:]
assert s.count('X-Forwarded-Proto $scheme;') == 1
s = s.replace('X-Forwarded-Proto $scheme;', 'X-Forwarded-Proto https;')
with open('demo-nginx.conf', 'x') as f:
    f.write(s)
PY
chmod 644 demo-nginx.conf
```

The overlay clears the host port mappings, opens guest seating and gives the deployer login
to a one-shot job. The serving image omits the migration runner and its TypeScript helper,
so the job mounts both read-only from the release archive.

```bash
(set -C
cat > demo.yaml <<'YAML'
services:
  postgres:
    ports: !reset []
  api:
    pull_policy: never
    environment:
      PRL_ENROLMENT_REQUIRED: "off"
  web:
    pull_policy: never
    environment:
      PUBLIC_WEB_ORIGIN: ${PRL_STAGING_PUBLIC_ORIGIN:?}
      PRL_LEGAL_OPERATOR: ${PRL_LEGAL_OPERATOR:?}
      PRL_LEGAL_CONTACT: ${PRL_LEGAL_CONTACT:?}
      PRL_LEGAL_HOSTING_REGION: ${PRL_LEGAL_HOSTING_REGION:?}
  proxy:
    ports: !reset []
    networks: [default, edge]
    volumes: !override
      - ./demo-nginx.conf:/etc/nginx/nginx.conf:ro
    healthcheck:
      test: ["CMD", "wget", "-q", "-T", "4", "-O", "/dev/null", "http://127.0.0.1:8080/api/v1/ready"]
  connector:
    profiles: [tunnel]
    image: ${CLOUDFLARED_IMAGE:?}
    pull_policy: never
    restart: unless-stopped
    command: ["tunnel", "--no-autoupdate", "run"]
    env_file: ./tunnel.env
    depends_on:
      proxy:
        condition: service_healthy
    networks:
      edge:
        ipv4_address: 172.30.245.2
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    logging:
      driver: json-file
      options: {max-size: "10m", max-file: "3"}
  migrate:
    profiles: [tools]
    image: ${PRL_API_IMAGE:?}
    pull_policy: never
    environment:
      NODE_ENV: production
      DATABASE_MIGRATION_URL: postgres://prl_deployer:${DEPLOYER_PASSWORD:?}@postgres:5432/prl
    command: ["node", "apps/api/scripts/migrate.mjs", "up"]
    volumes:
      - ./apps/api/scripts/migrate.mjs:/app/apps/api/scripts/migrate.mjs:ro
      - ./apps/api/src/migration-files.ts:/app/apps/api/src/migration-files.ts:ro
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
networks:
  edge:
    ipam:
      config:
        - subnet: 172.30.245.0/29
YAML
)
```

Define this Bash function again after reconnecting. Always use the same project name.
The quiet check validates the configuration without printing credentials. On an SELinux-enforcing
host, if a bind mount gets a permission denial, assign an appropriate container file label to
these specific new files. Keep SELinux enabled.

```bash
cd "$HOME/prl-demo"
prl_demo_compose() {
  docker compose -p prl-demo --env-file images.env --env-file demo.env \
    -f docker-compose.staging.yml -f demo.yaml "$@"
}
prl_demo_compose --profile '*' config --quiet
prl_demo_compose --profile '*' config --services
prl_demo_compose --profile '*' config --images
```

Confirm there are six services including the one-time job, and the two application image
digests match the Mac's verified record. Keep the full resolved Compose configuration private.

## 5. Initialise an empty demo database once

Start only this project's PostgreSQL instance. The base volume name contains the word
`staging`, but Compose prefixes it with the isolated project name `prl-demo`.
Check that the volume is new and the database has no existing application schema or logins.

```bash
prl_demo_compose up -d --wait postgres
prl_demo_compose ps
prl_demo_admin() {
  prl_demo_compose exec -T postgres sh -ec '
    export PGPASSWORD="$POSTGRES_PASSWORD"
    exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
  ' sh "$@"
}
prl_demo_admin <<'SQL'
SELECT current_database(), current_user, to_regnamespace('prl');
SELECT rolname FROM pg_roles WHERE rolname IN ('prl_api','prl_deployer','prl_app','prl_migrator');
SQL
```

Expect database `prl`, user `prl_admin`, an empty schema result and zero role rows.
If any differ, stop. For a fresh instance create the two privilege roles, then the two
login roles. This reads only generated hexadecimal passwords from the private file. It does
not put passwords in command history. Keep tracing off.

```bash
prl_demo_admin < db/roles/0001_privilege_roles.sql
python3 - <<'PY' | prl_demo_admin
import re
from pathlib import Path
values = dict(line.split('=', 1) for line in Path('demo.env').read_text().splitlines() if '=' in line)
api = values['PRL_STAGING_API_DB_PASSWORD']
deployer = values['DEPLOYER_PASSWORD']
assert all(re.fullmatch('[0-9a-f]{64}', s) for s in (api, deployer))
print(f"""BEGIN;
CREATE ROLE prl_api LOGIN PASSWORD '{api}';
CREATE ROLE prl_deployer LOGIN PASSWORD '{deployer}';
GRANT prl_app TO prl_api;
GRANT prl_migrator TO prl_deployer;
GRANT CREATE ON DATABASE prl TO prl_migrator;
COMMIT;""")
PY
prl_demo_compose run --rm -T --no-deps migrate
```

After a successful migration, withdraw the bootstrap privilege. The API login must have
schema usage and no schema creation permission. Do not load development seeds.

```bash
prl_demo_admin <<'SQL'
REVOKE CREATE ON DATABASE prl FROM prl_migrator;
SELECT has_schema_privilege('prl_api','prl','USAGE') AS can_use,
       has_schema_privilege('prl_api','prl','CREATE') AS can_create;
SQL
```

Compare the ledger's count and last filename with the release's migration files.

```bash
expected=$(python3 - <<'PY'
import re
from pathlib import Path
files = sorted(p.name for p in Path('db/migrations').iterdir()
               if p.is_file() and re.fullmatch(r'[0-9]{4}_[a-z0-9]+(?:_[a-z0-9]+)*\.sql', p.name))
print(f'{len(files)}|{files[-1]}')
PY
)
actual=$(prl_demo_admin -Atc 'SELECT count(*), max(version COLLATE "C") FROM prl.schema_migrations;')
printf 'Expected %s\nApplied  %s\n' "$expected" "$actual"
test "$actual" = "$expected"
```

## 6. Start privately and verify the application

```bash
prl_demo_compose up -d --wait api web proxy
prl_demo_compose ps
prl_demo_compose exec -T proxy nginx -t
prl_demo_compose exec -T proxy curl -fsS -w '\n' http://127.0.0.1:8080/api/v1/ready
prl_demo_compose exec -T proxy curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/
for service in api web; do
  docker inspect --format '{{.Config.Image}} {{.Image}}' "$(prl_demo_compose ps -q "$service")"
done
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
   enter the exact hostname from `demo.env`, leave the path blank and set the service to
   **HTTP** at **`proxy:8080`**. Preserve the original Host header. The connector resolves
   `proxy` via Docker DNS. Save the route. This is the point at which traffic can arrive.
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

For later releases, schedule downtime outside interviews, verify a fresh backup and save
the current digest pair. Transfer the next signed images and matching migration inputs.
Review the overlay against the new base. Apply forward migrations as the deployer and
start the new app pair. Repeat the private and public checks. If an update fails,
return to the previous signed pair only if it supports the migrated schema. Keep the
database volume and schema intact. See [rollback verification](rollback-verification.md).
