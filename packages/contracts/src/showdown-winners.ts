/** The parts of a settled `HandResult` the rule reads. Structural, so a scrubbed stored result fits it too. */
export interface SettledResult {
  readonly endedByFold: boolean;
  /** Set on a hand a restart closed; it never reached a showdown. */
  readonly abandoned?: boolean;
  readonly pots: readonly { readonly index: number; readonly eligibleSeats: readonly number[] }[];
  readonly awards: readonly { readonly potIndex: number; readonly seat: number }[];
}

/**
 * The seats that won at showdown, ascending. A pot with one eligible seat is chips nobody contested,
 * often the seat's own uncalled bet, so being paid from it is never a win.
 */
export function showdownWinners(result: SettledResult): readonly number[] {
  if (result.endedByFold || result.abandoned === true) return [];
  const contested = new Set(
    result.pots.filter((pot) => pot.eligibleSeats.length >= 2).map((pot) => pot.index),
  );
  const winners = new Set(
    result.awards.filter((award) => contested.has(award.potIndex)).map((award) => award.seat),
  );
  return [...winners].sort((a, b) => a - b);
}
