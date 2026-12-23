# ADR 0015 — A Coach suggestion says what it stands on, and in one plain line

**Status:** Accepted · **Date:** 2026-12-23

## Context

Guardrail 3 lists the fields of `CoachSuggestion`, because the type is how the product avoids claiming
to be right. This record covers two additions to that type, so the list changes once for both.

The first comes from two gaps in the units table before the flop. It gives every opponent a hand and
counts none of the units they add later. First to act with 5 players behind, it plays 0.9% of starting
hands, which is aces and kings, and folds jacks. It also gives a player who bets the same range at any
size, so it calls a 1,000-unit all-in with ace-nine. The arithmetic is right on its assumptions. The
assumptions do not fit a decision that most of the table has yet to join, or a bet far above a normal raise.

The second is that the panel opens with a paragraph of figures, and a new player has to find the
sentence that says what the reading means.

## Decision

**`basis?: 'units' | 'starting-guide'` says what the reading stands on.** Absent means `units`, which is
how a stored review or an older client reads. `readsFromStartingGuide()` is the one test for it.

A starting guide reading is a rule of thumb. It plays a hand that is more likely than not the strongest
among the opponents still in:

    (1 - p/R)^strong x (1 - p)^others >= 0.5

`p` is the share of starting hands at least as strong, from the app's own all-in ranking. `strong` counts
opponents with more than one big blind in. `others` counts the rest, each taken to hold any hand. `R` is
what a strong opponent is taken to hold. It is the live policy's range, 40%, for a bet of up to 4 big
blinds, and shrinks in proportion above that, to no less than 5%. The bet is measured as what the reader
would have in after calling.

* The guide plays at least the top 1% of hands, so aces and kings are played against any bet.
* It raises when nobody has raised. Against a raise it raises again only when that chance is 0.9 or
  more, and otherwise calls.
* It reads before the flop whenever the reader must pay, with two exceptions that stay with the units
  table. One: the reader's call ends the betting and the bet is 4 big blinds or less. There the two
  readings assume the same range and the units table also counts the price. Two: the guide would fold
  and the call needs 15% of the pot or less. There the price decides. Both prices are compared as the
  panel prints them, to one decimal.
* When the reader's call ends the betting against one opponent and needs more than 15% and at most 25% of
  the pot, the guide plays every hand that opponent is taken to hold, and not only the top half of them.
  That range is the top `R` as the reason prints it, a whole percent. The extra hands call. A minimum
  re-raise over the reader's own raise always needs less than 25%, and a hand inside `R` has at least 30%
  of the pot against it.
* An opponent all in, or a call for the reader's whole stack, does not switch it off.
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

**D. Keep the units table wherever the reader's call ends the betting.** Rejected. It gives a player who
re-raised or moved all in the strongest 40%, and called a 1,000-unit all-in with ace-nine. Shrinking
that table's range with the bet was measured too: it removes the step at 4 big blinds, and still calls a
re-raise to 90 with 67.7% of hands.

**E. Send a cheap call that ends the betting to the units table.** Rejected on a measurement. The units
table gives the re-raiser the strongest 40%, so it read "raise" for 60 of the 128 hands it was handed in
24,000 simulated hands. The bots re-raised again, and the guide then folded 48 hands with more units in,
against 16 before.

**F. Lower the guide's bar to the price wherever the reader's call ends the betting.** Rejected. It has no
step above 4 big blinds, but it folds fours to a re-raise from 30 to 55 and moves seven accepted readings.

## Consequences

* A hand folded before the flop often has no scored decision, and the review says so. The guide is a
  convention, and marking a reader down against a convention would claim more than it knows.
* All-in strength is not how well a hand plays. On the button the guide plays K8 offsuit and folds ten-nine
  suited. The panel states that limit. If it proves too crude, change the ranking, not the rule.
* Against a bet above 4 big blinds the Coach is tight on purpose. With stacks under about 20 big blinds
  it folds hands a short-stack chart would call.
* Three steps exist and are pinned by tests: at a price of 15%; at 4 big blinds where the reader's call
  ends the betting; and at a price of 25% where it ends the betting against one opponent. In 24,000
  simulated hands against five bots, with a reader who followed the Coach, a call ended the betting above
  4 big blinds once in 22 hands, and in all but one case after the reader's own raise. The price was
  within a point of 25% once in 774 hands. The guide folded to such a bet once in 247 hands.
* With two or more opponents left the wider call does not apply. There the guide folded at a price of 15%
  to 25% once in 436 hands.
* Three short-stack spots are accepted and pinned: a reader all in for a big blind with a player behind,
  a big blind all in for exactly its blind behind a limper, and a big blind with one unit more than its
  blind.
* The ranking puts sevens above ace-king offsuit, so against a raise and a re-raise the guide can call
  with sevens and fold ace-king. Queens fold only to three or more large bets.
* Any new reader of a suggestion must call `readsFromStartingGuide()` before it prints a worth or a gap.
  Reversing this record means removing the flag from the policy. The units table is still built for every spot.
* The bots do not read Coach reports, so their play does not depend on this record.
