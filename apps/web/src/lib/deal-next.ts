/**
 * The connection card and the decision band use the same eligibility for the first and later deals.
 */

import type { RoomMember, RoomSummary } from '@prl/contracts';

/**
 * Nobody else seated has units, so the server refuses a deal (`LiveTable.startHand`). `won` when every
 * other member is a bot, which is never topped up; a person at 0 can reset and sit back in.
 */
export type TableOver =
  | { readonly kind: 'won'; readonly opponents: readonly string[] }
  | { readonly kind: 'alone' };

export interface TableOverInput {
  readonly room: { readonly members: readonly RoomMember[]; readonly status: RoomSummary['status'] } | null;
  readonly userId: string | null;
  readonly seat: number | null;
  /** Mid-hand an all-in seat shows no units behind, and that hand still has to be played out. */
  readonly betweenHands: boolean;
}

export function tableOverOf(input: TableOverInput): TableOver | null {
  const { room, userId, seat, betweenHands } = input;
  if (room === null || userId === null || seat === null || !betweenHands) return null;
  // `betweenHands` is true from a welcome until the first state frame, while a hand may be in play.
  if (room.status === 'playing') return null;
  const others = room.members.filter((member) => member.userId !== userId);
  if (others.some((member) => member.seat !== null && member.stack > 0)) return null;
  if (others.length > 0 && others.every((member) => member.isBot)) {
    return { kind: 'won', opponents: others.map((member) => member.displayName) };
  }
  return { kind: 'alone' };
}

export interface DealNextInput {
  readonly live: boolean;
  /** "Deal me in" is seating and dealing, and a second deal must not be sent beside it. */
  readonly dealingIn: boolean;
  readonly seated: boolean;
  readonly betweenHands: boolean;
  readonly outOfUnits: boolean;
  /** Not null when nobody else has units, so the server would refuse the deal. */
  readonly tableOver: TableOver | null;
}

/**
 * Without units, the reset notice gives the reader their next step, and without an opponent with
 * units, `TableOverNotice` does.
 */
export function canDealNext(input: DealNextInput): boolean {
  return (
    input.live &&
    !input.dealingIn &&
    input.seated &&
    input.betweenHands &&
    !input.outOfUnits &&
    input.tableOver === null
  );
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
