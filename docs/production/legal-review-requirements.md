# Legal review requirements

**Status:** Launch blocker · **Applies to:** every deployment · **Drafted:** 2026-08-22 ·
**Revised:** 2026-12-19 · **Page text revision under review:** `0.5-draft`
(`apps/web/src/lib/legal-config.ts`)

**What the 2026-12-19 revision changed:** the footer and the pages in entry **2** now say the
software is written for adults. The pages also say it names no age in years. Entry **8** records
that a network provider may end the browser's encrypted connection and see every request and response
decrypted before the application receives them.

**What the 2026-12-12 revision changed:** the age check was removed from the software. Entry **2**
stayed open. The `/privacy` §3 bullet about an age declaration and the four `PRL_AGE_GATE*` settings
were removed.

**What the 2026-08-25 revision changed:** entries **10** and **11** are new, added with
`db/migrations/0006_cohort_enrolments.sql` and the `/terms` §7/§8 rewrite. Entry **5**'s premise
("…and that the software is offered free of charge") was **withdrawn rather than answered**, because
this software can no longer establish it. `/terms` section numbers moved: liability §8→§9, regulatory
status §9→§10, governing law §10→§11. `docs/production/legal-register.md` carries the facts and the
reasoning; this document remains the machine-checked list of markers.

This is the list of things a lawyer has to decide before this software is offered to the public,
and the list of settings that have to be decided with them. It exists because the three documents
in `apps/web/src/app/terms`, `apps/web/src/app/privacy` and `apps/web/src/app/responsible-use` were
written by engineers from the source code. Their **factual** half — what is stored, what the chips
are, what deletion removes — is checked against the schema and can be relied on. Their **legal**
half is placeholder text.

Every placeholder is marked on the page with the words **"Requires legal review before launch"**,
and every one of them is a numbered entry below. The two lists are kept in step mechanically:
`apps/web/test/legal-pages.test.ts` fails if a clause is on a page and not in this document, or in
this document and not on the page it claims.

---

## How to use this document

1. **Answer each entry in writing.** Not "reviewed" — an answer, from somebody qualified in each
   place this deployment will be offered, recorded somewhere durable with a date on it.
2. **Replace the placeholder text in the page source with the counsel-approved wording**, and
   remove that clause from `COUNSEL_CLAUSES` in `apps/web/src/lib/legal-config.ts`. The marker
   cannot be removed on its own: it is rendered from the register, so deleting the register entry
   without replacing the prose leaves a page with a gap, and deleting the prose without the entry
   fails the test. That coupling is the point.
3. **Move `LEGAL_REVISION`** in the same file, so a reader can tell which text they are looking at.
4. **Then, and only then, revisit the `robots` decision** — see "Follow-ups that are not legal
   questions" below.

**Nothing in this document is legal advice, and no entry may be closed by an engineer.**

---

## The register

### 1. `operator-identity` — Who operates this deployment

**Appears on:** `/terms` §2, `/privacy` §7.

Which legal entity operates this instance, in which country is it established, and what
identification and contact details must appear on these pages for that entity in the places it
serves readers?

*Facts counsel can rely on:* the software is open source and can be run by anyone; the pages
display whatever `PRL_LEGAL_OPERATOR` and `PRL_LEGAL_CONTACT` contain, and display an explicit
"not supplied by this deployment" where they are unset.

### 2. `age-threshold` — The minimum age, and whether one is required at all

**Appears on:** `/terms` §3, `/responsible-use` §4.

Is a minimum age required for a free, play-money poker simulator in each place this deployment is
offered, and if so what is it? The software has no age check, says it is written for adults and
names no age in years. If counsel requires a check, one has to be built: the self-declared gate
this software once carried verified nothing and was removed in December 2026.

*Facts counsel can rely on:*

* The software has **no age check**. It does not ask how old a reader is, sets no cookie about it,
  and has no column in the schema that could hold a date of birth or a declared age.
  `apps/web/test/legal-pages.test.ts` fails if an `/age-check` route, a `PRL_AGE_*` setting or the
  old declaration cookie name comes back into the product code.
* The entry notice restates the adult-audience sentence, asks nothing and is not an age check.
* **Why it was removed.** On 2026-12-12 the owner was running this deployment for personal study.
  The self-declared gate was off by default, verified nothing, and cost a release gate and four
  servers to keep measured. Removing it changed no schema, migration or API.
* On 2026-12-12 the owner decided to run a public interview demo.
* The question above is still open, and both pages still carry its marker. A deployment offered to
  anybody else needs counsel's answer before it relies on having no check.

### 3. `play-money-classification` — Whether this is a regulated product anywhere it will be offered

**Appears on:** `/terms` §10, `/responsible-use` §6.

Does a product with no stake, no purchase, no prize and no cash-out fall within any gambling,
lottery, skill-gaming or advertising regime in the places this deployment is offered?

*Facts counsel can rely on,* each enforced somewhere mechanical rather than by convention
(`docs/PRODUCT-GUARDRAILS.md` §1):

* No money enters or leaves. There is no purchase, deposit, subscription tied to play, prize,
  tournament with an external reward, or cash-out.
* There is **no column anywhere in the schema that could hold a balance of money**, and no endpoint
  that could transfer a unit between accounts.
* Units are free, resettable at will by the reader, and valueless. The reset is unconditional and
  is never penalised.
* No advertising of any kind, and no affiliate or referral link to a gambling operator.
* Tables are invite-only, enforced by a `CHECK` constraint in the database (ADR 0010), so there is
  no public lobby and no matchmaking between strangers.

### 4. `governing-law` — Governing law and where a dispute is heard

**Appears on:** `/terms` §11.

Which law governs these terms, which forum hears a dispute, and does that choice survive against a
consumer resident elsewhere? Consumer-protection rules in several jurisdictions override a
choice-of-law clause, so a clause that reads as settled may not be.

*Facts counsel can rely on:* the page displays `PRL_LEGAL_GOVERNING_LAW` and nothing else; there is
no arbitration clause, no class-action waiver and no forum selection in the shipped text, because
writing one would be exactly the kind of conclusion this document exists to refuse.

### 5. `liability-and-warranty` — Warranty disclaimer and limitation of liability

**Appears on:** `/terms` §9.

What may this deployment lawfully disclaim and limit, given that parts of a broad exclusion are
unenforceable against consumers in several jurisdictions?

**The premise this entry used to carry has been withdrawn, not answered.** It read "…and that the
software is offered free of charge". That was true when it was written and stopped being a premise
anybody here can assert on 2026-08-25, when `db/migrations/0006_cohort_enrolments.sql` added a record
of who holds a place in a course. An enrolment is granted out of band, so this software cannot tell
whether a place was paid for, and a scholarship cohort and a paid one produce identical rows.
**Counsel must answer for both, because the code cannot distinguish them.**

*Facts counsel can rely on:* the shipped text says only that the software is provided as it is and
that the authors make no warranty; it contains no cap, no exclusion list and no indemnity. The
licence in `LICENSE` covers the software; it does not cover the service a deployer offers.

### 6. `data-controller-and-rights` — Controller identity, lawful basis, and which rights apply

**Appears on:** `/privacy` §2.

Who is the controller of the data in the inventory, on what lawful basis is each category
processed, and which statutory rights — access, rectification, erasure, portability, objection —
must be offered to which readers?

*Facts counsel can rely on:* `/privacy` §2 is a table-by-table inventory taken from
`db/migrations/0001_initial.sql` and the repositories. It is a description of fact and has been
checked. In summary, an account row with a display name and no email or password; a sessions table
holding a SHA-256 of the token and optional **keyed** HMACs of the IP address and user agent (never
the raw values); private table membership; a permanent hand history; lesson, quiz and scenario
records; and an append-only audit log whose detail column is refused by a `CHECK` constraint if it
names a token, an IP, a user agent, an invite code, the deck, a salt or hole cards.

A keyed digest is **pseudonymisation, not anonymisation** — anyone holding the secret can confirm a
guessed address. The pages say so; counsel should assume the weaker property, not the stronger one.

### 7. `retention-and-deletion` — Retention periods, and what deletion must actually remove

**Appears on:** `/privacy` §5.

How long may each category be kept, and does erasure require the hand history to be **deleted**
rather than **detached** from its account?

*Facts counsel can rely on:*

* A session lasts 14 days; a revoked session's row is meant to be removed a day later; an
  unfinished federated sign-in expires after 10 minutes.
* **The sweeps that remove expired rows exist and are tested, and at the time of drafting nothing
  called them on a schedule.** `deleteExpired` and `deleteExpiredLoginAttempts` in
  `apps/api/src/repositories/sessions.ts` had no caller outside the test suite. So an expired
  session is unusable, and its row may still be present. This is an operational gap as well as a
  legal question — see the follow-ups below.
* Account deletion is implemented by `db/migrations/0004_account_deletion.sql` and
  `deleteAccount` in `apps/api/src/repositories/users.ts`. It **deletes** the account row, every
  session, lesson progress, quiz attempts, scenario attempts and table memberships; it
  **detaches** the reader's identity from their hand seats, their audit-log rows and any table they
  created; and it **retains every hand in full**, because a hand is a shared record that is also in
  four other people's history.
* Deleting a hand is not merely a policy choice: the runtime database role holds **no `DELETE`
  privilege at all** on `prl.hands`, `prl.hand_seats` or `prl.hand_actions`. If counsel concludes
  that erasure must remove hand history, that is a migration, a change to the least-privilege
  grants, and a decision about the other players in those hands — not a code change.
* **Abandoned guest accounts are erased sixty days after they were last seen** (since 2026-08-25;
  `apps/api/src/maintenance/retention-sweep.ts`). Two things counsel should be told plainly about
  that number. It is **not stated in any specification** — the four places that documented this
  sweep before it existed name the mechanism and the column and write the period as `<cutoff>` —
  so it is **derived**: a guest has no email, no password and no federated identity, its only
  credential is a session cookie, and a session cannot outlive sixty days from creation, so that
  is the point at which the account can no longer be reached by anybody. And it is the *floor*
  rather than the whole rule: no account holding a live session, a table membership, a seat in any
  hand, or a room of its own is ever removed, at any age. If counsel decides a different period is
  required, it is one constant.

### 8. `international-transfer` — Where the data physically sits, and who may reach it

**Appears on:** `/privacy` §7.

In which country does this deployment run its database and its backups, who administers them, and
what transfer mechanism or disclosure does that require for the readers it serves?

*Facts counsel can rely on:* the application makes no outbound connection other than to its own
database and, if configured, to an OIDC identity provider. There is no analytics provider, no
error-reporting service, no CDN and no remote font — the content-security policy has no host for
any of them. An instance may sit behind a network provider that terminates the browser’s
encrypted connection. Such a provider sees the visitor’s IP address and every request and response
in full, decrypted — cookies, display name, hand data and pages — before the application’s redaction
or the web server’s reduction applies, and what it logs and how long it keeps that are set by the
operator’s account with that provider, not by this software. `PRL_LEGAL_HOSTING_REGION` is what the
page displays.

### 9. `ai-legend-naming` — Name, image and likeness for attributed opponent profiles

**Appears on:** `/terms` §5, `/responsible-use` §5.

May this deployment display the attributed names carried in `packages/poker-ai`, and on what
permission?

**Until this entry is answered in writing, `PRL_LEGEND_NAMING` must remain unset.** Unset resolves
to `archetype`, which shows generic style names only. This is not a preference and it is not
belt-and-braces: ADR 0011 makes the safe mode the default precisely so that a deployer who never
reads this document cannot ship attributed names by accident, and setting the variable is the act
that is supposed to prompt this question.

*Facts counsel can rely on:*

* The profiles are **not** simulations of real people. Each is a sixteen-axis numeric trait vector,
  built from tendencies discussed publicly in general terms, not from anyone's hand histories,
  private decisions or thinking.
* The educational content is **byte-identical** in both naming modes — the traits, the counter-
  strategy, the model basis, every computed figure. Only the identity fields change.
* No commentary narrates any person's thoughts. `assertNoImpersonation()` runs at profile load time
  over every learner-facing string and again on every generated commentary string, and
  `ModelReasoning` has no field capable of holding a mental state.
* Every profile is accompanied by disclaimers as structured data — there is no code path producing
  a profile card without them — stating that the profiles are not real people, not digital copies
  of anyone, and **not endorsed by anyone**. Attributed mode adds a further disclaimer stating that
  the model does not reproduce how that person plays and is not affiliated with or approved by them.
* Some of the profiles under consideration are attributed to players who have died. That changes
  nothing about the analysis: being unable to object is not a reason to be less careful.

### 10. `enrolment-and-fees` — What an enrolment record means, and what the operator has sold

**Appears on:** `/terms` §7. **Added 2026-08-25**, with `db/migrations/0006_cohort_enrolments.sql`.
Corresponds to entry **L10** of [`legal-register.md`](legal-register.md), which carries the facts in
full.

What, if anything, has the operator sold? Which contract terms and pre-contract disclosures must be
presented before that sale, on which page and by whom? And do terms displayed here bind a purchase
completed somewhere this software cannot see? **Counsel must answer for the free case too** — a
scholarship or employer-funded cohort produces exactly the same rows.

*Facts counsel can rely on,* every one read out of `db/migrations/0006_cohort_enrolments.sql`:

* **This software still cannot take money.** No processor, no dependency that moves money, no
  checkout route, and **no amount, currency or price column** — in that file or anywhere in the
  schema (`:25-30`; `0001_initial.sql:4-9` says the same and is still true).
  `apps/web/test/legal-pages.test.ts` fails the build on a dependency, a table name or a source file
  that changes this, in every posture the page can be in.
* **An enrolment record does not establish that money changed hands.** It records that somebody
  **is** entitled and **who said so**. The `reference` column is an opaque external string the schema
  never parses — a purchase-order number, a row id in a finance system nobody here can read, a
  registry entry, or the literal word `scholarship` (`:32-37`, `:333-335`).
* What is actually stored: cohort key, name and period (`:215-243`); and per enrolment the cohort,
  the account, when it was granted, `granted_by` as free text naming the authority (`:277-281`), the
  `reference` (`:285-289`), a start, an optional expiry, and a revocation triple that is either
  wholly absent or wholly present (`:294-321`).
* **Entitlement is the intersection of two periods** — the enrolment's and the cohort's (`:83-99`).
  A cohort that has ended entitles nobody however its enrolments are written.
* **There is no privileged HTTP surface.** The runtime role holds `SELECT` and nothing else on both
  tables (`:387-388`); enrolment happens through an operator command connecting as the migrating
  identity, which no request handler can reach (`:143-162`).
* Every account is still created automatically for any visitor, so **an unenrolled reader and an
  enrolled one are the same kind of account**, differing only by the presence of a row.

### 11. `refunds-and-cancellation` — Refunds, cancellation, and what an interruption costs the reader

**Appears on:** `/terms` §8. **Added 2026-08-25.** Corresponds to entry **L11** of
[`legal-register.md`](legal-register.md).

If a place in a course was paid for, what refund, cancellation or cooling-off right must be offered,
does it survive the student starting the course, and where must it be stated? What does the operator
owe a reader whose access ends because the deployment was taken down, reset or changed — which
`/terms` §8 reserves the right to do? And what should deleting an account do to a place in a course
that has not expired?

*Facts counsel can rely on:*

* **There is no refund concept at any layer.** No amount, no order, no receipt, and nothing that
  could record that money went back. Revoking an enrolment ends access and returns nothing.
* **Revocation is a record, not an erasure.** `revoked_at`, `revoked_by` and `revoked_reason` are
  written into the row and the row stays; a `CHECK` refuses a partial revocation, so a withdrawal
  with no stated reason cannot be recorded at all (`0006:294-321`, `:339-342`).
* **Deleting an account destroys the enrolment.** `user_id` is `ON DELETE CASCADE` (`0006:269-270`,
  argued at `:168-193`), so `POST /me/delete` removes every place the reader held, live or revoked,
  with no notion of an outstanding entitlement to preserve, void or refund. That is a deliberate
  decision, not an oversight, and it is a decision counsel may need to overturn.
* **It is now recorded when it happens, which it was not before 2026-08-26.** A CASCADE is a
  referential action and writes no audit row, so a live place ended with nothing saying so and the
  operator's trail showed an entitlement that was never closed — over-counting for ever, precisely
  for the readers who exercised erasure. `deleteAccount` now writes an `enrolment.ended_by_erasure`
  row per enrolment, in the same transaction and before the rows go, detached from the start,
  carrying the cohort, the authority, the external `reference` and whether the place was still live.
  **This changes what counsel is deciding.** The question is no longer "can a destroyed entitlement
  be evidenced at all" — it can, on both sides — but the narrower one: what the operator owes the
  holder of a live place who erases themselves, given that the record of it now exists and names
  nobody. The technical half of this entry is closed; the policy half is not, and only the policy
  half ever needed counsel.
* **`/terms` §8 no longer disclaims availability on the basis of being free**, because that basis is
  no longer assertable. It now states the technical facts and says outright that whether the operator
  may exercise them without owing the reader something is not settled by the page. Replacing that
  paragraph with real prose is what closes this entry.

---

## Configuration that has to be decided before launch

Read by the web app at **runtime**, on the server. None is a `NEXT_PUBLIC_` variable, deliberately:
`.env.example` explains at length why a build-time value cannot be retargeted, and an operator name
frozen into an image is that defect wearing a different hat.

| Variable | Meaning | Unset behaviour |
| --- | --- | --- |
| `PRL_LEGAL_OPERATOR` | The entity operating this instance | Pages show "not supplied by this deployment" |
| `PRL_LEGAL_CONTACT` | How to reach them about these documents | As above |
| `PRL_LEGAL_GOVERNING_LAW` | The law the terms are stated under | As above |
| `PRL_LEGAL_HOSTING_REGION` | Where the database and backups live | As above |
| `PRL_LEGAL_EFFECTIVE_DATE` | `YYYY-MM-DD` these documents took effect | As above; a malformed value is ignored and reported |
| `PRL_LEGAL_SUPPORT_RESOURCE` | A gambling-support organisation for this audience, as plain text | `/responsible-use` says no organisation is named and why |
| `PRL_LEGEND_NAMING` | `archetype` or `attributed` | `archetype`. **Must stay unset until entry 9 is answered.** |

**All seven are now in `.env.example`.** This line used to say they were not, and that was
true of the change that produced this document — it has since been done. They are present as
commented placeholders with the reason beside each, because for these the *unset* behaviour is
the deliberate one. The four age-gate settings that were listed here left with the age check in
December 2026. A blank operator name renders as a visible "not configured" marker, while
a plausible default would read as a reviewed term.

---

## Follow-ups that are not legal questions

Engineering work that this review unblocks or depends on. None of it closes a register entry.

1. **`robots` is `noindex, nofollow` on all three documents**, inherited from the root layout and
   deliberately not overridden. Publishing unreviewed placeholder clauses to a search index under a
   real operator's name is a worse failure than being unfindable. Once the register is closed and
   the placeholders are replaced, that decision should be revisited on purpose.
2. **Done: the expiry sweeps are scheduled.** This read "Entry 7 depends on it: today the
   retention paragraph on `/privacy` is honest only because it says the sweep does not run."
   `apps/api/src/maintenance/retention-sweep.ts` now calls `deleteExpired` and
   `deleteExpiredLoginAttempts` every six hours, in bounded batches, started after `listen` and
   stopped before the shutdown drain. It runs in the API process rather than as a systemd unit —
   unlike the backups, it needs exactly the privileges the API already has on exactly the tables
   the API already owns, and it is meaningless while the API is down; that reasoning is in the
   file. `apps/api/test/retention-sweep.test.ts` covers the backlog, the pass ceiling and its
   reporting, a database failure the schedule survives, and the overlap guard.

   What is **not** closed is entry 7 itself, which is a question for counsel: how long each
   category may be kept, and whether erasure must delete hand history rather than detach it. The
   sweep enforces the periods the code already implements (14-day session, 24-hour revoked-row
   grace, 10-minute sign-in attempt); it does not decide them. The `/privacy` §5 wording needs
   re-reading now that the sweep runs, because the sentence that made it honest was the admission
   that it did not.

   **Since 2026-08-25 the same schedule also erases abandoned guest accounts**, which is the one
   period here that the code did *not* already implement and no document stated — see the fact
   above and `docs/production/legal-register.md` D4 for the derivation. `/privacy` §5 is now
   inaccurate for that category and says everything except sessions is kept "until you delete your
   account"; correcting it is E11 in that register.
3. **Done: `.env.example` carries all seven variables above.** This follow-up read "needs the
   eleven variables above … outside the scope of the change that produced this document and was
   not edited". They are there now — grep it for `PRL_LEGAL_` and `PRL_LEGEND_NAMING`; the four
   age-gate settings left with the age check in December 2026. What is *not* done is anything
   about their values: every legal placeholder is still commented out, which is the register's
   problem, not the example file's.
4. **Withdrawn with the age check in December 2026.** This recorded how `a11y-audit.mjs` and
   `keyboard-audit.mjs` handled a deployment with the age gate switched on. There is no gate now, so
   neither harness seeds a declaration or looks for an interstitial.
5. **Withdrawn with the age check in December 2026.** This recorded `scripts/age-gate-audit.mjs`
   (`pnpm run test:age-gate`), the browser-level test of the gate, and the two defects it found: an
   in-app navigation that walked past the gate, and a `purpose: prefetch` request answered with the
   whole page and no Content-Security-Policy. The second fix outlives the gate: the proxy matcher
   still excludes only `next-router-prefetch`, so a `purpose: prefetch` document gets the policy.
   The audit, its release gate and `isRouterNavigation` were removed with the age check.

---

## What this document deliberately does not do

It does not answer any of the questions above, name a jurisdiction, assert compliance with any
regime, or claim that any part of this product is or is not regulated. Every entry is written as a
question so that an answer is a thing somebody can be shown to have given.
