/**
 * A second implementation of what the content teaches, written from the rules rather than from
 * `@prl/poker-engine` or `@prl/poker-math`. Hands are scored as the best of every five-card subset,
 * ranges are expanded from the notation by hand, and every closed form is restated from its
 * derivation, so a shared bug in the library cannot make both sides agree.
 */

export type OracleCard = number;

const RANK_CHARS = '23456789TJQKA';
const SUIT_CHARS = 'cdhs';

export const rankOf = (card: OracleCard): number => Math.floor(card / 4) + 2;
export const suitOf = (card: OracleCard): number => card % 4;

export function rankFromChar(char: string): number {
  const index = RANK_CHARS.indexOf(char.toUpperCase());
  if (index === -1) throw new Error(`oracle: "${char}" is not a rank`);
  return index + 2;
}

export const rankChar = (rank: number): string => RANK_CHARS[rank - 2] ?? '?';

export function cardText(card: OracleCard): string {
  return `${rankChar(rankOf(card))}${SUIT_CHARS[suitOf(card)] ?? '?'}`;
}

/** "AhKh", "Qh 7h 2c" or "10h,9d". A repeated card throws, because no deal can contain one. */
export function cardsOf(text: string): OracleCard[] {
  const out: OracleCard[] = [];
  for (const match of text.matchAll(/(10|[2-9TJQKA])([cdhs])|(\S)/gi)) {
    if (match[3] !== undefined) {
      if (match[3] === ',') continue;
      throw new Error(`oracle: cannot read "${text}" as cards`);
    }
    const rank = match[1] === '10' ? 10 : rankFromChar(match[1] ?? '');
    const suit = SUIT_CHARS.indexOf((match[2] ?? '').toLowerCase());
    const card = (rank - 2) * 4 + suit;
    if (out.includes(card)) throw new Error(`oracle: ${cardText(card)} appears twice in "${text}"`);
    out.push(card);
  }
  return out;
}

/** Categories, ordered as the rules order them. */
export const CATEGORY = {
  highCard: 0,
  pair: 1,
  twoPair: 2,
  trips: 3,
  straight: 4,
  flush: 5,
  fullHouse: 6,
  quads: 7,
  straightFlush: 8,
} as const;

const BASE = 15;

const sorted = new Int32Array(5);
const groupRank = new Int32Array(5);
const groupCount = new Int32Array(5);
const five = new Int32Array(5);

/**
 * Five cards, read the way a dealer reads them: sort the ranks, group equal ones, then look for a
 * run and a single suit. Buffers are reused because this runs millions of times per suite.
 */
function scoreFive(): number {
  for (let i = 0; i < 5; i += 1) {
    const rank = rankOf(five[i] ?? 0);
    let j = i;
    while (j > 0 && (sorted[j - 1] ?? 0) < rank) {
      sorted[j] = sorted[j - 1] ?? 0;
      j -= 1;
    }
    sorted[j] = rank;
  }
  const suit = suitOf(five[0] ?? 0);
  let flush = true;
  for (let i = 1; i < 5; i += 1) if (suitOf(five[i] ?? 0) !== suit) flush = false;

  let groups = 0;
  for (let i = 0; i < 5; i += 1) {
    const rank = sorted[i] ?? 0;
    if (groups > 0 && groupRank[groups - 1] === rank)
      groupCount[groups - 1] = (groupCount[groups - 1] ?? 0) + 1;
    else {
      groupRank[groups] = rank;
      groupCount[groups] = 1;
      groups += 1;
    }
  }
  // Larger groups first, then higher ranks; the ranks are already descending within equal counts.
  for (let i = 1; i < groups; i += 1) {
    const count = groupCount[i] ?? 0;
    const rank = groupRank[i] ?? 0;
    let j = i;
    while (j > 0 && (groupCount[j - 1] ?? 0) < count) {
      groupCount[j] = groupCount[j - 1] ?? 0;
      groupRank[j] = groupRank[j - 1] ?? 0;
      j -= 1;
    }
    groupCount[j] = count;
    groupRank[j] = rank;
  }

  let straightTop = 0;
  if (groups === 5) {
    if ((sorted[0] ?? 0) - (sorted[4] ?? 0) === 4) straightTop = sorted[0] ?? 0;
    else if (sorted[0] === 14 && sorted[1] === 5) straightTop = 5;
  }
  const top = groupCount[0] ?? 0;
  const second = groupCount[1] ?? 0;
  let category: number;
  let useGroups = true;
  if (straightTop > 0 && flush) category = CATEGORY.straightFlush;
  else if (top === 4) category = CATEGORY.quads;
  else if (top === 3 && second === 2) category = CATEGORY.fullHouse;
  else if (flush) [category, useGroups] = [CATEGORY.flush, false];
  else if (straightTop > 0) category = CATEGORY.straight;
  else if (top === 3) category = CATEGORY.trips;
  else if (top === 2 && second === 2) category = CATEGORY.twoPair;
  else if (top === 2) category = CATEGORY.pair;
  else [category, useGroups] = [CATEGORY.highCard, false];

  let score = category;
  if (straightTop > 0 && (category === CATEGORY.straight || category === CATEGORY.straightFlush)) {
    return score * BASE ** 5 + straightTop * BASE ** 4;
  }
  for (let i = 0; i < 5; i += 1) {
    const rank = useGroups ? (i < groups ? (groupRank[i] ?? 0) : 0) : (sorted[i] ?? 0);
    score = score * BASE + rank;
  }
  return score;
}

export const categoryOfScore = (score: number): number => Math.floor(score / BASE ** 5);

/** The best five of five to seven cards, by trying every subset that leaves out n - 5 of them. */
export function bestScore(cards: readonly OracleCard[]): number {
  const n = cards.length;
  if (n < 5 || n > 7) throw new Error(`oracle: ${n} cards cannot be scored`);
  const skips: (readonly number[])[] = n === 5 ? [[]] : n === 6 ? SKIP_ONE : SKIP_TWO;
  let best = -1;
  for (const skip of skips) {
    let k = 0;
    for (let i = 0; i < n; i += 1) if (!skip.includes(i)) five[k++] = cards[i] ?? 0;
    const score = scoreFive();
    if (score > best) best = score;
  }
  return best;
}

const SKIP_ONE = Array.from({ length: 6 }, (_, i) => [i]);
const SKIP_TWO = Array.from({ length: 7 }, (_, a) =>
  Array.from({ length: 6 - a }, (_, j) => [a, a + 1 + j]),
).flat();

export type Combo = readonly [OracleCard, OracleCard];

function combosOfPair(rank: number): Combo[] {
  const out: Combo[] = [];
  for (let s1 = 0; s1 < 4; s1 += 1) {
    for (let s2 = s1 + 1; s2 < 4; s2 += 1) out.push([(rank - 2) * 4 + s1, (rank - 2) * 4 + s2]);
  }
  return out;
}

function combosOfTwo(high: number, low: number, kind: 's' | 'o' | ''): Combo[] {
  const out: Combo[] = [];
  for (let s1 = 0; s1 < 4; s1 += 1) {
    for (let s2 = 0; s2 < 4; s2 += 1) {
      if (kind === 's' && s1 !== s2) continue;
      if (kind === 'o' && s1 === s2) continue;
      out.push([(high - 2) * 4 + s1, (low - 2) * 4 + s2]);
    }
  }
  return out;
}

interface HandClass {
  readonly high: number;
  readonly low: number;
  readonly kind: 's' | 'o' | '';
}

function readClass(token: string): HandClass {
  const match = /^([2-9TJQKA])([2-9TJQKA])([so]?)$/i.exec(token);
  if (match === null) throw new Error(`oracle: "${token}" is not a hand class`);
  const first = rankFromChar(match[1] ?? '');
  const second = rankFromChar(match[2] ?? '');
  const kind = (match[3] ?? '').toLowerCase() as HandClass['kind'];
  if (first === second && kind !== '')
    throw new Error(`oracle: a pair cannot be suited or offsuit: ${token}`);
  return { high: Math.max(first, second), low: Math.min(first, second), kind };
}

function classCombos(hand: HandClass): Combo[] {
  return hand.high === hand.low ? combosOfPair(hand.high) : combosOfTwo(hand.high, hand.low, hand.kind);
}

/** One notation token: a class, `TT+`, `A2s+`, `22-99` or `A2s-A9s`. Anything else throws. */
function expandToken(token: string): HandClass[] {
  const span = /^(\w+)-(\w+)$/.exec(token);
  if (span !== null) {
    const from = readClass(span[1] ?? '');
    const to = readClass(span[2] ?? '');
    if (from.high === from.low && to.high === to.low) {
      const [lo, hi] = [Math.min(from.high, to.high), Math.max(from.high, to.high)];
      return Array.from({ length: hi - lo + 1 }, (_, i) => ({
        high: lo + i,
        low: lo + i,
        kind: '' as const,
      }));
    }
    if (from.high !== to.high || from.kind !== to.kind) throw new Error(`oracle: cannot span "${token}"`);
    const [lo, hi] = [Math.min(from.low, to.low), Math.max(from.low, to.low)];
    return Array.from({ length: hi - lo + 1 }, (_, i) => ({ high: from.high, low: lo + i, kind: from.kind }));
  }
  if (token.endsWith('+')) {
    const base = readClass(token.slice(0, -1));
    if (base.high === base.low) {
      return Array.from({ length: 15 - base.high }, (_, i) => ({
        high: base.high + i,
        low: base.high + i,
        kind: '' as const,
      }));
    }
    return Array.from({ length: base.high - base.low }, (_, i) => ({
      high: base.high,
      low: base.low + i,
      kind: base.kind,
    }));
  }
  return [readClass(token)];
}

const comboKey = (combo: Combo): string => [...combo].sort((a, b) => a - b).join('.');

/** Every two-card combination the notation names that shares no card with `dead`, once each. */
export function expandRange(notation: string, dead: readonly OracleCard[]): Combo[] {
  const seen = new Set<string>();
  const out: Combo[] = [];
  for (const raw of notation.split(',')) {
    const token = raw.trim();
    if (token === '') continue;
    for (const hand of expandToken(token)) {
      for (const combo of classCombos(hand)) {
        if (dead.includes(combo[0]) || dead.includes(combo[1])) continue;
        const key = comboKey(combo);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(combo);
      }
    }
  }
  return out;
}

/** The hand-class token a combo belongs to, e.g. "T9s", "77", "AKo". */
export function classOfCombo(combo: Combo): string {
  const [r1, r2] = [rankOf(combo[0]), rankOf(combo[1])];
  if (r1 === r2) return `${rankChar(r1)}${rankChar(r2)}`;
  const [high, low] = r1 > r2 ? [r1, r2] : [r2, r1];
  return `${rankChar(high)}${rankChar(low)}${suitOf(combo[0]) === suitOf(combo[1]) ? 's' : 'o'}`;
}

function* subsets(pool: readonly OracleCard[], size: number, start = 0): Generator<OracleCard[]> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let index = start; index <= pool.length - size; index += 1) {
    for (const rest of subsets(pool, size - 1, index + 1)) yield [pool[index] ?? 0, ...rest];
  }
}

/**
 * Hero's share of the pot against a range, every runout dealt to five board cards, ties halved.
 * Each combo weighs the same, which is what "a range" means when no frequencies are stated.
 */
export function exactEquity(
  hero: readonly OracleCard[],
  board: readonly OracleCard[],
  range: readonly Combo[],
) {
  if (range.length === 0) throw new Error('oracle: an empty range has no equity');
  let share = 0;
  let deals = 0;
  for (const combo of range) {
    const dead = [...hero, ...board, combo[0], combo[1]];
    const pool: OracleCard[] = [];
    for (let card = 0; card < 52; card += 1) if (!dead.includes(card)) pool.push(card);
    let comboShare = 0;
    let comboDeals = 0;
    for (const runout of subsets(pool, 5 - board.length)) {
      const full = [...board, ...runout];
      const mine = bestScore([...hero, ...full]);
      const theirs = bestScore([combo[0], combo[1], ...full]);
      comboShare += mine > theirs ? 1 : mine === theirs ? 0.5 : 0;
      comboDeals += 1;
    }
    share += comboShare / comboDeals;
    deals += comboDeals;
  }
  return { equity: share / range.length, deals };
}

/**
 * Malmuth–Harville by listing every finishing order and multiplying the chance of each place. A stack
 * with no chips cannot finish ahead of one with chips, and stacks with none are equally likely in any order.
 */
export function icmShares(stacks: readonly number[], payouts: readonly number[]): number[] {
  const n = stacks.length;
  const value = Array.from({ length: n }, () => 0);
  const walk = (left: number[], place: number, chance: number): void => {
    if (left.length === 0 || place >= payouts.length) return;
    const total = left.reduce((sum, seat) => sum + (stacks[seat] ?? 0), 0);
    for (const seat of left) {
      const p = chance * (total > 0 ? (stacks[seat] ?? 0) / total : 1 / left.length);
      value[seat] = (value[seat] ?? 0) + p * (payouts[place] ?? 0);
      walk(
        left.filter((one) => one !== seat),
        place + 1,
        p,
      );
    }
  };
  walk(
    Array.from({ length: n }, (_, i) => i),
    0,
    1,
  );
  return value;
}

/** Standard normal CDF by Simpson's rule on the density, so no library approximation is shared. */
export function normalBelow(z: number): number {
  if (z === 0) return 0.5;
  const steps = 4000;
  const [from, to] = z < 0 ? [z, 0] : [0, z];
  const h = (to - from) / steps;
  const density = (x: number): number => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
  let sum = density(from) + density(to);
  for (let i = 1; i < steps; i += 1) sum += density(from + i * h) * (i % 2 === 0 ? 2 : 4);
  const area = (sum * h) / 3;
  return z < 0 ? 0.5 - area : 0.5 + area;
}

/** Results in big blinds after `hands`, from a per-100 rate: means add per block, variances add per block. */
export function sampleSpread(input: {
  winRateBbPer100: number;
  standardDeviationBbPer100: number;
  hands: number;
}) {
  const blocks = input.hands / 100;
  return {
    mean: input.winRateBbPer100 * blocks,
    deviation: input.standardDeviationBbPer100 * Math.sqrt(blocks),
  };
}

/** Infinite-horizon ruin for drifted Brownian motion: exp(-2 mu B / sigma^2), rates per 100 hands. */
export function ruinForever(input: {
  bankrollBb: number;
  winRateBbPer100: number;
  standardDeviationBbPer100: number;
}) {
  return Math.exp((-2 * input.winRateBbPer100 * input.bankrollBb) / input.standardDeviationBbPer100 ** 2);
}

/** Ruin within `hands`, the first-passage law for the same motion. Never above `ruinForever`. */
export function ruinWithin(
  input: { bankrollBb: number; winRateBbPer100: number; standardDeviationBbPer100: number },
  hands: number,
): number {
  const t = hands / 100;
  const mu = input.winRateBbPer100;
  const sigma = input.standardDeviationBbPer100;
  const b = input.bankrollBb;
  const root = sigma * Math.sqrt(t);
  return normalBelow((-b - mu * t) / root) + ruinForever(input) * normalBelow((-b + mu * t) / root);
}

export const WORD_NUMBERS: Readonly<Record<string, number>> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twice: 2,
  'twenty-five': 25,
  hundred: 100,
};
