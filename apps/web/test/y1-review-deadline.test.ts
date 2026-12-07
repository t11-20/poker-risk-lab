/**
 * A hand review must be given longer than the server may spend building it, or a client abort turns a
 * slow review into "there is nothing at this address". Analyses run one at a time inside the route's
 * analysis budget, and the API cuts one still running when it ends (apps/api/test/review-budget-cap.test.ts).
 * What constrains the figures is
 *
 *     analysis budget + one Coach task + the network  <=  the client's deadline for this endpoint
 *
 * where the Coach task is margin rather than a bound, so the budget cannot grow into it unnoticed.
 * The API's REQUEST_TIMEOUT_MS bounds only receiving the request and plays no part. The API figures are
 * re-derived from `apps/api` source, so they move with it; one that cannot be located fails the test
 * rather than skipping.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXPENSIVE_READ_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from '../src/lib/api.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const WEB_SRC = resolve(HERE, '..', 'src');

const readRepo = (...parts: readonly string[]): string => readFileSync(join(REPO, ...parts), 'utf8');
const readWeb = (...parts: readonly string[]): string => readFileSync(join(WEB_SRC, ...parts), 'utf8');

/** An allowance, not a measurement, for the database reads before the analyses and the response. */
const NETWORK_ROOM_MS = 2_000;

/** Numeric separators are optional, so `8_000` and `8000` read alike. */
function asInteger(raw: string, what: string): number {
  const value = Number.parseInt(raw.replaceAll('_', ''), 10);
  assert.ok(
    Number.isSafeInteger(value) && value > 0,
    `${what} did not parse as a positive integer (got ${JSON.stringify(raw)}).`,
  );
  return value;
}

function constantIn(path: readonly string[], pattern: RegExp, what: string): number {
  const match = pattern.exec(readRepo(...path));
  assert.ok(
    match?.[1] !== undefined,
    `Could not find ${what} in ${path.join('/')}. This test holds the web client's hand-review ` +
      'deadline above it, so it must not guess: find where it is now stated and update the pattern here.',
  );
  return asInteger(match[1], what);
}

const reviewAnalysisBudgetMs = (): number =>
  constantIn(
    ['apps', 'api', 'src', 'review', 'build-review.ts'],
    /export const DEFAULT_ANALYSIS_BUDGET_MS = ([\d_]+);/u,
    'DEFAULT_ANALYSIS_BUDGET_MS',
  );

/** The shipped per-task Coach deadline, kept as margin above the analysis budget. */
const coachTimeoutMs = (): number =>
  constantIn(
    ['apps', 'api', 'src', 'config.ts'],
    /'COACH_TIMEOUT_MS',\s*\{[^}]*fallback:\s*([\d_]+)/u,
    'the COACH_TIMEOUT_MS fallback',
  );

describe('the hand-review deadline covers what the API may spend on it', () => {
  it('gives both review routes the named budget, not one derived from another setting', () => {
    const source = readRepo('apps', 'api', 'src', 'routes', 'hands.ts');
    const budgets = [...source.matchAll(/budgetMs:\s*([^,\n]+)/gu)].map((match) => match[1]?.trim());
    // The hand review and the Legends comparison share one client deadline.
    assert.ok(
      budgets.length >= 2,
      `Found ${budgets.length} \`budgetMs:\` in apps/api/src/routes/hands.ts; the hand review and the ` +
        'Legends comparison each pass one.',
    );
    for (const budget of budgets) {
      assert.equal(
        budget,
        'DEFAULT_ANALYSIS_BUDGET_MS',
        'Each review route must pass DEFAULT_ANALYSIS_BUDGET_MS, the figure this test holds under the ' +
          "web client's deadline. A budget derived from REQUEST_TIMEOUT_MS let a deployer who raised " +
          "that setting push the analysis past the client's abort.",
      );
    }
    // The name proves nothing unless it is the constant held below, not a local of the same name.
    assert.match(
      source,
      /import\s*\{[^}]*\bDEFAULT_ANALYSIS_BUDGET_MS\b(?!\s+as\b)[^}]*\}\s*from\s*'\.\.\/review\/build-review\.ts';/u,
      'apps/api/src/routes/hands.ts must import DEFAULT_ANALYSIS_BUDGET_MS from ../review/build-review.ts.',
    );
    assert.doesNotMatch(
      source,
      /\b(?:const|let|var)\s+DEFAULT_ANALYSIS_BUDGET_MS\b/u,
      'apps/api/src/routes/hands.ts declares its own DEFAULT_ANALYSIS_BUDGET_MS, which shadows the ' +
        'one this test holds under the client deadline.',
    );
  });

  it('is longer than the analysis budget, one Coach task and the network', () => {
    const budgetMs = reviewAnalysisBudgetMs();
    const coachMs = coachTimeoutMs();
    assert.ok(
      budgetMs + coachMs + NETWORK_ROOM_MS <= EXPENSIVE_READ_TIMEOUT_MS,
      `The web client gives GET /hands/:handId ${String(EXPENSIVE_READ_TIMEOUT_MS)} ms, but the route ` +
        `may spend ${String(budgetMs)} ms on analyses and needs about ${String(NETWORK_ROOM_MS)} ms to ` +
        `answer, and the deadline keeps one Coach task (${String(coachMs)} ms) beyond that as margin. ` +
        'A deadline below that aborts healthy work, and the abort is indistinguishable from an absent ' +
        'API — which is how a hand that exists came to render a 404.',
    );
  });

  it('is not the default deadline, which stays short for the reads that do not compute', () => {
    // A second deadline, not a longer default, so the shell's session read never waits 15 s.
    assert.ok(
      REQUEST_TIMEOUT_MS < EXPENSIVE_READ_TIMEOUT_MS,
      'The ordinary deadline should stay well below the one for endpoints that compute.',
    );
    assert.ok(
      REQUEST_TIMEOUT_MS <= 5_000,
      `The default deadline is ${String(REQUEST_TIMEOUT_MS)} ms. It exists to keep a server render ` +
        'from hanging on an API that accepts a connection and never answers; if it has grown to the ' +
        'point of being a substitute for the per-endpoint deadline, the shell is paying for it.',
    );
  });
});

describe('the review route actually uses that deadline', () => {
  it('passes it on the call that builds the hand review', () => {
    // The constant existing changes nothing on its own. This is the line that was missing.
    const page = readWeb('app', 'review', '[handId]', 'page.tsx');
    assert.match(
      page,
      /API_PATHS\.hand\(handId\)[\s\S]{0,200}timeoutMs:\s*EXPENSIVE_READ_TIMEOUT_MS/u,
      'apps/web/src/app/review/[handId]/page.tsx must give the hand-review call the ' +
        'EXPENSIVE_READ_TIMEOUT_MS deadline. Without it the call takes the four-second default, and ' +
        'the hands worth reviewing — the ones with several decisions in them — abort and render a 404.',
    );
  });
});
