# Go-live: everything that must be true before a student pays

This is the one ordered list. Everything else in `docs/production/` explains *why* a step exists;
this says what to run, what a pass looks like, and who has to be in the room.

Steps are ordered so that a failure costs the least possible rework. The machine checks come first
because they are free and repeatable. The human steps come last because they cost somebody's
attention and cannot be re-run cheaply.

**The items marked PERSON cannot be closed by running anything.** They are not gaps in the
engineering; they are the parts of "ready to charge for this" that are, irreducibly, somebody's
judgement or somebody's account. A deployment that skips them is not ready, however green the
gates are.

---

## 1. The code (machine, ~25 min)

| Step | Command | Pass looks like |
| --- | --- | --- |
| 1.1 | `git status --porcelain` | empty — a release is built from a committed tree |
| 1.2 | `pnpm run verify` | `=== verify: every gate passed ===`, exit 0 |
| 1.3 | `pnpm run db:verify` | `every documented schema security property holds` |

`verify` is fifteen gates and `security:audit` inside it is also fifteen. The two counts are over
unrelated lists and equal by coincidence; read each off its own.

## 2. The artefacts (machine, ~10 min)

> **2.1 and 2.2 are per commit. Run them for the commit you are deploying, every time.** This
> section used to say, on 2026-08-26, that both were "already done" at `0b01f90ce510` and to start
> at 2.3. That stayed true for one commit: by 2026-11-11 `main` was 161 commits past it, with
> `db/migrations/0007` among them, while the gitignored `deploy/staging/release-manifest.json` still
> described `0b01f90ce510` — and following the note would have deployed three-month-old images,
> migrated and smoke-tested by a newer checkout. `pnpm run staging up` now **refuses** a manifest
> whose recorded commit is not `git rev-parse HEAD`, or a clean manifest over a checkout whose
> tracked files have since been edited, and prints the distance and `pnpm run release:artifacts`.
>
> History worth keeping from that note: the 2026-08-26 rebuild was for **CVE-2026-14456** (HIGH,
> OpenSSL) in the base image's libcrypto3/libssl3 3.5.7-r0; both Dockerfiles install the fixed
> 3.5.8-r0, pinned exactly. A rebuild invalidates the committed signature record, which then covers
> superseded digests, so `pnpm run verify` exits non-zero on `security:audit` →
> `release-image-signatures` between 2.1 and 2.3. That red is expected and clears at 2.3 — it is
> not a reason to skip it, and not a reason to allowlist anything. The allowlist holds two arm64
> busybox entries until 2027-01-10 (row 2.2); otherwise it is empty.
>
> Then 2.4, then §3. **Do not deploy before signing**: staging would run digests nothing had
> signed, and `security:audit` would stay red through the smoke test, the alert verification and
> the drills — which is the window in which somebody decides the gate is noise.

| Step | Command | Pass looks like |
| --- | --- | --- |
| 2.1 | `pnpm run release:artifacts` | manifest records `dirty: false` and this commit's SHA |
| 2.2 | `pnpm run security:containers` | `0 blocking, 0 unfixable`. Until 2027-01-10 an arm64 image lists CVE-2026-124747 and CVE-2026-38754 as allowed, and an amd64 run warns that those two entries matched nothing |
| 2.3 | `pnpm run release:sign` | both images signed and SBOM-attested by digest |
| 2.4 | `pnpm run security:image-provenance` | exit 0, and it names the posture (`KEY` or `KEYLESS`) |

If the release was built by CI rather than a workstation, 2.4 must report **KEYLESS** and the
identity in `deploy/signing/keyless-policy.json` must be the workflow that actually built it.

CI signs **tag pushes only**. `release-sign.yml` requires the triggering run to have been a `push`
— `release.yml`'s only push trigger is `tags: v*` — and to have produced `release-promotable.json`,
which its `promote` job writes and a dry run does not. A `workflow_dispatch` rehearsal therefore
produces no signature at all, which is the intended outcome and not a fault to chase: until this
changed, such a rehearsal against any branch had its images pushed to GHCR and signed under this
repository's identity, because a dry run concludes *success*. If a release needs signing, tag it.
`"repository": null` in that file means nobody has set the GitHub owner yet — it warns on every run
and fails outright if a keyless record is committed while it is null.

## 3. The deployment (machine, ~10 min)

| Step | Command | Pass looks like |
| --- | --- | --- |
| 3.1 | `pnpm run staging up` | migrations applied, strict smoke passes, all containers healthy |
| 3.2 | `pnpm run test:drills` | 16 of 16. **This does not test the deployment**, despite sitting in this section — see below |
| 3.3 | `pnpm run backup create` then `backup verify --deep` | a real scratch restore, then dropped. **Needs `PRL_BACKUP_KEY` first** — see below |

**3.3 was exercised end to end on 2026-08-27 and passes**, so what follows is a description of a
drill that has been run rather than one that has only been written. Against the development database
via `--container poker-risk-lab-postgres-1`, with a throwaway key: `create` produced a 172.9 MiB
archive in 19.9 s (two encrypted payloads plus a manifest), and `verify --deep` cleared all four
layers in 52.6 s — the ciphertext authenticated frame by frame, `pg_restore` parsed 181
table-of-contents entries **including 19 ACL entries** (a dump with none of those restores a
database `prl_app` has no rights in), a real restore into a scratch database compared 16 tables, and
the scratch database was dropped with no plaintext copy left. The archive and the key were destroyed
afterwards; a full dump carries the login roles' SCRAM verifiers, which is why it is encrypted and
why a copy lying around is a credential.

What that does NOT prove is on the tool's own footer and is worth repeating here: it proves the
archive decrypts, parses and restores. It does not prove the application works against the restored
data — that is the separate drill in `docs/production/backup-restore.md` — and with no WAL
archiving the RPO is the schedule interval and nothing better.

**3.3 fails as written until the archive key exists.** `pnpm run backup create` with nothing set
answers `✗ no archive key: set PRL_BACKUP_KEY or pass --key-file` and exits 1 — correctly, because
that key decrypts every archive ever taken with it and there is deliberately no `--key` flag to put
it in a shell history. It does **not** come from `.env`: it lives in `deploy/backup/backup.env`,
which `deploy/backup/README.md` tells the operator to create and which `security:secrets` asserts is
gitignored. Generate it with `pnpm run backup keygen`, escrow it somewhere that is not the backup
host, and read `docs/production/backup-restore.md` §"the key" before running 3.3 — losing it loses
every archive.

**3.2 is in this section and is not a measurement of what you just deployed.** The drills break ONE
LOCAL API process against the development database over loopback — the script says so in its own
output (`measuredAgainst: 'one local API process, loopback, a development database; NOT a
deployment'`). They prove named failures are handled: a database that goes away mid-hand, an OIDC
provider that refuses or black-holes, a disk that fills. They prove nothing about these images, this
network, or this proxy. What covers the deployment is 3.1's strict smoke over TLS and §4's alert
verification, both of which drive the real containers.

It is kept here because the order is right — drill the failure handling around the time you deploy —
but an operator who reads "every reliability drill passes" under a heading called *The deployment*
and concludes the deployment was drilled has been misled, and this checklist used to do exactly
that.

## 4. Alerting (machine, then PERSON)

| Step | Command | Pass looks like |
| --- | --- | --- |
| 4.1 | `pnpm run alerts:verify` | 35 of 35 (it was 33 before the heartbeat checks grew; read the count off the run). **Stops the API for ~4 minutes** — do this before students arrive |
| 4.2 | `pnpm run alerts:preflight` | exit 0 with *this* environment's `PRL_ALERT_*` set |
| 4.3 | `pnpm run alerts:preflight -- --handshake` | must **not** say `CREDENTIALS UNPROVEN` |
| 4.4 **PERSON** | `pnpm run alerts:ack -- --by <name> --out ack.json` | a real page arrives and **a human types the code back** |

4.2 refuses the shipped defaults on purpose: staging's paging destinations are throwaway `.invalid`
sinks, which is what lets `alerts:verify` drive both tiers without waking anybody.

**PERSON — the external snitch.** `PRL_ALERT_HEARTBEAT_WEBHOOK_URL` must name a dead-man's-switch
service somebody else runs, with a grace period of at least three `PRL_ALERT_HEARTBEAT_INTERVAL`s.
A snitch on this host dies with the host it is watching, so this one cannot be satisfied locally at
all. Preflight refuses a placeholder, so the emitter cannot ship alone — but whether that snitch is
armed and attached to a phone is a fact about an account this repository does not hold.

## 5. Accessibility

| Step | Command | Pass looks like |
| --- | --- | --- |
| 5.1 | `pnpm run test:ax` | `checks failed` at 0 and `PASS`, covering **71 of the 72** certification assertions |
| 5.2 **PERSON** | `pnpm run certify:screen-reader` | the remaining **1**, with VoiceOver or NVDA, ~2 min |

**The 1 is "no honest fixture reaches this state", not "a machine cannot judge it":** the root-layout
error boundary, which would need a deliberately broken build (8.3). SSR-rendering the fallback would
check the fallback's tree without checking that the boundary is wired, which reads as covered twice
and is covered zero times.

**6.7 was the other one, and it was closed on 2026-08-27** by building the fixture
`accessibility-certification.md` §5 had costed and left open: a **third** web app off the same build
whose `PRL_API_ORIGIN` points at a pass-through proxy (`scripts/review-proxy.mjs`) that forwards the
real API's real review response with one hex digit of one salt flipped. It authors no payload — the
edit is a one-character splice into the response text, self-checked at one byte — so it cannot go
stale against the contract, and it reaches `mismatch` honestly: measured on a real hand, the browser
said *"position 1 does not prove against the published root"* assertively while the row above it
still read "The server said verified, 9 positions". It cost one more `next start` and an in-process
proxy.

It went into the gate only after a flake was found and **fixed at its cause**. The first version
reused whatever hands the session had, all played by a hero who folds immediately — and a reveal
proves the board cards that were dealt, so a hand that ends before the flop has no byte in it to
flip. Over seven consecutive runs one failed, correctly refusing three preflop hands in a row. The
fix is not a retry: the fixture now plays a hand in which **the hero never folds**, which reaches a
flop by the rules rather than by luck, and skips hands whose board is empty by reading the length off
the hand list. Re-measured: **twelve consecutive runs, 0 failures, every one of them
finding a hand with 3 to 11 proved positions.**

**Two rows that used to be here were product defects, and were fixed rather than certified around**
(2026-08-26). 4.2: the Scenario Lab's filter count was announced to nobody — the `GET` form replaces
the document, and the summary region arrived already holding its text, which announces nothing. The
count is now in the `<title>` of a filtered view, which a document load announces, with no
JavaScript. 7.4: the background behind the mobile sheet was held with `aria-modal`, a request to the
reader, so reachability was the reader's behaviour; every non-sheet subtree is now `inert`, and 0 of
188 content-bearing elements behind an open sheet remain in the computed tree.

`test:ax` starts a **second** web app of its own on `:3459` with no API behind it, for assertion
8.2, and a **third** on `:3465` behind a corrupting proxy on `:3467`, for assertion 6.7. Both are
torn down with the rest; if those ports are taken, pass `--offline-url`, `--proxied-url` and
`--proxy-url`.

## 6. The cohort

| Step | Command | Pass looks like |
| --- | --- | --- |
| 6.1 | students sign in **once** | an enrolment names an account; somebody who has never signed in has neither a `usr_` id nor an OIDC subject |
| 6.2 | `pnpm run enrolments cohort-create …` | the cohort exists with the right start and end |
| 6.3 | `pnpm run enrolments grant … --dry-run` | every identifier resolves; **it refuses the whole batch if any does not** |
| 6.4 | `pnpm run enrolments grant …` | one transaction; rows and audit entries land together |
| 6.5 | `PRL_ENROLMENT_REQUIRED=enforced`, roll the API | unenrolled learners are refused a seat and can still read everything else |

Order matters: grants first, switch second. Reversed, every learner is turned away until the grants
land — nothing is lost, but the first morning of a course is the wrong time to find out.

## 7. The parts no command can do

- **PERSON — counsel.** Send [`counsel-pack.md`](counsel-pack.md): the eleven decisions written to be
  answered in one sitting, ordered so the three that block taking money come first
  (`enrolment-and-fees`, `refunds-and-cancellation`, `operator-identity`), each with the facts cited
  to file and line and what changes in the product per answer. It is derived from, and does not
  replace, `legal-review-requirements.md` — which stays the machine-checked register — or
  `legal-register.md`, which carries the full reasoning behind each fact. The decisions themselves:
  what (if anything)
  was sold and what must be disclosed before it; refunds and cooling-off; what deleting an account
  should do to a live entitlement, which today the `ON DELETE CASCADE` destroys. Every engineering
  dependency the register named is closed; none of the decisions are engineering's to make.
  **The deletion question narrowed on 2026-08-26** and counsel should be given the narrower one: a
  cascade writes no audit row, so a live place used to end with nothing saying so and the operator's
  trail showed an entitlement that was never closed. `deleteAccount` now writes an
  `enrolment.ended_by_erasure` row per enrolment, before the rows go, detached, carrying the cohort,
  the authority, the external reference and whether the place was still live. So the question is no
  longer "can a destroyed entitlement be evidenced at all" — it can, on both sides — but what the
  operator owes the holder of a live place who erases themselves.
- **PERSON — a git remote, which is what turns `KEY` into `KEYLESS`.** **Owner-handled, and
  expected to arrive with open-sourcing** (stated 2026-08-28): the plan is to publish this
  repository, and the remote comes with that rather than needing separate work. Nothing else here
  waits on it. When it exists, the sequence is one push of this branch and one `v*` tag; the
  workflow does the rest and `security:image-provenance` flips from `KEY` to `KEYLESS` on its own.
  This repository has none today, so
  every release is signed with the long-lived key on the release machine. That proves possession of
  a key and **not** the identity of a builder: `security:image-provenance` says `KEY` and
  `deploy/signing/README.md` says what that is worth. Push to a remote and let
  `.github/workflows/release-sign.yml` run once on a `v*` tag, and the signature carries a Fulcio
  certificate naming the workflow instead. Until then `deploy/signing/keyless-policy.json` has
  `"repository": null`, which warns on every run and fails outright if a keyless record is
  committed while it is null. Nothing about this blocks a deployment; it bounds what an outsider
  can check about one.
- **PERSON — the screen-reader session** (5.2).
- **PERSON — the acknowledged page** (4.4), and the external snitch behind it.
- **PERSON — someone on call.** An acknowledgement records that somebody answered one page at a
  known time. It says nothing about 3am next Tuesday, about the holiday nobody put in the rota, or
  about the gateway decommissioned in three months.

## Known ceilings, not defects

- **One API process serves every room.** `replicas: 1` is correctness, not sizing — enforced by a
  lease since `db/migrations/0005`, not merely documented. Horizontal scale is a protocol change
  ([ADR 0013](../adr/0013-room-affinity-and-horizontal-scale.md)), so no configuration serves
  hundreds of concurrent *seated* players. Vertical scale is available and buys exactly the
  resources that run out first.

  **A cohort of thirty is comfortably inside it, and that was measured rather than assumed**
  (2026-08-27, `pnpm run test:load --ramp 1,2,4,8,10 --seats 3`). One API process carried the ramp
  to **30 concurrent seated players across 10 tables** without crossing a stop criterion —
  7,125 hands/minute, 1,491 actions/second, action p50 2.6 ms / p95 7.7 ms / p99 14.0 ms, and
  **zero 5xx**: every REST response in the run was 200 or 201. The 0.54% error rate is protocol
  refusals the server issues correctly, because the harness uses zero think time and thirty players
  race each other for the turn.

  Read the harness's own caveats before quoting any of that, and two in particular. It is ONE
  process on a laptop over loopback, with the load generator competing for the same CPU, no TLS
  terminator and no production-sized database. And two server signals fired at that level even
  though no client-observable threshold did: **CPU at 3.69 cores against a 0.9 threshold**, and 12
  tasks queued on the worker pool. So thirty players is demonstrated, not a ceiling found — the
  saturation point was not reached, and CPU is the resource that will reach it first.

  **At a human pace the picture is much quieter, and that is the run to plan from.** The figures
  above use zero think time — thirty bots racing each other, which is the most work thirty seats can
  offer and not what a class does. Re-run at `--think 3000` with the same thirty players holding for
  60 s: **CPU 0.12 cores, event loop p99 3.1 ms, db probe p99 ≤ 10 ms, zero errors**, and the
  numbers a student actually feels — **Coach p95 179 ms, Hand Review p95 658 ms**, action p99
  26.6 ms. The worker pool still reports 3 tasks queued against a threshold of 1, and it costs
  nothing measurable: that threshold is an early warning on the Monte Carlo pool, not a limit.

  One cold-start cost is worth knowing before a class starts rather than during one: the FIRST Coach
  analysis runs its Monte Carlo on the main thread, so its 83.6 ms is also the event loop blocked for
  that long. It happens once per process. `pnpm run staging up` already warms it.

  The rate limits had to be raised for the run, which is itself the finding worth carrying:
  `RATE_LIMIT_GUEST_MAX` defaults to 10 and refused the eleventh of thirty guest sessions. That is
  correct behaviour for a public address and exactly what `COHORT_SIZE` exists to catch — see `docs/RUNBOOK.md` §7.1.
- **Nothing here takes money.** There is no processor, no checkout and no column that could hold an
  amount. Enrolment records who holds a place and on whose authority; whatever took the payment is
  somebody else's system, and the `reference` column is the only link back to it.
