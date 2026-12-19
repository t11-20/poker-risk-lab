# Contributing

`CLAUDE.md` explains the house style, the release gate and the safety rules. This file is the checklist
for a pull request.

## Shortening copy

`docs/COPY-STYLE.md` is the standard for reader-facing prose. `scripts/copy-budget/budgets.tsv` holds
one line per unit: the id, the word ceiling, and how many sentences may run past 25 words. Word slack
is the larger of 20 and 5% of the measured words. Long-sentence slack is the larger of 1 and 5%.

After you shorten a unit, set both ceilings to the new counts in the same change. The test fails when
the text grows past a ceiling, when a ceiling sits further above the text than the slack, when a unit
has no line, and when a line names a unit that is gone. Do not raise a ceiling.

A unit is one lesson, one quiz, one glossary entry, one scenario, one strategy profile, one trait,
one difficulty setting, one profile disclaimer, or one source file of page copy. Scenarios include
the content files and the six bundled Lab scenarios. Page copy is the quoted prose and the JSX text
in `apps/web/src/app`, `apps/web/src/components`, `apps/web/src/lib` and `packages/ui/src`. Comments
are skipped. A `${…}` expression is left out and the words around it are kept. A file with no such
prose is not a unit, so the first sentence added there needs a new line. The count is source text:
a sentence split across tags is counted as separate sentences. Legal pages are not measured
(`app/terms`, `app/privacy`, `app/responsible-use`, and `lib/legal-config.ts`). Generated Coach
views and `packages/poker-ai/src/commentary.ts` are not measured either.

## Before you push

Do these steps in order. Steps 1 to 3 are on your own computer and use no CI minutes.

1. Run the release gate: `pnpm run verify`. All its gates must pass.
2. Get a separate review of the diff. Use one of these:
   - the `/code-review` skill in Claude Code, at a level that runs locally (not `ultra`);
   - a new agent that did not write the code. Give it only the diff.
3. Fix each problem that the review finds. If you fix something, do steps 1 to 3 again.
4. Push once for each pass through these steps.

If `main` moves before you merge, merge `main` into the branch with a merge commit. Do not rebase a
branch you have pushed, and do not force-push. Then do steps 1 to 4 again.

## In the pull request

- Write that the local review ran.
- Write what the review found and what you changed. If it found nothing, write that.
- For each fix that changes code, name the test that fails on the old code.

## Merging

Merge only when all of these are true:

- The branch contains the latest `main`.
- All required CI checks pass.
- All review threads are resolved.
- The local review is clean.

Use `gh pr merge <number> --merge`. Do not delete the branch.
