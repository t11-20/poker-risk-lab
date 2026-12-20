# Contributing

`CLAUDE.md` explains the house style, the release gate and the safety rules. This file is the checklist
for a pull request.

## Shortening copy

`docs/COPY-STYLE.md` is the standard for reader-facing prose. `scripts/copy-budget/budgets.tsv` holds
one line per unit: the id, the word ceiling, and how many sentences may run past 25 words. Word slack
is the larger of 5 words and 5% of the measured words. Long-sentence slack is one sentence.

`pnpm run copy:budget` prints each unit's current counts. `pnpm run copy:budget --lower` lowers each
ceiling to the measured count, adds a line for a new unit, removes the line of a unit that is gone,
and prints every line it adds, lowers or removes. It never raises a ceiling. It refuses, and names the
units, when a unit is over its ceiling, or when it would add a line for a unit whose ceiling at the
merge base with `origin/main` was lower than its count. When that merge base cannot be read, it says
so on stderr and adds new lines without that check.

The test fails when the text grows past a ceiling, when a ceiling sits further above the text than
the slack, when a unit has no line, and when a line names a unit that is gone. It also fails when a
ceiling is higher than at the merge base with `origin/main` and `raises.tsv` has no line for it. The
test is reported as skipped, with the reason, when there is no `origin/main`, when HEAD is the merge
base (a push to `main`), or when the merge base has no readable `budgets.tsv`. CI checks out one
commit, so CI skips this comparison; it runs on a clone that has fetched `origin/main`.

To add a sentence to an existing page, write it and run `pnpm run copy:budget` to read the new count.
Set that unit's line in `budgets.tsv` to the count, and add a line to `scripts/copy-budget/raises.tsv`:
the unit id, the same word ceiling, the same long-sentence ceiling, and a reason of at least 20
characters. The test fails when a raise line does not equal its unit's ceiling, and `--lower` removes a
raise line once the ceiling falls below it.

A unit is one lesson, one quiz, one glossary entry, one scenario, one strategy profile, one trait,
one difficulty setting, one profile disclaimer, or one source file of page copy. Scenarios include
the content files and the six bundled Lab scenarios. Page copy is the TypeScript of
`apps/web/src/app`, `apps/web/src/components`, `apps/web/src/lib` and `packages/ui/src`.

In a page file the count reads:

- every JSX text node, with every entity decoded. Text in one element is joined across inline tags,
  and a `<br />`, an icon or a block element separates the words on either side;
- the value of `aria-label`, `aria-valuetext`, `aria-description`, `aria-roledescription`,
  `aria-placeholder`, `title`, `alt` and `placeholder`, and what a JSX child expression shows. These
  count single words too, read through a same-file binding, `+`, `&&`, `||`, `?:` and a property with
  a literal name;
- every other string, template literal and static part of a template that reads as prose, wherever it
  sits: a component prop, a template hole, a handler, a constant. Prose is two or more tokens
  separated by whitespace, one of them with a letter, that are not a CSS selector, a CSS value such as
  `px 0px`, or SVG path data.

Each string counts once, however many places show it. A single word that reaches the screen any other
way, such as `{ fold: 'Fold' }` read with a computed key, is not counted: it cannot be told apart from
an identifier. A string with no space, such as an identifier, a path or a URL, is never prose. An
entity that JSX does not define stops the count with an error.

The count skips comments; import and export specifiers and `import()`; directives such as
`'use client'`; the value of `className`, `class`, `id`, `href`, `src`, `key`, `role`, `type`, `name`,
`htmlFor`, `rel`, `target`, `method`, `style`, `content`, `data-*`, `aria-controls`, `aria-labelledby`,
`aria-describedby` and the rest of `NON_READER_ATTRIBUTES` in `scripts/copy-budget/extract.mjs`,
followed through a same-file binding; the argument of `throw`; the arguments of `console.*`,
`assert*` and the calls in `NON_READER_CALLS` (selectors, events, `fetch`, `matchMedia`, and the
name given to `setAttribute`); strings in type positions; object keys and `obj['key']`; and a string
compared with `===`, `!==`, `==`, `!=` or `in`, or used as a `case`.

A file with no reader-visible words is not a unit, so the first sentence added there needs a new line.
Legal pages are not measured (`app/terms`, `app/privacy`, `app/responsible-use`, and
`lib/legal-config.ts`). Generated Coach views and `packages/poker-ai/src/commentary.ts` are not
measured either.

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
