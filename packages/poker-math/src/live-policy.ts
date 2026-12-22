/** The live Coach's policy, apart from `coach-view.ts` so the starting guide can read it without a load cycle. */

/** An opponent's range in either form the contract's `RANGE_PATTERN` accepts, not yet expanded. */
export type AssumedRange =
  | { readonly kind: 'topPercent'; readonly percent: number }
  | { readonly kind: 'notation'; readonly notation: string };

/** What the Coach assumes about a spot that the view cannot tell it, and how hard it samples. */
export interface CoachPolicy {
  /** The same range for every opponent: a per-seat read is information no view carries. */
  readonly range: AssumedRange;
  readonly samples: number;
  readonly seed: number;
  /** See `CoachInput.preflopGuide`. */
  readonly preflopGuide?: boolean;
}

/** The live Coach's assumptions in every client. The seed is `1`, the old `monteCarloEquity` default. */
export const LIVE_COACH_POLICY = {
  range: { kind: 'topPercent', percent: 40 },
  samples: 2_000,
  seed: 1,
  preflopGuide: true,
} as const satisfies CoachPolicy;
