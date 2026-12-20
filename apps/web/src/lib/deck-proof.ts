/**
 * The reader's own check of a published deal: parse the reveal, bind it to THIS hand, then verify.
 *
 * `verifyDeckReveal` checks proofs against the root and context inside the payload, so a reveal of a
 * different deal verifies against itself (`test/deck-proof-binding.test.ts`). The binding to the
 * page's published root and context is checked here, in the browser, because trusting the server's
 * own check is what this screen exists to avoid. A failed binding hashes nothing.
 * `other-hand` and `mismatch` stay distinct. The first proves nothing either way, and the second is
 * the one result that should never happen.
 * A module so `node --test` drives it against the real engine. This is the one deliberate use of
 * the engine's hashing in the browser, a pure function over data already published.
 */

import type { HandReviewResponse } from '@prl/contracts';
import type { Card, DeckReveal, RevealVerification } from '@prl/poker-engine';
import { cardToString, parseCards, verifyDeckReveal } from '@prl/poker-engine';
import type { ChipTone } from '@prl/ui';

/** The review fields the binding reads. */
export interface PublicDealSource extends Pick<HandReviewResponse, 'buttonSeat'> {
  readonly hand: Pick<HandReviewResponse['hand'], 'board' | 'interrupted'>;
  readonly seats: readonly Pick<
    HandReviewResponse['seats'][number],
    'seat' | 'startingStack' | 'holeCards' | 'showedDown'
  >[];
}

/** What the page shows of a hand, as cards: every proved position must be one of these. */
export interface PublicDeal {
  /** Seats dealt in, ascending. The API records only the seats `startHand` dealt. */
  readonly dealtSeats: readonly number[];
  readonly board: readonly Card[];
  readonly shown: readonly { readonly seat: number; readonly cards: readonly Card[] }[];
  readonly interrupted: boolean;
  /** Null for a review from before it sent the button: then any rotation of the deal is accepted. */
  readonly buttonSeat: number | null;
}

function cardsOf(notation: readonly string[]): readonly Card[] | null {
  try {
    return parseCards(notation.join(' '));
  } catch {
    return null;
  }
}

/** A string when the page's own cards cannot be read, so the reveal is never bound to a guess. */
export function publicDealOf(source: PublicDealSource): PublicDeal | string {
  const board = cardsOf(source.hand.board);
  if (board === null) return 'the board here cannot be read';
  const button = source.buttonSeat;
  // `hands.button_seat` is CHECKed to 0-5, so any other value is a server fault, not an older response.
  if (button !== undefined && !(Number.isInteger(button) && button >= 0 && button <= 5)) {
    return 'the button here cannot be read';
  }
  const shown: { seat: number; cards: readonly Card[] }[] = [];
  for (const seat of source.seats) {
    if (!seat.showedDown) continue;
    const cards = seat.holeCards === null ? null : cardsOf(seat.holeCards);
    if (cards === null || cards.length !== 2)
      return `seat ${seat.seat + 1} showed down with no readable cards`;
    shown.push({ seat: seat.seat, cards });
  }
  const dealtSeats = source.seats
    .filter((seat) => seat.startingStack > 0)
    .map((seat) => seat.seat)
    .sort((a, b) => a - b);
  return {
    dealtSeats,
    board,
    shown,
    interrupted: source.hand.interrupted === true,
    buttonSeat: button ?? null,
  };
}

/**
 * What the page may say about which seat holds each shown hand. With no button every rotation of the
 * deal was accepted, so a hand could have been shown at the wrong seat and the page says that.
 */
export function seatClaim(deal: PublicDeal | string): string {
  if (typeof deal === 'string' || deal.shown.length === 0) return '';
  return deal.buttonSeat === null
    ? 'This review names no button, so a hand shown here could belong to another seat.'
    : 'Each hand sits where dealing from the button listed above put it.';
}

/** The button the hands were checked from. The replay draws no dealer chip on an empty chair. */
export function buttonFact(deal: PublicDeal | string): string | null {
  if (typeof deal === 'string' || deal.buttonSeat === null) return null;
  const empty = deal.dealtSeats.includes(deal.buttonSeat) ? '' : ' (nobody dealt in there)';
  return `seat ${deal.buttonSeat + 1}${empty}`;
}

/** What the browser has to say about a reveal. `pending` until the check has actually run. */
export type DeckProofCheck =
  | { readonly state: 'pending' }
  /** Nothing in the payload to work on. A parse failure, never a verification failure. */
  | { readonly state: 'unreadable'; readonly why: string }
  /** A well-formed reveal of a DIFFERENT commitment. Not verified, because verifying it proves nothing. */
  | { readonly state: 'not-this-hand'; readonly why: string; readonly reveal: DeckReveal }
  | { readonly state: 'checked'; readonly result: RevealVerification; readonly reveal: DeckReveal };

/** Each outcome has its own chip on screen. Two of them are errors, in different ways. */
export type DeckProofOutcome =
  | 'pending'
  | 'proved'
  | 'nothing-to-prove'
  | 'interrupted'
  | 'other-hand'
  | 'mismatch'
  | 'unreadable';

const HEX_32_BYTES = /^[0-9a-f]{64}$/;

/** Field by field, not a cast, so a malformed payload is a parse failure, never a verification failure. */
function readCommitment(
  value: unknown,
): { readonly commitment: DeckReveal['commitment'] } | { readonly why: string } {
  if (value === null || typeof value !== 'object') return { why: 'the reveal carries no commitment' };
  const algorithm: unknown = Reflect.get(value, 'algorithm');
  const version: unknown = Reflect.get(value, 'version');
  const root: unknown = Reflect.get(value, 'root');
  const context: unknown = Reflect.get(value, 'context');
  if (algorithm !== 'sha256') return { why: 'the reveal uses a hash this build cannot verify' };
  if (typeof version !== 'string' || version === '') return { why: 'the reveal has no version' };
  if (typeof root !== 'string' || !HEX_32_BYTES.test(root)) {
    return { why: 'the root is not a 32-byte hex hash' };
  }
  if (typeof context !== 'string' || context === '') return { why: 'the reveal names no hand' };
  // `verifyDeckReveal` refuses an unknown `version`. Deciding the scheme is not this module's job.
  return {
    commitment: {
      algorithm: 'sha256',
      version: version as DeckReveal['commitment']['version'],
      root,
      context,
    },
  };
}

function readProof(
  value: unknown,
): { readonly card: DeckReveal['cards'][number] } | { readonly why: string } {
  if (value === null || typeof value !== 'object') return { why: 'a proof is not an object' };
  const index: unknown = Reflect.get(value, 'index');
  const card: unknown = Reflect.get(value, 'card');
  const saltHex: unknown = Reflect.get(value, 'saltHex');
  const proof: unknown = Reflect.get(value, 'proof');
  if (typeof index !== 'number' || !Number.isInteger(index)) return { why: 'a proof has no position' };
  if (typeof card !== 'number' || !Number.isInteger(card)) return { why: 'a proof has no card' };
  if (typeof saltHex !== 'string') return { why: 'a proof has no salt' };
  if (!Array.isArray(proof)) return { why: 'a proof has no hashes' };
  const hashes: string[] = [];
  for (const hash of proof) {
    if (typeof hash !== 'string') return { why: 'a sibling hash is not a string' };
    hashes.push(hash);
  }
  return { card: { index, card, saltHex, proof: hashes } };
}

export function readReveal(value: unknown): { readonly reveal: DeckReveal } | { readonly why: string } {
  if (value === null || value === undefined) {
    return { why: 'this hand published no reveal' };
  }
  if (typeof value !== 'object') return { why: 'the reveal is not an object' };

  const commitment = readCommitment(Reflect.get(value, 'commitment'));
  if ('why' in commitment) return commitment;

  const rawCards: unknown = Reflect.get(value, 'cards');
  if (!Array.isArray(rawCards)) return { why: 'the reveal lists no positions' };

  const cards: DeckReveal['cards'][number][] = [];
  for (const entry of rawCards) {
    const proof = readProof(entry);
    if ('why' in proof) return proof;
    cards.push(proof.card);
  }

  return {
    reveal: {
      commitment: commitment.commitment,
      cards,
      complete: Reflect.get(value, 'complete') === true,
    },
  };
}

/**
 * Which half of the binding failed, or null when it holds. A wrong root is a different deck. A wrong
 * context (`room:hand-number:hand-id`, hashed into every leaf) is a different hand or room.
 */
function bindingFailure(reveal: DeckReveal, publishedRoot: string, publishedContext: string): string | null {
  if (publishedRoot === '') {
    return 'this page has no published Merkle root to check against';
  }
  const rootDiffers = reveal.commitment.root !== publishedRoot;
  const contextDiffers = reveal.commitment.context !== publishedContext;
  if (rootDiffers && contextDiffers) {
    return 'the reveal names another root, table and hand';
  }
  if (rootDiffers) return 'the reveal names another Merkle root';
  if (contextDiffers) return 'the reveal names another table and hand';
  return null;
}

/**
 * Deck positions for the shown hands: seat k of the deal order holds k and k + n. `orderFrom(button)`
 * starts at the first dealt seat past the button. With no button every rotation is tried, which a server
 * could use to move hands between seats.
 */
function shownPositions(deal: PublicDeal, proved: ReadonlyMap<number, Card>): readonly number[] | null {
  const n = deal.dealtSeats.length;
  const button = deal.buttonSeat;
  const past = button === null ? -1 : deal.dealtSeats.findIndex((seat) => seat > button);
  const rotations = button === null ? deal.dealtSeats.map((_seat, index) => index) : [Math.max(past, 0)];
  for (const rotation of rotations) {
    const positions: number[] = [];
    const fits = deal.shown.every(({ seat, cards }) => {
      const rank = deal.dealtSeats.indexOf(seat);
      if (rank < 0) return false;
      const first = (rank - rotation + n) % n;
      const pair = [proved.get(first), proved.get(first + n)];
      positions.push(first, first + n);
      return new Set(cards).size === 2 && cards.every((card) => pair.includes(card));
    });
    if (fits) return positions;
  }
  return null;
}

/** Why the proved cards are not the ones this hand shows, or null when they are, card for card. */
function dealFailure(reveal: DeckReveal, deal: PublicDeal): string | null {
  // Its deck was never revealed, which `outcomeOf` reports as `interrupted`.
  if (deal.interrupted && reveal.cards.length === 0) return null;
  const proved = new Map<number, Card>();
  for (const entry of reveal.cards) {
    if (proved.has(entry.index)) return `the reveal proves position ${entry.index} twice`;
    proved.set(entry.index, entry.card);
  }
  // Two hole cards a seat, then the board with no burn card (`advanceStreets`).
  const boardStart = 2 * deal.dealtSeats.length;
  const expected = new Set<number>();
  for (const [offset, card] of deal.board.entries()) {
    const position = boardStart + offset;
    expected.add(position);
    const got = proved.get(position);
    if (got === undefined) {
      return `board card ${cardToString(card)} at position ${position} is not proved`;
    }
    if (got !== card) {
      return `position ${position} proves ${cardToString(got)}, but the board shows ${cardToString(card)}`;
    }
  }
  if (deal.shown.length > 0) {
    const positions = shownPositions(deal, proved);
    if (positions === null) return 'a shown hand is not proved where the deal put it';
    for (const position of positions) expected.add(position);
  }
  for (const position of proved.keys()) {
    if (!expected.has(position)) return `position ${position} proves a card not shown`;
  }
  return null;
}

/**
 * Parse, bind, verify, then match the proved cards to the hand, in that order. The published root and
 * context are the page's own. A hash failure is reported first, so it keeps the engine's own reason.
 */
export function checkDeckProof(
  reveal: unknown,
  publishedRoot: string,
  publishedContext: string,
  deal: PublicDeal | string,
): DeckProofCheck {
  const parsed = readReveal(reveal);
  if ('why' in parsed) return { state: 'unreadable', why: parsed.why };
  const unbound = bindingFailure(parsed.reveal, publishedRoot, publishedContext);
  if (unbound !== null) return { state: 'not-this-hand', why: unbound, reveal: parsed.reveal };
  const result = verifyDeckReveal(parsed.reveal);
  if (!result.ok) return { state: 'checked', result, reveal: parsed.reveal };
  const misdealt = typeof deal === 'string' ? deal : dealFailure(parsed.reveal, deal);
  if (misdealt === null) return { state: 'checked', result, reveal: parsed.reveal };
  return {
    state: 'checked',
    result: { ok: false, reason: misdealt, verifiedIndices: [] },
    reveal: parsed.reveal,
  };
}

/**
 * An interrupted hand's empty reveal is not "nothing to prove": cards it dealt may be on screen, and
 * none can be proved because its deck was never revealed. Every other outcome outranks that one.
 */
export function outcomeOf(check: DeckProofCheck, interrupted: boolean): DeckProofOutcome {
  if (check.state === 'pending') return 'pending';
  if (check.state === 'unreadable') return 'unreadable';
  if (check.state === 'not-this-hand') return 'other-hand';
  if (!check.result.ok) return 'mismatch';
  if (check.result.verifiedIndices.length > 0) return 'proved';
  return interrupted ? 'interrupted' : 'nothing-to-prove';
}

/** The label is the state. See `Chip`, where a chip never conveys its meaning by colour. */
export const OUTCOME_CHIP: Readonly<
  Record<DeckProofOutcome, { readonly tone: ChipTone; readonly glyph: string; readonly label: string }>
> = {
  pending: { tone: 'neutral', glyph: '…', label: 'checking' },
  proved: { tone: 'favourable', glyph: '✓', label: 'proof holds' },
  'nothing-to-prove': { tone: 'favourable', glyph: '✓', label: 'nothing to prove' },
  // Caution like `unreadable`, so a different glyph.
  interrupted: { tone: 'caution', glyph: '‖', label: 'cannot be proved' },
  // `other-hand` and `mismatch` share a tone, so they must not share a glyph.
  'other-hand': { tone: 'adverse', glyph: '≠', label: 'different hand' },
  mismatch: { tone: 'adverse', glyph: '!', label: 'proof failed' },
  unreadable: { tone: 'caution', glyph: '?', label: 'no reveal' },
};
