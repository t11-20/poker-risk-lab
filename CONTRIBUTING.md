# Contributing

`CLAUDE.md` explains the house style, the release gate and the safety rules. This file is the checklist
for a pull request.

## Shortening copy

`docs/COPY-STYLE.md` is the standard for reader-facing prose. `scripts/copy-budget/budgets.tsv` holds
one line per unit: the id, the word ceiling, and how many sentences may run past 25 words. Word slack
is the larger of 5 words and 5% of the measured words. Long-sentence slack is one sentence.

`pnpm run copy:budget` prints each unit's current counts. `pnpm run copy:budget --lower` rewrites the
file, and only where a ceiling falls. It refuses, and names the units, when any unit is over its
ceiling. The test fails when the text grows past a ceiling, when a ceiling sits further above the
text than the slack, when a unit has no line, and when a line names a unit that is gone. When
`origin/main` is available, the test also fails if an existing ceiling rose since the merge base.
When that ref is missing, the test prints a skip that names why.

A unit is one lesson, one quiz, one glossary entry, one scenario, one strategy profile, one trait,
one difficulty setting, one profile disclaimer, or one source file of page copy. Scenarios include
the content files and the six bundled Lab scenarios. Page copy is the TypeScript of
`apps/web/src/app`, `apps/web/src/components`, `apps/web/src/lib` and `packages/ui/src`. The count is
every JSX text node, with entities decoded, plus a string a reader can see: a JSX expression, an
`aria-label`, `title`, `alt` or `placeholder`, and other prose in the file. Adjacent text in one
element is joined before sentences are split, including across inline tags and `'...' + '...'`.

The count skips comments, `className`, `class`, `id`, `href`, `src`, `data-*`, `key`, `role`, `type`
and other attributes assistive technology does not read, import and export specifiers, directives
such as `'use client'`, arguments of `throw`, `console.*` and `assert*`, type-position string
literals, SVG path data, object keys, and strings that are identifiers or paths. A file with no
reader-visible words is not a unit, so the first sentence added there needs a new line. Legal pages
are not measured (`app/terms`, `app/privacy`, `app/responsible-use`, and `lib/legal-config.ts`).
Generated Coach views and `packages/poker-ai/src/commentary.ts` are not measured either.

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
