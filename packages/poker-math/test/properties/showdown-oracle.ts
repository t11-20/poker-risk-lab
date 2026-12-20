import type { Card } from '@prl/poker-engine';

const DECK = Array.from({ length: 52 }, (_, card) => card);

export function stub(known: readonly Card[]): Card[] {
  return DECK.filter((card) => !known.includes(card));
}

/** xorshift32, so a failing case is reproducible from its seed alone. The seed must not be 0. */
export function seeded(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

export function shuffledDeck(seed: number): Card[] {
  const next = seeded(seed);
  const unseen = [...DECK];
  const dealt: Card[] = [];
  while (unseen.length > 0) {
    const [card] = unseen.splice(next() % unseen.length, 1);
    dealt.push(card as Card);
  }
  return dealt;
}

function* subsets(cards: readonly Card[], size: number, start = 0): Generator<Card[]> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let i = start; i <= cards.length - size; i += 1) {
    for (const tail of subsets(cards, size - 1, i + 1)) {
      yield [cards[i] as Card, ...tail];
    }
  }
}

function encode(category: number, kickers: readonly number[]): number {
  let score = category;
  for (let i = 0; i < 5; i += 1) score = score * 15 + (kickers[i] ?? 0);
  return score;
}

function fiveCardScore(cards: readonly Card[]): number {
  const counts = new Map<number, number>();
  for (const card of cards) {
    const rank = 2 + Math.floor(card / 4);
    counts.set(rank, (counts.get(rank) ?? 0) + 1);
  }
  const groups = [...counts].sort(([a, countA], [b, countB]) => countB - countA || b - a);
  const ranks = groups.map(([rank]) => rank);
  const [high = 0, , , , low = 0] = ranks;
  const flush = cards.every((card) => card % 4 === (cards[0] as Card) % 4);
  const straight = ranks.length === 5 && high - low === 4 ? high : ranks.join(',') === '14,5,4,3,2' ? 5 : 0;
  const pattern = groups.map(([, count]) => count).join('');
  if (flush && straight > 0) return encode(8, [straight]);
  if (pattern === '41') return encode(7, ranks);
  if (pattern === '32') return encode(6, ranks);
  if (flush) return encode(5, ranks);
  if (straight > 0) return encode(4, [straight]);
  if (pattern === '311') return encode(3, ranks);
  if (pattern === '221') return encode(2, ranks);
  if (pattern === '2111') return encode(1, ranks);
  return encode(0, ranks);
}

// The best of every five-card subset, by category then kickers. The engine scores seven cards in one pass.
export function showdownScore(cards: readonly Card[]): number {
  let best = -1;
  for (const five of subsets(cards, 5)) best = Math.max(best, fiveCardScore(five));
  return best;
}

export function showdownScores(board: readonly Card[], hands: readonly (readonly Card[])[]): number[] {
  return hands.map((hand) => showdownScore([...hand, ...board]));
}

/** Hero's hand on the board as it stands against each villain hand, by this file's own scorer. */
export function standingOnBoard(
  board: readonly Card[],
  hero: readonly Card[],
  villains: readonly (readonly Card[])[],
): 'ahead' | 'level' | 'behind' {
  const mine = showdownScore([...hero, ...board]);
  const theirs = villains.map((villain) => showdownScore([...villain, ...board]));
  const beaten = theirs.filter((score) => score < mine).length;
  const lost = theirs.filter((score) => score > mine).length;
  if (beaten > lost) return 'ahead';
  return lost > beaten ? 'behind' : 'level';
}

/** Ahead means beating more of the villain hands than beat hero. Equity plays no part. */
export function aheadOnBoard(
  board: readonly Card[],
  hero: readonly Card[],
  villains: readonly (readonly Card[])[],
): boolean {
  return standingOnBoard(board, hero, villains) === 'ahead';
}

/** Hero's share against each villain hand after each next card, and the outs those shares make. */
export interface NextCardTruth {
  readonly considered: number;
  readonly clean: number;
  readonly dirty: number;
  readonly ahead: boolean;
  readonly standing: 'ahead' | 'level' | 'behind';
  /** Hero's equity now and after each next card, by card id. */
  readonly now: number;
  readonly after: ReadonlyMap<Card, number>;
}

/**
 * Plays every run-out against every villain hand it leaves possible, with this file's scorer; 0.9 and
 * 0.5 bars, and a hand not ahead counts a card only if it raises equity. Only a single hand's cards are dead.
 */
export function nextCardTruth(
  board: readonly Card[],
  hero: readonly Card[],
  villains: readonly (readonly Card[])[],
): NextCardTruth {
  const single = villains.length === 1 ? (villains[0] as readonly Card[]) : [];
  const unseen = stub([...board, ...hero, ...single]);
  const played = new Map<number, number>();
  const share = (v: number, a: Card, b: Card | null): number => {
    // A turn and river in either order make the same board, so each pair is played once.
    const key = v * 4096 + (b === null ? a : Math.min(a, b) * 64 + Math.max(a, b));
    let found = played.get(key);
    if (found === undefined) {
      const cards = b === null ? [a] : [a, b];
      found = shares(showdownScores([...board, ...cards], [hero, villains[v] ?? []]), [0, 1])[0] as number;
      played.set(key, found);
    }
    return found;
  };
  const sums = new Map<Card, readonly [number, number]>();
  let sumNow = 0;
  let countNow = 0;
  for (const next of unseen) {
    let sum = 0;
    let count = 0;
    for (const [v, villain] of villains.entries()) {
      if (villain.includes(next)) continue;
      const rivers = board.length === 4 ? [null] : unseen.filter((r) => r !== next && !villain.includes(r));
      for (const river of rivers) {
        sum += share(v, next, river);
        count += 1;
      }
    }
    if (count === 0) continue;
    sums.set(next, [sum, count]);
    sumNow += sum;
    countNow += count;
  }
  const standing = standingOnBoard(board, hero, villains);
  let clean = 0;
  let dirty = 0;
  const after = new Map<Card, number>();
  for (const [card, [sum, count]] of sums) {
    const equity = sum / count;
    after.set(card, equity);
    // Cross-multiplied, as every sum is a multiple of a half, so a card that only holds equity is exact.
    if (standing !== 'ahead' && sum * countNow <= sumNow * count) continue;
    if (equity >= 0.9) clean += 1;
    else if (equity > 0.5) dirty += 1;
  }
  return {
    considered: sums.size,
    clean,
    dirty,
    ahead: standing === 'ahead',
    standing,
    now: sumNow / countNow,
    after,
  };
}

export function winners(scores: readonly number[]): number[] {
  const best = Math.max(...scores);
  return scores.flatMap((score, seat) => (score === best ? [seat] : []));
}

/** Each seat's share of a pot only `seats` contest, split evenly between that pot's best hands. */
export function shares(scores: readonly number[], seats: readonly number[]): number[] {
  const winningSeats = winners(seats.map((seat) => scores[seat] as number)).map((i) => seats[i]);
  return scores.map((_, seat) => (winningSeats.includes(seat) ? 1 / winningSeats.length : 0));
}

// Count disjoint draws: an out and a miss in either order, or two distinct outs.
export function hitChance(outs: number, unseen: number, draws: 1 | 2): number {
  if (draws === 1) return outs / unseen;
  return (2 * outs * (unseen - outs) + outs * (outs - 1)) / (unseen * (unseen - 1));
}

/** Win the pot at `equity`, lose the call otherwise: the textbook two-outcome form. */
export function callValue(pot: number, cost: number, equity: number): number {
  return equity * pot - (1 - equity) * cost;
}

/** A fold wins `pot`; a call grows it by `callerAdds` and is played out for `risk`. */
export function aggressionValue(
  pot: number,
  risk: number,
  callerAdds: number,
  fold: number,
  share: number,
): number {
  return fold * pot + (1 - fold) * callValue(pot + callerAdds, risk, share);
}
