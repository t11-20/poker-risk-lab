# ADR 0016 — Unmatched answers are named, never counted

**Status:** Accepted · **Date:** 2026-12-23

## Context

Guardrail 2 said progress reporting counts what a learner has read, tried and touched. The database also
holds whether each quiz answer matched the lesson and whether each Lab choice matched the analysis. A
learner who wants to go back to what they missed has to remember it.

Showing it is a risk. A list of misses can become a score, a to-do list or a reason to feel behind.

## Decision

**`/record` may name what the learner has not matched yet, as links to try again.** The API sends the ids
in `ProgressResponse.worthAnotherLook`, derived at read time from the attempt rows. Nothing new is stored.

* An item is listed while no judged attempt at it has ever matched. One match removes it for good.
* Quiz: multiple-choice and numeric questions. A decision question has no answer to match.
* Lab: only a choice stored as `matched_expected = false`. NULL means nobody judged it, so it neither
  lists a spot nor clears one. A scenario chips cannot judge is never listed, whatever was stored before.
* At most three of each, quiz questions in reading order and Lab spots in level order. If there are more,
  the page says so without a number.
* With nothing to list there is no panel. An id with no page in this build is left out.
* It says whose reading an answer did not match. It does not say the learner was wrong.

These stay out: a count or a percentage, the number of tries, a badge in the navigation, a caution
colour, a reminder, a copy of the list on `/learn`, and any message that the list is empty or cleared.

## Options considered

**A. Go by the newest attempt only.** Rejected. A learner can match a question and then try the other
options to read their notes. Each try is stored, so curiosity would put a finished question back on the list.

**B. Leave the misses out.** Rejected. The guardrail is against ranking and rewarding, and a link to one
question does neither.

## Consequences

* A Lab spot whose later attempts are all unjudged stays listed. A changed analysis or an unpriced bet size
  can cause that.
* A miss answered again in the same sitting leaves the list, so the list is often short or absent.
* An older API does not send the field. The page reads that as nothing to show.
* Adding a count, a state for an empty list, or a second place that shows it needs a new record.
