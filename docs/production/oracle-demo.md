# Poker Risk Lab on an existing Oracle ARM server

This guide installs, updates and rolls back the public, play-money interview demo. You need an
existing single-operator Oracle Ampere A1 VPS, a Mac with a signed release and its local
registry, and a domain you control. Stop at the first `stop:` line. The last line of a command
that worked is `done:`.

The Mac side comes from the repository's own release steps. Install the scanner and the signing
tool with `brew install trivy` and `brew install cosign`. Start the
[local registry](../../deploy/registry/README.md) on `127.0.0.1:5001`. Then build, push, scan
and sign the release with steps 2.1 to 2.4 of the [go-live checklist](go-live.md); the registry
page shows the `--push` form of 2.1.

The commands below run on the **VPS** unless marked **Mac**. Each one is a single line. The
release id and the SSH alias are arguments, so running a line again does not overwrite a value
you already entered. Nothing you need later is kept in the shell. After you reconnect, ask the
script what is running:

```bash
bash ~/prl-demo/prl-demo.sh status
```

The VPS script needs bash 4.4 or newer and says so, naming the bash it found, if yours is older.
The Mac script is `bash scripts/demo/demo-release.sh` and works with the bash that ships on macOS.

The browser sees one HTTPS hostname. A named Cloudflare Tunnel reaches nginx over a dedicated
Docker bridge on the same host. nginx sends `/api/`, including `/api/v1/ws`, to one API process
and other requests to Next.js. PostgreSQL uses a separate project volume. No service publishes
a host port. The tunnel connector needs outbound access to Cloudflare on port 7844.
There is no Workers build, public image registry or second public hostname.

A release shows a short **Read this first** notice on each new browser tab, and says it is
written for adults, only when that release's own source contains those sentences. The notice
asks the visitor for nothing. The Mac command prints one line for each. Decide what to publish
from those two lines before you publish the hostname.

The repository's [legal review register](legal-review-requirements.md) remains open. The pages
carry draft language and guest activity is stored. The app names no age and has no age check.
The separate [go-live checklist](go-live.md) applies before charging learners.

Everything lives in `~/prl-demo` on the VPS. Do not set `PRL_DEMO_HOME` on either machine: an
`ssh` command does not read the startup files a login reads, so the two would name different
directories. The Mac script refuses it, and so does the VPS script when it points anywhere but
the directory the script is in. `demo.env` and `tunnel.env` there are shared by every release.
Each release gets its own `releases/<id>` directory. `current` points at the one that runs,
and it exists only once an install has finished. `previous-release` names the one a rollback
returns to. An update in progress is a file, so closing the terminal does not drop it. The
compose project name is `prl-demo`.

The VPS script runs as your own user, never under `sudo` or in a `sudo -i` root shell, which
would change `HOME` and miss `~/prl-demo`. In a root shell, run `exit` first. If Docker
answers `permission denied`, the script prints the one command that adds you to the `docker`
group; log out and back in after it.

## 1. Check the existing machine

In OCI, open **Compute → Instances → your instance**. Confirm the shape, running status,
region, boot volume and public SSH address. Check the tenancy's cost analysis and current
[Always Free allowance][oci-free].
The published A1 allowance is now 2 OCPUs and 12 GB across the tenancy. Check actual charges
for an older 24 GB instance. Leave its shape and other services alone.

[oci-free]: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

On the **Mac**, check the host key against your records, then connect with your SSH alias.
Replace `your-oracle-ssh-alias` in the command with that alias. Keep this terminal for the
checks, then leave it.

```bash
ssh your-oracle-ssh-alias
```

On the VPS, run one line at a time. None of these lines sets a variable.

```bash
uname -m
```

```bash
cat /etc/os-release
```

```bash
free -h
```

```bash
df -h "$HOME"
```

```bash
docker info --format '{{.Architecture}} {{.DockerRootDir}}'
```

```bash
docker compose version
```

```bash
systemctl is-enabled docker
```

```bash
docker compose ls -a
```

```bash
docker ps --format '{{.Names}} {{.Status}} {{.Ports}}'
```

```bash
docker network inspect $(docker network ls -q) --format '{{.Name}} {{json .IPAM.Config}}'
```

```bash
docker stats --no-stream
```

```bash
ip route
```

```bash
ss -lnt
```

Expect `aarch64`, `enabled`, a working Docker Engine and Compose **2.24.4+**
([override syntax](https://docs.docker.com/reference/compose-file/merge/)). If missing, use
the [installation guide for the detected Linux distribution](https://docs.docker.com/engine/install/)
and [Compose plugin instructions](https://docs.docker.com/compose/install/linux/). Avoid replacing
an existing engine on a shared machine. If Docker is not `enabled`, the demo stays down after a
reboot: run `sudo systemctl enable docker`. If it says `masked`, run `sudo systemctl unmask docker`
first, because a masked service cannot be enabled. Confirm space on the Docker data filesystem too.
Leave a few GB of RAM and disk headroom for the demo, database growth and image updates.
The demo uses project name `prl-demo`, TCP port 15001 on loopback and subnet
`172.30.245.0/29`. If that subnet overlaps a Docker network or a host route, edit the three
`PRL_DEMO_` lines in `demo.env` after step 4 and before step 5. Both addresses are fixed hosts
in that subnet, and they must be different. The proxy config refuses the gateway, the network
address, the broadcast address, and a proxy address equal to the connector's.

## 2. Prepare Cloudflare without publishing the URL

- Choose a first-level hostname such as `poker-risk-lab.example.com`. If the domain already
  uses Cloudflare DNS, skip the nameserver change. Otherwise, export the current DNS records,
  add the domain on the Free plan, and compare every record, including mail, DKIM, SPF, DMARC,
  verification records and unrelated subdomains. Keep unrelated services' proxy settings intact.
  Follow [Cloudflare's DNSSEC transition](https://developers.cloudflare.com/dns/dnssec/) before
  [changing nameservers](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/).
  Check existing websites and mail after activation and restore DNSSEC with the new DS record.
- In [Networking → Tunnels](https://developers.cloudflare.com/tunnel/get-started/), create
  `prl-demo` and select Docker. Copy just the token from the connector command into your
  password manager. Leave the route unpublished. Step 4 stores the token.
- Do not publish the hostname until step 8. The service URL, when you do publish, is
  `http://proxy:8080` with the path left blank.

## 3. Open the registry forward and transfer the release

On the **Mac**, from the repository root, open a second terminal and leave this forward
running. It gives the VPS loopback access to the Mac's local registry. Use it only on a
trusted host. The forward listens on `127.0.0.1` only. Do not open a public registry port.
Replace the alias with yours.

```bash
ssh -o ExitOnForwardFailure=yes -N -R 127.0.0.1:15001:127.0.0.1:5001 your-oracle-ssh-alias
```

In the repository root, with the forward still running:

```bash
bash scripts/demo/demo-release.sh your-oracle-ssh-alias
```

That command reads the signature record, runs `pnpm run security:image-provenance` and `pnpm run
security:containers`, and checks the local registry. It prints one line for the entry notice and
one line for the adult sentence, from the release commit those images were built from. If either
scan fails, or the tooling in this checkout is edited, it prints `stop:` and transfers nothing.
It also stops if the signed release was built from an older commit than this checkout, and names
both. Build and sign from this checkout, as above, then run it again. To ship that older release
on purpose, put `--older-release` before the alias. A passing run copies the release archive,
the demo tooling and the images to the VPS through the forward, then prints the release id and
`next: on the VPS, run the line below`. The line under it is the install or update command. Copy
that line, not the `next:` line. It says `install` until an install has finished on the VPS, and
`update` after that. End the forward with **Ctrl-C** after `done:`. Ctrl-C during the transfer
tries to remove the half-copied release from the VPS. It prints the `ssh … rm -rf` line that
removes it by hand, and says `could not remove` if the attempt failed; then run that line. The
VPS then uses the local images with pull policy `never`. Keep the Mac's registry and signing key
private.

The container scan has to pass. There is no switch that skips it.

## 4. Write the private settings

Connect to the VPS with the `ssh` line from step 1. On the VPS, the script pulls the
[pinned cloudflared release][cloudflared-release] before it asks for anything, then prompts.
The token is not echoed. The origin is `https://host` with no path and no trailing slash.
Operator, contact and hosting region are one line each. The operator and contact are
published on `/terms` and `/privacy`, so use a name and a project email address you are happy
to show, not a home address or personal phone.

```bash
bash ~/prl-demo/prl-demo.sh setup
```

[cloudflared-release]: https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2

This writes `demo.env` and `tunnel.env` once, mode `0600`, for every release to share.
Running it again changes nothing if those files exist. If both are fine, it says setup has
nothing to do and prints the next line to run. If one is wrong, it names that file and prints
the line that fixes it. `setup --replace` writes new database passwords,
so it refuses once the demo's database volume exists: that database only opens with the
passwords it was created with. Changing the database passwords of an installed demo is not
something these scripts do. To change the tunnel token later, edit the `TUNNEL_TOKEN` line in
`tunnel.env` and leave `demo.env` alone.

If the first install stopped and `demo.env` was then lost, there is no saved copy yet, because
step 7 comes after the install. `setup --replace` then refuses and prints this line. It lists
each container of the demo with its state, then removes that unfinished database, its
containers and its networks once you type the volume name it shows. It prints a line for each
thing it removed. It refuses once any install has finished, and also when a connector container
exists, because only a finished install makes one. Then run `setup --replace` again.

```bash
bash ~/prl-demo/prl-demo.sh discard-database
```

Every command checks `demo.env` and `tunnel.env` before it uses them: present, mode `0600`, a
value for every name the demo needs, each name once, and every quote closed on its own line. A
file that fails stops the command with `stop:` naming the file, and `next:` says how to fix it:
a `chmod` or `chown` line, an edit for a name set twice, or otherwise the `restore-env` line
from step 7 (`setup --replace` before any install has finished). Pause is the one exception: it
stops the connector anyway and prints the fix as a `note:`. If a command stops because the
database refused the password, the `demo.env` on the VPS is not the one the database was
installed with: put back the copy you saved at step 7.

If stdin is not a terminal, `setup` does not prompt. It reads five lines in this order:
the tunnel token, the public origin, the operator, the contact, and the hosting region.

If step 1 found `172.30.245.0/29` already in use, edit these three lines in `demo.env`
before install, as a private edit rather than a pasted block. Keep the two addresses as
different hosts inside the subnet you choose:

- `PRL_DEMO_EDGE_SUBNET`
- `PRL_DEMO_PROXY_IP`
- `PRL_DEMO_CONNECTOR_IP`

Edit each line in place. If a name ends up on two lines, every command that reads the file,
except pause, stops and names both lines. Delete the one you do not want and run the command again.

The other names satisfy interpolation of the base compose file. Both host port mappings are
removed by the demo overlay. Never copy the development or staging secrets. If you keep a
local copy in a checkout, use the ignored paths `deploy/demo/demo.env` and
`deploy/demo/tunnel.env`. Docker administrators can read container environment variables.

## 5. Install the release

On the VPS, run the line the Mac printed under `next:`. It already contains the release id. Do
not retype the id. If you lost it, `status` names each transferred release and prints the
install line for the newest. The command installs that release only when
`releases/<id>/images.env` is present, generates the proxy config, starts the database, grants
the migration role only for the duration of the job, revokes it again, and starts the API, web
and proxy. It links `current` only after all of that has passed its checks. It does not start
the tunnel. A second install of the same id is safe. An install will not move `current` off a
different release; it prints the update line instead.

If the first install stops, nothing is current yet. Run the same line again after the fix, or
transfer a newer release from the Mac and run the `install` line that prints.

On an SELinux-enforcing host the script stops before the first bind mount and prints the
`chcon` command to run. Run that command, then run the same install line again.

## 6. See what is running

```bash
bash ~/prl-demo/prl-demo.sh status
```

The first lines are the running release and the previous one (`none` until an update has
moved `current`). Then container status, and whether the connector is running (`public`) or
paused. It checks every container of the project, stopped ones too, for a published host port;
one is a `stop:`. Otherwise it says `no host port is published` and how many containers it
inspected. A value such as `3000/tcp` is a port inside a container. If the database, API, web
or proxy is not running, it stops with `the demo is DOWN` and prints the line that starts them
again. This is also the command that recovers the release id after you reconnect.

## 7. Prepare recovery

- Keep a protected copy of `demo.env`, `tunnel.env` and the release record in a password
  manager. The database only opens with the passwords in this `demo.env`, so this copy is the
  only way back if the file is lost. Keep the signing private key on the build machine. Store
  backup recovery material separately.
- To copy `demo.env` without writing it to a file on the Mac, first turn off Handoff in
  **System Settings → General → AirDrop & Handoff**, or the clipboard is copied to your other
  Apple devices. Then run this on the **Mac**, paste the clipboard into a new secure note, and
  copy something else to clear the clipboard. If a clipboard history tool is running, delete the
  entry there too. Do the same for `tunnel.env`, then turn Handoff back on.

```bash
ssh your-oracle-ssh-alias 'cat ~/prl-demo/demo.env' | pbcopy
```

- To put a saved copy back, copy the note to the clipboard and run this on the **Mac**. It
  replaces `demo.env` on the VPS, mode `0600`, only if what arrives is a whole file. Every name
  the demo needs must have a value, each name must appear once, and every quote must close on
  its own line. Once an install has finished, Compose must read it too. Otherwise it prints
  `refused:` with the line number or the demo name, never a value, and the old `demo.env` stays
  as it was. It also refuses if Compose is missing or does not answer within 60 seconds, and
  says which. When it does replace the file, it keeps the old one as `demo.env.before-restore`,
  mode `0600`, and prints that name. For `tunnel.env`, run the second line.

```bash
pbpaste | ssh your-oracle-ssh-alias 'bash ~/prl-demo/prl-demo.sh restore-env'
```

```bash
pbpaste | ssh your-oracle-ssh-alias 'bash ~/prl-demo/prl-demo.sh restore-env tunnel.env'
```

- Take one backup now. The file is mode `0600` because it holds guest rows.

```bash
bash ~/prl-demo/prl-demo.sh backup
```

- Arrange encrypted off-host PostgreSQL backups with a retention period that matches the
  privacy notice. The [backup design](backup-restore.md) and
  [timer examples](../../deploy/backup/README.md) need a backup identity and a scheduler.
  They are **not installed** by this guide. Keep the database private. Validate a restore on
  an isolated host before relying on it.
- Test the first-visit path to Learn, Lab and Record from two different networks before sharing
  the link.
- Decide what guest history visitors should expect. The [retention sweep][retention-sweep]
  runs periodically and uses 60 days of inactivity for abandoned guests in this release.
  A nightly demo reset is not configured. Avoid promising visitors one.
- Leave one recovery path independent of the VPS, such as the existing local staging environment.
  Staging requires an enrolled user for table play. Rehearse that fallback before an interview.

[retention-sweep]: ../../apps/api/src/maintenance/retention-sweep.ts

## 8. Decide, then publish

Read the two lines the Mac printed, one for the entry notice and one for the adult sentence.
They describe this release, not the demo in general. If operator or privacy decisions are
pending, keep the route unpublished.

Set these edge rules before you add the route:

- Scope the HTTP-to-HTTPS redirect and edge rules to the demo hostname. Check that the edge
  certificate is active and keep [WebSockets][cf-websockets] enabled.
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

Start the connector before you add the route, so a bad token is found while nothing is
public. It must come up on the connector address in `demo.env`, and the command watches it for
ten seconds. A token Cloudflare rejects makes the container restart, and the command stops with
`stop: connector failed`. Correct `TUNNEL_TOKEN` in `tunnel.env` and run the same command again.
Pause, below, is the kill switch.

```bash
bash ~/prl-demo/prl-demo.sh publish
```

In Cloudflare, check that the `prl-demo` tunnel shows as healthy, then add the route:

In **Networking → Tunnels → prl-demo → Routes → Add route → Published application**,
enter the subdomain and choose the domain so the hostname matches `demo.env` exactly, and
leave the path blank. The form has one **Service URL** field: enter `http://proxy:8080`
literally. Leave the additional application settings at their defaults. Cloudflare's
examples use `localhost` or an IP address. Here the connector runs on the `edge` bridge and
resolves `proxy` through Docker DNS. Select **Add route**. This is the point at which traffic
can arrive. [Tunnel setup][cf-route]

From the **Mac**, check the real origin. Replace the hostname in each line with the origin you
entered at setup. These lines do not write that hostname anywhere.

```bash
curl -fsS https://poker-risk-lab.example.com/api/v1/ready
```

```bash
curl -fsS -o /dev/null -w '%{http_code}\n' https://poker-risk-lab.example.com/
```

```bash
curl -sSI http://poker-risk-lab.example.com/
```

In a fresh private window, open a lesson, submit a Scenario Lab answer, then start a bot
table as a guest. Verify `/api/v1/ws` upgrades with HTTP 101, complete a hand, open Coach and
replay the hand. Reload the record. Repeat on mobile data with a different browser and confirm
records stay separate. Check the HTTPS-only session cookie, browser console, operator
information and privacy notice. Check that the browser loads no injected scripts or analytics
beacon, and that HTML and API responses are uncached. A socket close `4406` usually means the
origin differs from `PRL_STAGING_PUBLIC_ORIGIN`. An enrolment error means the demo overlay is
not the file in use. There is one API replica. Restarting the API interrupts hands in progress.

Set up two uptime alerts, so an outage during an interview reaches you first. Use a free external
monitor service (UptimeRobot and Better Stack are two examples, not recommendations). Have it
request `https://<your hostname>/api/v1/ready` every 5 minutes, and `https://<your hostname>/`
every 5 minutes too, and alert you by email or its phone app when either answer is not HTTP 200.
The pages and the API run in separate containers, so each alert catches an outage the other
misses. A healthy demo answers 200 with `"status":"ready"`. A database or worker problem answers
503 with `"status":"degraded"`, a stopped container gets an error page from the proxy, and a host,
Docker or tunnel outage gets a Cloudflare error page. Test it once: run pause, wait for both
alerts, then run resume. Share the link only after these checks.
The local staging smoke result covers a different ingress and enrolment policy.

[cf-route]: https://developers.cloudflare.com/tunnel/get-started/
[cf-websockets]: https://developers.cloudflare.com/network/websockets/
[cf-config]: https://developers.cloudflare.com/rules/configuration-rules/settings/
[cf-rum]: https://developers.cloudflare.com/web-analytics/get-started/
[cf-bot]: https://developers.cloudflare.com/bots/get-started/bot-fight-mode/
[cf-cache]: https://developers.cloudflare.com/cache/how-to/cache-rules/settings/
[cf-cache-order]: https://developers.cloudflare.com/cache/how-to/cache-rules/order/

## 9. Pause and resume

Pausing stops the connector and leaves the database and the other projects alone. It is the
kill switch. It finds the connector by its Docker labels and does not need `demo.env`, so it
works even when that file is lost or damaged. It reads `demo.env` only after the stop, to say
whether the file needs fixing before resume. If it cannot create its lock file, it still
pauses. If another command holds the lock, pause stops and tells you to disable the route in
Cloudflare first. For a longer pause also disable the route in Cloudflare.

```bash
bash ~/prl-demo/prl-demo.sh pause
```

```bash
bash ~/prl-demo/prl-demo.sh resume
```

## 10. Update to a later signed release

Schedule downtime outside interviews. Each release keeps its own directory. `demo.env` and
`tunnel.env` are not regenerated. On the Mac, open the forward from step 3 again and run
`demo-release.sh` again. Copy the line under `next:`, as in step 3. It says `update` and the
new id. Run it on the VPS.

Update records each step it finishes. Run the same line again to continue a half-finished
update. `previous-release` is written only when `current` actually changes to a different
release, so running the line twice does not make rollback point at the release you just
installed. If that id is already current, the command says so and changes nothing.

An update that stopped before it moved `current` leaves the old release running. Run the same
line to finish it, or run the line for a later release, which replaces it. Rollback refuses in
that state, because the release it would return to is not the one running. An update that
stopped after it moved `current` can be finished with the same line or undone with rollback.

Restarting the API interrupts hands. Update starts the API, web and proxy, not the connector.
If the demo is public, run resume after `done:` so the connector is the one for this release.

## 11. Roll back

Return to the previous release only if its programs support the schema now in the database.
The command prints the previous release's migration files against `prl.schema_migrations`
before it changes `current`. If they differ it stops, unless you have already shown that the
previous release runs on this schema ([rollback verification](rollback-verification.md)) and
you pass `--allow-schema-ahead`. It does not run the previous release's migration job. If you
cannot show that, keep the new release and fix forward, or plan a restore of the backup with
the [backup design](backup-restore.md).

```bash
bash ~/prl-demo/prl-demo.sh rollback
```

The command refuses when there is no previous release, when that release has no `images.env`,
and when the previous release is the one already running. A rollback that stops after it has
moved `current` can be run again: the target is kept in `rollback-state` until the services
are up. After a rollback `previous-release` names the running release, so a second rollback
refuses rather than moving `current` again. If the demo is public, run resume after `done:`.

## 12. Clean up old releases and backups

Each update leaves a release directory, and each backup a dump of guest rows. `prune` lists
what it would remove and removes nothing. It keeps the current release, the previous one, any
release transferred after the current one and the five newest backups. It also lists a
half-written backup and a half-copied release more than an hour old. It refuses while an update
or rollback is unfinished.

```bash
bash ~/prl-demo/prl-demo.sh prune
```

When the list is what you expect, remove them:

```bash
bash ~/prl-demo/prl-demo.sh prune --apply
```

## 13. When something fails

The script prints `stop:` with the step name and `next:` with the one action to take. Run the
same command again after that action. Two commands cannot run at once; the second stops with
`lock failed` and the pid that holds the lock. If that second command is pause, disable the
route in Cloudflare first, then wait. A lock left by a reboot or a killed command is
cleared by the next command without asking. If the refusal names a pid, check it with
`ps -fp <pid>`, which shows the whole command; plain `ps -p` shows only `bash`. Run the `rm -rf`
line it printed only if `prl-demo.sh` is not in that command.

An id that has no `releases/<id>/images.env` is refused before `current` or `previous-release`
changes. That id was never transferred. `status` lists the ids that were; to get a new one, run
`demo-release.sh` on the Mac again and use the line it prints.

If the SSH connection drops while a command runs, the command still revokes the migration
privilege and writes what it printed to `hangup.log` in the demo directory. Read it with:

```bash
cat ~/prl-demo/hangup.log
```

A migration that was killed outright can leave the migration role able to create objects.
`status` reports it and prints this line, which revokes it:

```bash
bash ~/prl-demo/prl-demo.sh revoke
```

Logs, for one service or for all of them:

```bash
bash ~/prl-demo/prl-demo.sh logs
```

```bash
bash ~/prl-demo/prl-demo.sh logs api
```

The service name is `api`, `web`, `proxy`, `postgres` or `connector`. The migration job's
output is printed by install and update themselves.

- After a reconnect, `status` prints the running release. You do not need the id from the
  earlier terminal.
- If install or update stops for SELinux, run the `chcon` line it printed, then the same
  command again.
- If the connector will not stay up, check outbound DNS and TCP/UDP 7844, and the token.
- A socket close `4406` usually means the origin differs from `PRL_STAGING_PUBLIC_ORIGIN`.
- An enrolment error means the demo overlay is not the file in use.
