# No recent good backup

Nothing is broken for learners. What has stopped is the evidence that last night's backup exists.
Either the backups have stopped or failed, or the backup host's report of them has stopped reaching
Prometheus. From here the two look the same, and both mean the same thing until proved otherwise:
if the database were lost now, more than a day of data would go with it.

The RPO is 24 hours ([`../backup-restore.md`](../backup-restore.md) §5). While this is firing, that
promise is not being kept, or nobody can tell whether it is.

---

## Symptoms

- `BackupStale` is firing, and nothing else is.
- `prl_backup_newest_good_archive_timestamp_seconds` is more than 26 hours old, or Prometheus has no
  such series at all.

## Detection

| Alert | Rule |
| --- | --- |
| `BackupStale` | `absent(prl_backup_newest_good_archive_timestamp_seconds) or time() - prl_backup_newest_good_archive_timestamp_seconds > 93600` for 15m |

`backup.mjs create` writes the gauge after every successful backup. It reads the archive directory
back and reports the newest archive whose signature and file sizes check out, one series per source
database. The file is in node_exporter's textfile directory on the backup host
(`PRL_BACKUP_METRICS_FILE`), and the Prometheus that loads `alert-rules.yml` scrapes that exporter.

**Which half fired decides where to look.** If the series has a `database` label, the gauge is being
read and is old: the backups stopped or failed. If the alert has no `database` label, the series is
absent: nothing is reporting.

## Immediate containment

Take a backup by hand now, before diagnosing anything. A fresh archive closes the exposure whatever
the cause turns out to be.

```bash
sudo systemctl start prl-backup.service
journalctl -u prl-backup.service --no-pager -n 40
```

If that fails, the journal says why, and that is your diagnosis. Do not run `prune` while this is
open.

## Diagnosis

```bash
# 1. Is the timer installed, enabled, and when did it last fire?
systemctl list-timers 'prl-backup*'

# 2. What did the last run print, and how did it exit?
journalctl -u prl-backup.service --since '-2 days' --no-pager | tail -60

# 3. What does the directory itself say? "good" is the same test the gauge uses.
sudo -u prl-backup env $(sudo cat /etc/poker-risk-lab/backup.env | grep -v '^#' | xargs) \
  node /opt/poker-risk-lab/scripts/backup.mjs list

# 4. What is the exporter serving?
cat /var/lib/prl-backup/prl-backup.prom
curl -sS http://127.0.0.1:9100/metrics | grep prl_backup_
```

### The causes

**a. The timer is disabled or was never installed.** Step 1 shows no `prl-backup.timer`, or no
last run. Install and enable it ([`deploy/backup/README.md`](../../../deploy/backup/README.md)).

**b. Every run fails.** Step 2 shows the error. The usual ones are a database that refused the
backup role, a full disk under `PRL_BACKUP_DIR`, and a missing or wrong `PRL_BACKUP_KEY`. A run that
creates the archive but cannot write the metrics file also fails, and says so.

**c. The runs succeed but the archives are not good.** Step 3 shows recent archives marked with a
problem. Something is damaging them after they are written. Treat the directory as untrusted and
read [`backup-restore.md`](backup-restore.md) before deleting anything.

**d. A database nobody backs up any more.** The alert carries a `database` label for a source
that was retired or renamed. `prune` keeps the newest good archive of every source for ever, so its
series stays old. Move that source's archives out of `PRL_BACKUP_DIR`, then run a backup.

**e. Backups are fine, the report is not.** Step 3 shows a good archive from last night, but the
series is absent. The host, its node_exporter, or the scrape is down, or `PRL_BACKUP_METRICS_FILE`
is unset or outside the collector's directory. `create` prints `freshness not recorded` when it is
unset.

## Recovery

Fix the cause, then run one backup by hand as in containment. That run rewrites the gauge. There is
nothing to catch up: each archive is a full dump, so one good run restores the RPO.

## Verification

```bash
# The newest good archive is from the last few minutes: `backup.mjs list`, as in Diagnosis step 3.

# Prometheus has the series, with a fresh value.
#   time() - prl_backup_newest_good_archive_timestamp_seconds
```

Close it when that query is under a few minutes and the alert has resolved. Then check tomorrow's
02:30 run in the journal: a fix that only works by hand is not a fix.

## Escalation

- **No good archive can be made at all.** This is now a data-loss risk with no floor. Tell whoever
  owns the deployment, and consider a manual `pg_dump` to another host as a stopgap.
- **Archives are being damaged after they are written** (cause c). Treat it as a possible
  intrusion on the backup host, and follow [`leaked-secret.md`](leaked-secret.md) for the archive key.
