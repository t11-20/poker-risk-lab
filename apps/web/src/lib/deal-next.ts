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

export interface BustMoment {
  readonly roomId: string | null;
  readonly handId: string | null;
  /** `showsBustNotice` for this render. */
  readonly busted: boolean;
}

/** How long the band's reset stays one mounted control: one bust and the receipt that answers it. */
export interface BustEpisode extends BustMoment {
  readonly serial: number;
  /** The reader was out of units during this episode, so the undealt sentence may still swap back. */
  readonly bustSeen: boolean;
}

/**
 * A new episode starts with a new room, a new bust, or a new hand once the bust has cleared. Neither the
 * restack that clears it nor a hand another member deals meanwhile starts one: a remount there drops the
 * reader's focus and the reset's receipt.
 */
export function nextBustEpisode(prev: BustEpisode | null, now: BustMoment): BustEpisode {
  if (
    prev === null ||
    now.roomId !== prev.roomId ||
    (now.busted && !prev.busted) ||
    (!now.busted && now.handId !== prev.handId)
  ) {
    return { ...now, serial: (prev?.serial ?? 0) + 1, bustSeen: now.busted };
  }
  if (now.handId === prev.handId && now.busted === prev.busted) return prev;
  return { ...prev, handId: now.handId, busted: now.busted };
}
