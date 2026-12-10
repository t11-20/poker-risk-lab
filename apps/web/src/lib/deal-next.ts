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
export function dealNextState(input: DealNextInput): { readonly disabled: false } | null {
  if (!input.live || input.dealingIn || !input.seated || !input.betweenHands || input.outOfUnits) return null;
  return { disabled: false };
}
