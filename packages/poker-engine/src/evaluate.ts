/**
 * Hand evaluation. `evaluate()` takes 5, 6 or 7 cards and returns an integer score. Larger is
 * strictly better and equal scores are a chop.
 *
 *     bits 20..23   category  (0 high card .. 8 straight flush)
 *     bits 16..19   first  significant rank
 *     bits 12..15   second significant rank
 *     bits  8..11   third
 *     bits  4.. 7   fourth
 *     bits  0.. 3   fifth
 *
 * Ranks are in order of significance, so integer comparison covers kickers. Unused nibbles are zero.
 * Rank counts live in four 13-bit lanes (bit r of `atLeast3` means rank r appears three or more
 * times) instead of an array, which is faster and avoids `noUncheckedIndexedAccess` checks.
 */

import { type Card, NUM_RANKS, rankIndexOf, rankName, suitIndexOf } from './cards.ts';

export const HAND_CATEGORY = {
  highCard: 0,
  pair: 1,
  twoPair: 2,
  threeOfAKind: 3,
  straight: 4,
  flush: 5,
  fullHouse: 6,
  fourOfAKind: 7,
  straightFlush: 8,
} as const;

export type HandCategory = (typeof HAND_CATEGORY)[keyof typeof HAND_CATEGORY];

export const HAND_CATEGORY_NAMES = [
  'high card',
  'pair',
  'two pair',
  'three of a kind',
  'straight',
  'flush',
  'full house',
  'four of a kind',
  'straight flush',
] as const;

/** A packed hand score. Compare with `<`, `>`, `===`. */
export type HandScore = number;

const CATEGORY_SHIFT = 20;

export class HandEvaluationError extends Error {
  override readonly name = 'HandEvaluationError';
}

/** Set bits in a 13-bit rank mask (standard 32-bit SWAR popcount). */
export function popCount13(mask: number): number {
  let m = mask & 0x1fff;
  m = m - ((m >> 1) & 0x55555555);
  m = (m & 0x33333333) + ((m >> 2) & 0x33333333);
  m = (m + (m >> 4)) & 0x0f0f0f0f;
  return Math.imul(m, 0x01010101) >>> 24;
}

/** Index of the highest set bit, or -1 for an empty mask. */
export function highestRank(mask: number): number {
  if ((mask & 0x1fff) === 0) return -1;
  return 31 - Math.clz32(mask & 0x1fff);
}

/**
 * Top rank of the best straight in `mask`, or -1. The wheel reports 3 (the five), so it ranks below
 * a 6-high straight (4).
 */
export function straightHigh(mask: number): number {
  const m = mask & 0x1fff;
  for (let high = NUM_RANKS - 1; high >= 4; high--) {
    const window = 0b11111 << (high - 4);
    if ((m & window) === window) return high;
  }
  // Wheel: ace (bit 12) plus 2,3,4,5 (bits 0..3).
  const wheel = (1 << 12) | 0b1111;
  if ((m & wheel) === wheel) return 3;
  return -1;
}

/**
 * `popCount13` and `straightHigh` for every 13-bit mask, built from those functions, so `score()` reads
 * one entry where they would loop. 16 KB.
 */
const RANK_MASKS = 1 << NUM_RANKS;
const POP_COUNT = new Uint8Array(RANK_MASKS);
const STRAIGHT_HIGH = new Int8Array(RANK_MASKS);
for (let mask = 0; mask < RANK_MASKS; mask++) {
  POP_COUNT[mask] = popCount13(mask);
  STRAIGHT_HIGH[mask] = straightHigh(mask);
}

/** Packs up to five rank nibbles, most significant first. */
function pack(category: HandCategory, r1: number, r2 = 0, r3 = 0, r4 = 0, r5 = 0): HandScore {
  return (
    (category << CATEGORY_SHIFT) |
    ((r1 & 0xf) << 16) |
    ((r2 & 0xf) << 12) |
    ((r3 & 0xf) << 8) |
    ((r4 & 0xf) << 4) |
    (r5 & 0xf)
  );
}

/**
 * ORs the `count` highest ranks in `mask` into `score`, starting at nibble `from` (0 is the most
 * significant). Builds no array, because this runs once per evaluation in every equity loop.
 */
function packTop(score: HandScore, mask: number, count: number, from: number): HandScore {
  let packed = score;
  let remaining = mask & 0x1fff;
  for (let nibble = from; nibble < from + count && remaining !== 0; nibble++) {
    const top = 31 - Math.clz32(remaining);
    packed |= top << (16 - 4 * nibble);
    remaining &= ~(1 << top);
  }
  return packed;
}

/**
 * Evaluates the best five-card hand in `cards`.
 *
 * @param cards 5, 6 or 7 distinct cards. Not checked for duplicates, because this runs in the Monte
 *   Carlo inner loop. `assertDistinctCards` checks at the engine boundary.
 */
export function evaluate(cards: readonly Card[]): HandScore {
  if (cards.length < 5 || cards.length > 7) {
    throw new HandEvaluationError(`evaluate() needs 5 to 7 cards, received ${cards.length}`);
  }
  const lanes = new HandLanes();
  for (const card of cards) lanes.add(card);
  return lanes.score();
}

/**
 * The rank-count and suit lanes of a hand under construction, so an enumeration that shares cards
 * between hands adds each card once instead of re-reading every hand. `score()` is `evaluate()`'s
 * answer for the same cards in any order, and needs 5 to 7 of them, unchecked.
 */
export class HandLanes {
  /** Bit r of `atLeastN` is set when rank r appears at least N times. */
  atLeast1 = 0;
  atLeast2 = 0;
  atLeast3 = 0;
  atLeast4 = 0;
  suitC = 0;
  suitD = 0;
  suitH = 0;
  suitS = 0;

  copyFrom(other: HandLanes): void {
    this.atLeast1 = other.atLeast1;
    this.atLeast2 = other.atLeast2;
    this.atLeast3 = other.atLeast3;
    this.atLeast4 = other.atLeast4;
    this.suitC = other.suitC;
    this.suitD = other.suitD;
    this.suitH = other.suitH;
    this.suitS = other.suitS;
  }

  add(card: Card): void {
    const bit = 1 << rankIndexOf(card);
    // Promote from the top lane down.
    this.atLeast4 |= this.atLeast3 & bit;
    this.atLeast3 |= this.atLeast2 & bit;
    this.atLeast2 |= this.atLeast1 & bit;
    this.atLeast1 |= bit;
    switch (suitIndexOf(card)) {
      case 0:
        this.suitC |= bit;
        break;
      case 1:
        this.suitD |= bit;
        break;
      case 2:
        this.suitH |= bit;
        break;
      default:
        this.suitS |= bit;
        break;
    }
  }

  score(): HandScore {
    const { atLeast1, atLeast2, atLeast3, atLeast4, suitC, suitD, suitH, suitS } = this;
    let flushMask = 0;
    if ((POP_COUNT[suitC] ?? 0) >= 5) flushMask = suitC;
    else if ((POP_COUNT[suitD] ?? 0) >= 5) flushMask = suitD;
    else if ((POP_COUNT[suitH] ?? 0) >= 5) flushMask = suitH;
    else if ((POP_COUNT[suitS] ?? 0) >= 5) flushMask = suitS;

    if (flushMask !== 0) {
      const sfHigh = STRAIGHT_HIGH[flushMask] ?? -1;
      if (sfHigh >= 0) return pack(HAND_CATEGORY.straightFlush, sfHigh);
    }

    if (atLeast4 !== 0) {
      const quad = highestRank(atLeast4);
      const kicker = highestRank(atLeast1 & ~(1 << quad));
      return pack(HAND_CATEGORY.fourOfAKind, quad, kicker < 0 ? 0 : kicker);
    }

    // Seven cards can hold two trips. The lower one then plays as the pair.
    const trips = atLeast3;
    if (trips !== 0) {
      const topTrip = highestRank(trips);
      const pairCandidates = atLeast2 & ~(1 << topTrip) & 0x1fff;
      if (pairCandidates !== 0) {
        const pair = highestRank(pairCandidates);
        return pack(HAND_CATEGORY.fullHouse, topTrip, pair);
      }
    }

    if (flushMask !== 0) return packTop(pack(HAND_CATEGORY.flush, 0), flushMask, 5, 0);

    const sHigh = STRAIGHT_HIGH[atLeast1] ?? -1;
    if (sHigh >= 0) return pack(HAND_CATEGORY.straight, sHigh);

    if (trips !== 0) {
      const trip = highestRank(trips);
      return packTop(pack(HAND_CATEGORY.threeOfAKind, trip), atLeast1 & ~(1 << trip), 2, 1);
    }

    const pairs = atLeast2 & 0x1fff;
    const pairCount = POP_COUNT[pairs] ?? 0;
    if (pairCount >= 2) {
      const high = highestRank(pairs);
      const low = highestRank(pairs & ~(1 << high));
      const kickers = atLeast1 & ~(1 << high) & ~(1 << low);
      return packTop(pack(HAND_CATEGORY.twoPair, high, low), kickers, 1, 2);
    }

    if (pairCount === 1) {
      const pair = highestRank(pairs);
      return packTop(pack(HAND_CATEGORY.pair, pair), atLeast1 & ~(1 << pair), 3, 1);
    }

    return packTop(pack(HAND_CATEGORY.highCard, 0), atLeast1, 5, 0);
  }
}

export function categoryOf(score: HandScore): HandCategory {
  return ((score >> CATEGORY_SHIFT) & 0xf) as HandCategory;
}

export function categoryName(score: HandScore): string {
  const name = HAND_CATEGORY_NAMES[categoryOf(score)];
  if (name === undefined) throw new HandEvaluationError(`unknown hand category in score ${score}`);
  return name;
}

/** The five significant rank nibbles, most significant first. */
export function significantRanks(score: HandScore): number[] {
  return [(score >> 16) & 0xf, (score >> 12) & 0xf, (score >> 8) & 0xf, (score >> 4) & 0xf, score & 0xf];
}

/** A spoken description, e.g. "flush, ace high" or "two pair, kings and threes". */
export function describeScore(score: HandScore): string {
  return describeToDepth(score, 0);
}

/**
 * Describes `score` among other hands shown with it. Where one shares its description but not its
 * score, every significant rank up to the one that splits them is named, so the text says why one beat
 * the other; an equal score adds nothing, so a chop never reads as a win.
 */
export function describeAmong(score: HandScore, shown: readonly HandScore[]): string {
  const mine = significantRanks(score);
  let depth = 0;
  for (const other of shown) {
    if (other === score || categoryOf(other) !== categoryOf(score)) continue;
    const theirs = significantRanks(other);
    depth = Math.max(depth, mine.findIndex((rank, index) => rank !== theirs[index]) + 1);
  }
  return describeToDepth(score, depth);
}

function describeToDepth(score: HandScore, depth: number): string {
  const category = categoryOf(score);
  const ranks = significantRanks(score);
  const [r1 = 0, r2 = 0] = ranks;
  const kickers = (from: number, count: number): string => {
    const named = ranks.slice(from, from + count).map((rank) => rankName(rank));
    return `${named.join(' ')} kicker${named.length === 1 ? '' : 's'}`;
  };
  switch (category) {
    case HAND_CATEGORY.straightFlush:
      return r1 === 12 ? 'royal flush' : `straight flush, ${rankName(r1)} high`;
    case HAND_CATEGORY.fourOfAKind:
      return `four of a kind, ${rankName(r1, true)}${depth > 1 ? `, ${kickers(1, 1)}` : ''}`;
    case HAND_CATEGORY.fullHouse:
      return `full house, ${rankName(r1, true)} full of ${rankName(r2, true)}`;
    case HAND_CATEGORY.flush: {
      const named = ranks.slice(0, Math.max(depth, 1)).map((rank) => rankName(rank));
      return `flush, ${named.join('-')} high`;
    }
    case HAND_CATEGORY.straight:
      return r1 === 3 ? 'straight, five high (the wheel)' : `straight, ${rankName(r1)} high`;
    case HAND_CATEGORY.threeOfAKind:
      return `three of a kind, ${rankName(r1, true)}${depth > 1 ? `, ${kickers(1, depth - 1)}` : ''}`;
    case HAND_CATEGORY.twoPair:
      return `two pair, ${rankName(r1, true)} and ${rankName(r2, true)}${depth > 2 ? `, ${kickers(2, 1)}` : ''}`;
    case HAND_CATEGORY.pair:
      return `pair of ${rankName(r1, true)}, ${kickers(1, Math.max(depth - 1, 1))}`;
    default:
      return `high card ${rankName(r1)}, ${kickers(1, Math.max(depth - 1, 2))}`;
  }
}

/** -1 if `a` loses, 0 on a chop, 1 if `a` wins. */
export function compareHands(a: HandScore, b: HandScore): -1 | 0 | 1 {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
