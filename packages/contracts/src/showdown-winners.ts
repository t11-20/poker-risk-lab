/** The parts of a settled `HandResult` the rule reads, structural so a scrubbed stored result fits. */
export interface SettledResult {
  readonly pots: readonly { readonly index: number; readonly eligibleSeats: readonly number[] }[];
  readonly awards: readonly { readonly potIndex: number; readonly seat: number }[];
}

/**
 * The seats that won at showdown, ascending. A pot with one eligible seat was contested by nobody: every
 * pot of a fold-out, a seat's own uncalled bet, or a folded rival's chips. An interrupted hand stores none.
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
