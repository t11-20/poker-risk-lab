# A chair nobody can sit in

A player stood up or was denied their old chair when the room reopened. The live table shows the
chair free, but the database still records a player in it. Another learner gets `seat_taken`.

This is **not** a hand-history incident, and the fix has nothing to do with backups. Read the
distinction below before doing anything, because the metric next door
(`prl_archive_failures_total`) means something completely different and used to carry this failure
under its own name.

---

## Symptoms

- A learner reports that a seat looks empty and will not let them sit.
- `prl_seat_release_failures_total` is above zero.
- The API answers `seat_taken` on `POST /api/v1/rooms/:roomId/sit` for a chair the room summary shows as
  free. `prl_api_errors_total{code="seat_taken"}` rises without a matching rise in play.
- Nothing else is wrong: hands deal, chips settle, `/ready` is 200, no hand is lost.

## Detection

| Alert | Rule |
| --- | --- |
| `SeatReleaseFailing` | `sum(increase(prl_seat_release_failures_total[15m])) > 0` |

Zero tolerance, and a **ticket rather than a page**. Nothing is broken right now — the table plays,
the other seats work, and no chips or history are at risk. The failed write has no automatic retry.
That is a working-hours problem.

The counter is primed at zero from boot. It has to be: a counter series is created by its first
increment, and `increase()` cannot see a rise from a value that was never scraped, so without
priming the first stuck chair — the one occurrence this alert exists for — would be invisible to
it. See `primeLabels` in `apps/api/src/observability/registry.ts`.

## Why this is its own signal

Until recently this failure incremented `prl_archive_failures_total`, because `seat-release` was
not in the `ProblemEvent` union and `archive-write` was the nearest available kind. That told an
operator that **hand history was being lost** — a data-integrity incident with a completely
different runbook — when what had actually failed was freeing a chair. The alert paged for the
wrong subsystem and the first ten minutes of the response would have gone to the wrong place.

`prl_api_errors_total{code="seat_taken"}` cannot substitute either. That is what this looks like
from outside, and it is indistinguishable from two learners legitimately racing for the same chair,
which is ordinary and must never page anyone.

## What actually happened

A player who stands up while in a live hand keeps their chair until the hand settles. Outside
a live hand, standing frees the chair immediately. When the table publishes who departed, the
room writes `room_members.seat = NULL` for those players.

If that write fails, play continues. The chair is free at the live table while the database still
holds it. The same mismatch can happen when a room reopens and denies the old holder a seat because
their enrolment expired or was revoked.

The release is per chair, so one refusal no longer strands the chairs behind it; the counter moves
by the number of **chairs** stuck, not the number of failed passes. Three is a different size of
incident from one.

## Fix

**1. Confirm the stale row.** Find the `seat-release` entry for the alert window.

- `a seat could not be released after its player left` is a release after a player stood or left.
  Take `roomId` and the affected user IDs from `users`.
- `a seat left empty by an expired enrolment could not be freed` is a release during room restore.
  Take `roomId` and `seat` from this entry. Take `userId` from the paired `seat-entitlement` entry
  for the same room and seat, from the same process, with `freed: false`. Stop if the pair is unclear.

In the database used by the API that logged the failure, check one affected user at a time.

```sql
select id, room_id, user_id, seat, updated_at
  from prl.room_members
 where room_id = '<room-id>'
   and user_id = '<user-id>'
   and left_at is null
   and seat is not null;
```

Stop if there is no row, the seat differs from the restore log, or `updated_at` is at or after the
failure log time. `updated_at` changes on any write, including a sit in the same chair or a stack
update. The release log can lag the departure, and `first_seated_at` only records the first sit.
A learner can sit again without being dealt a hand. There is no reliable database proof that a
learner stayed out of the seat. After a stand in the middle of a hand, the settled stack is written
to the same row and can land after the failed release, so this stop is expected there: use the
alternatives below.

Ask the affected learner to confirm they have made no further sit attempts since the stand or
failed restore, including any request still pending. Have them pause seating in all their sessions
until the repair is done. Ask a current member or the room owner to fetch
`GET /api/v1/rooms/<room-id>` using their own session. Check that the affected member's `seat` is
`null` and no member holds the recorded chair. The room list can show stored seats instead.

Check the API process start time and look for later `room-fenced` entries for this room. A room
can restore from the database after a restart or a lost lease.

**Stop before step 2** if any check is uncertain, the learner may have sat again, or the room
reopened or changed API processes since the log. Stop if you cannot rule out a concurrent sit or
room reopen during the repair. A current snapshot alone leaves time for a same-seat sit.

Use another free chair or room while you investigate. If the affected learner wants to give up
their membership, they can use `POST /api/v1/rooms/<room-id>/leave` from their own session. The
normal leave path clears their recorded seat. If they are in a hand, let it finish before rejoining.

**2. Clear the confirmed seat.** Use the same membership ID, room, user, seat and full timestamp
from step 1. The seat and timestamp checks protect against changes to the row after inspection.

```sql
update prl.room_members set seat = null
 where id = '<membership-id>'
   and room_id = '<room-id>'
   and user_id = '<confirmed-user-id>'
   and left_at is null
   and seat = <confirmed-seat-number>
   and updated_at = '<confirmed-updated-at>'::timestamptz
 returning id;
```

If the update returns no row, return to step 1. The live table already has the chair free. The next
sit checks the database and the live table, so leave the API running.

## What to check afterwards

- `prl_seat_release_failures_total` stops rising. It is a counter, so it does not go back down; the
  alert clears when the 15-minute window empties.
- Before learners resume seating, the query in step 1 returns no recorded seat for the repaired member.
- No API restart and no `room-fenced` entry for this room happened between step 1 and the update. If
  either did, the room may have restored the old seat at the live table: ask a member to fetch the
  room summary again and escalate if it shows the repaired member seated.
- An eligible learner can take the chair.

## If it keeps happening

One stuck chair is a blip. A rising count is the database refusing that write repeatedly, which
means this is a symptom and not the incident — go to
[db-saturation.md](db-saturation.md) and look at the pool, or
[db-unavailable.md](db-unavailable.md) if `/ready` is also unhappy. Fixing chairs one at a time
while the pool is exhausted is treating the wrong thing.
