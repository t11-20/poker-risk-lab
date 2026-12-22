# ADR 0015 — A Coach suggestion says what it stands on, and in one plain line

**Status:** Accepted · **Date:** 2026-12-23

## Context

Guardrail 3 lists the fields of `CoachSuggestion`, because the type is how the product avoids claiming
to be right. This record covers two additions to that type, so the list changes once for both.

The first comes from a gap in the units table. Before the flop, with players still to act, the table
gives every opponent a hand and counts none of the units they add later. First to act with 5 players
behind, it plays 0.9% of starting hands, which is aces and kings, and folds jacks. The arithmetic is
right on its assumptions. The assumptions do not fit a decision that most of the table has yet to join.

The second is that the panel opens with a paragraph of figures, and a new player has to find the
sentence that says what the reading means.

## Decision

**`basis?: 'units' | 'starting-guide'` says what the reading stands on.** Absent means `units`, which is
how a stored review or an older client reads. `readsFromStartingGuide()` is the one test for it.

A starting guide reading is a rule of thumb. It plays a hand that is more likely than not the strongest
among the opponents still in:

    (1 - p/R)^strong x (1 - p)^others >= 0.5

`p` is the share of starting hands at least as strong, from the app's own all-in ranking. `strong` counts
opponents with more than one big blind in, each taken to hold a hand from the live policy's range, `R`.
`others` counts the rest, each taken to hold any hand.

* It applies before the flop when the reader must pay to continue, can cover the price, nobody is all in,
  and either nobody has raised or somebody behind still owes units. Everywhere else the units table reads.
* Its confidence is always `low`, and the reason says it is a rule of thumb.
* It names no units figure as its worth, and no decision is scored against it. The table of priced
  actions stays on screen, with a line that says why it cannot settle the spot.
* It is opt-in through `LIVE_COACH_POLICY.preflopGuide`. The live table, the hand review and the chat bot
  ask for it. The Lab, the spot editor and `/legends/compare` do not, so their figures do not move.

**`plain` will be the suggestion in one plain line.** It is decided here and added by a later change, as a
required string. It is built where the reading is chosen, from the same fields, and it may say nothing the
reason and the figures do not support. The confidence stays beside it. The statement that this is one
reading stays under it. Assumptions and uncertainty stay open below it, never behind a toggle.

Until then, the guide's plain line is the start of its `reason`.

## Options considered

**A. Price the players behind as callers who add units.** Rejected. It still needs an answer for who calls
and how often. Pricing them all as certain callers makes weak suited hands look good and ace-ten look bad.

**B. Name no action before the flop.** Rejected. It is honest and silent on the hands a new player most
needs help with.

**C. A stated starting guide, left out of the score (chosen).** It gives ranges that widen as fewer
players remain, and it can be explained in one sentence.

## Consequences

* A hand folded before the flop often has no scored decision, and the review says so. The guide is a
  convention, and marking a reader down against a convention would claim more than it knows.
* All-in strength is not how well a hand plays. On the button the guide plays K8 offsuit and folds ten-nine
  suited. The panel states that limit. If it proves too crude, change the ranking, not the rule.
* `R` is wide for a player who raised, so against a raise the guide continues a little wider than a tighter
  read would.
* Any new reader of a suggestion must call `readsFromStartingGuide()` before it prints a worth or a gap.
  Reversing this record means removing the flag from the policy. The units reading is still built first.
* The bots do not read Coach reports, so their play does not depend on this record.
