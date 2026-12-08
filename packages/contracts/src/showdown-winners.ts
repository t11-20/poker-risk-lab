/** The parts of a settled `HandResult` the rule reads, structural so a scrubbed stored result fits. */
export interface SettledResult {
  readonly pots: readonly { readonly index: number; readonly eligibleSeats: readonly number[] }[];
  readonly awards: readonly { readonly potIndex: number; readonly seat: number }[];
}

/**
 * The seats that won at showdown, ascending; an interrupted hand stores none. A pot with one eligible seat
 * (a fold-out's, a seat's own uncalled bet, a folded rival's chips) was contested by nobody.
 */
export function showdownWinners(result: SettledResult): readonly number[] {
  const contested = new Set(
    result.pots.filter((pot) => pot.eligibleSeats.length >= 2).map((pot) => pot.index),
  );
  const winners = new Set(
    result.awards.filter((award) => contested.has(award.potIndex)).map((award) => award.seat),
  );
  return [...winners].sort((a, b) => a - b);
}
