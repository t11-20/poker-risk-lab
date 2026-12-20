/** The `/checks` page's four claims, each with what settles it. Figures from `docs/VERIFICATION.md`. */

export const CHECKS_PATH = '/checks';

export interface ProofEntry {
  readonly claim: string;
  readonly detail: string;
  /** A claim nobody can check is an assertion. */
  readonly check: string;
}

export const PROOF: readonly ProofEntry[] = [
  {
    claim: 'Every seven-card hand, enumerated',
    detail:
      'All 133,784,560 seven-card hands are sorted into their nine categories. The counts match figures published independently, long before this code existed, so the check is not circular. A single misclassified hand would move at least two counts.',
    check: 'pnpm run test:exhaustive',
  },
  {
    claim: 'Ordering checked, not just classification',
    detail:
      'The right category does not prove the side cards are ranked correctly. So 200,000 random pairs of hands are ranked against an independent reference evaluator. Another 20,000 seven-card hands are checked by trying all 21 five-card hands in each. Zero disagreements.',
    check: 'pnpm run test:unit',
  },
  {
    claim: 'Teaching claims checked against the maths',
    detail:
      'All 36 scenarios carry qualitative claims — 74 of them — such as “calling beats folding here”. A person writes each one, and the maths must confirm it. A scenario whose claim stops being true fails the build.',
    check: 'pnpm --filter @prl/content test',
  },
  {
    claim: 'Nothing is looked up in an odds table',
    detail:
      'No figure here is read from a stored odds table. Every chance of winning, out, price and expected value is computed from the actual deck when you ask. Each one shows the assumptions it was computed under. It also shows its method: every deal counted exactly, or random deals with a margin of error. The single exception is a bundled copy of the same worked example, shown when the calculator cannot be reached. It can be stale, and the page you are on says so at the top when that happens.',
    check: 'docs/THREAT-MODEL.md',
  },
];
