/**
 * What each seat's plate says once a hand has settled. "Won" comes only from pot awards, because a seat
 * that won a 600 side pot after putting in 600 has a net of 0; a net alone is worded as a net.
 */

import { unmatchedPartOf } from '@prl/contracts';
import { formatChips } from './format.ts';
import type { PlayerView, PotLayer } from './view-types.ts';

export type SeatResult =
  /** The contested chips this seat took from the pots. */
  | { readonly kind: 'won'; readonly amount: number }
  /** A net loss, for a seat that took nothing, or any seat when only nets are known. */
  | { readonly kind: 'lost'; readonly amount: number }
  /** A net gain, when only nets are known. */
  | { readonly kind: 'gained'; readonly amount: number }
  | { readonly kind: 'even' };

export type SeatResults = Readonly<Record<number, SeatResult>>;

type HandResult = NonNullable<PlayerView['result']>;

export interface SettledPots {
  readonly pots: readonly PotLayer[];
  readonly awards: readonly Pick<HandResult['awards'][number], 'potIndex' | 'seat' | 'amount'>[];
  readonly netBySeat: Readonly<Record<number, number>>;
}

/**
 * Awards less each pot's unmatched part, which went back to the seat that bet it and was never
 * contested: the same split the hand-end narration makes, so the plate and the note agree.
 */
export function seatResultsFromPots(result: SettledPots): SeatResults {
  const unmatched = new Map(result.pots.map((pot) => [pot.index, unmatchedPartOf(pot, result.pots)]));
  const won = new Map<number, number>();
  for (const award of result.awards) {
    const contested = award.amount - Math.min(award.amount, unmatched.get(award.potIndex) ?? 0);
    if (contested > 0) won.set(award.seat, (won.get(award.seat) ?? 0) + contested);
  }
  const results: Record<number, SeatResult> = {};
  for (const [seat, amount] of won) results[seat] = { kind: 'won', amount };
  for (const [key, net] of Object.entries(result.netBySeat)) {
    const seat = Number(key);
    if (!won.has(seat) && net < 0) results[seat] = { kind: 'lost', amount: -net };
  }
  return results;
}

/** For a record that keeps only each seat's net change, such as a replay's. */
export function seatResultsFromNets(netBySeat: Readonly<Record<number, number>>): SeatResults {
  const results: Record<number, SeatResult> = {};
  for (const [key, net] of Object.entries(netBySeat)) {
    if (net > 0) results[Number(key)] = { kind: 'gained', amount: net };
    else if (net < 0) results[Number(key)] = { kind: 'lost', amount: -net };
    else results[Number(key)] = { kind: 'even' };
  }
  return results;
}

/** A net in the words of the web app's `netWord`, so a replay's plates and its header agree. */
export function seatResultText(result: SeatResult): string {
  if (result.kind === 'even') return 'broke even';
  return `${result.kind} ${formatChips(result.amount)}`;
}
