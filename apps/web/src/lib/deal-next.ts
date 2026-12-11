/**
 * The connection card and the decision band use the same eligibility for the first and later deals.
 */

export interface DealNextInput {
  readonly live: boolean;
  /** "Deal me in" is seating and dealing, and a second deal must not be sent beside it. */
  readonly dealingIn: boolean;
  readonly seated: boolean;
  readonly betweenHands: boolean;
  readonly outOfUnits: boolean;
}

/**
 * Without units, the reset notice gives the reader their next step.
 */
export function canDealNext(input: DealNextInput): boolean {
  return input.live && !input.dealingIn && input.seated && input.betweenHands && !input.outOfUnits;
}

/**
 * Between hands, or while another member deals a hand the reader was dealt out of (an invite-code room).
 * An all-in reader at 0 mid-hand is still in the hand, so `viewerSeat` keeps them from being told so.
 */
export function showsBustNotice(input: {
  readonly outOfUnits: boolean;
  readonly betweenHands: boolean;
  readonly viewerSeat: number | null | undefined;
}): boolean {
  return input.outOfUnits && (input.betweenHands || input.viewerSeat === null);
}
