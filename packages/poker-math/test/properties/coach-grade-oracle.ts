/**
 * Second implementations for the Coach and its grader, written from the rules a player would state:
 * what the bar offers, which rows a verdict reads, and who is paid which chips at showdown. Nothing
 * here imports the Coach, the grader or the sizing helpers, so a defect in them cannot agree with itself.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { parseCards } from '@prl/poker-engine';
import { showdownScore } from './showdown-oracle.ts';

/** The text with no thousands commas, so a `\d+` in a check reads the whole figure and not its last group. */
export function ungrouped(text: string): string {
  return text.replace(/(?<=\d),(?=\d{3})/gu, '');
}

/** mulberry32: small, seedable and stable across Node versions, so a failing seed replays exactly. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function intBetween(random: () => number, low: number, high: number): number {
  return low + Math.floor(random() * (high - low + 1));
}

export function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error('pick from an empty list');
  return item;
}

export interface ScenarioSeat {
  readonly seat: number;
  readonly stack: number;
  readonly isHero?: boolean;
  readonly folded?: boolean;
  readonly holeCards?: string;
}

export interface ScenarioData {
  readonly id: string;
  readonly street: 'preflop' | 'flop' | 'turn' | 'river';
  readonly bigBlind: number;
  readonly potBeforeStreet: number;
  readonly committedThisStreet?: Readonly<Record<string, number>>;
  readonly toCall: number;
  readonly seats: readonly ScenarioSeat[];
  readonly board: string;
  readonly opponentRange:
    | { readonly kind: 'exact'; readonly cards: string }
    | { readonly kind: 'notation'; readonly notation: string }
    | { readonly kind: 'topPercent'; readonly percent: number };
  readonly actionsSetAside?: readonly string[];
  readonly beyondTheCount?: { readonly actions: readonly string[]; readonly reason: string };
  readonly wholeRangeContinues?: boolean;
  readonly assumedFoldEquity?: number;
}

const SCENARIO_DIRECTORY = new URL('../../../content/data/scenarios/', import.meta.url);

/** Every bundled scenario, read off disk because `@prl/content` depends on this package, not the reverse. */
export function bundledScenarios(): readonly ScenarioData[] {
  const files = readdirSync(SCENARIO_DIRECTORY).filter((name) => name.endsWith('.json'));
  if (files.length === 0) throw new Error(`no scenario files under ${SCENARIO_DIRECTORY.pathname}`);
  return files.flatMap((name) => {
    const parsed: unknown = JSON.parse(readFileSync(new URL(name, SCENARIO_DIRECTORY), 'utf8'));
    if (!Array.isArray(parsed)) throw new Error(`${name} is not an array of scenarios`);
    return parsed as ScenarioData[];
  });
}

/** One street as the table holds it: hero's chips, each opponent still dealt in, and the pot hero can win. */
export interface Ledger {
  readonly heroCommitted: number;
  readonly heroStack: number;
  readonly toCall: number;
  readonly bigBlind: number;
  /** Chips hero can win before acting; sizes are fractions of this plus the call. */
  readonly winnablePot: number;
  readonly opponents: readonly { readonly committed: number; readonly behind: number }[];
}

export function ledgerOf(scenario: ScenarioData): Ledger {
  const hero = scenario.seats.find((seat) => seat.isHero === true);
  if (hero === undefined) throw new Error(`${scenario.id} has no hero`);
  const street = scenario.committedThisStreet ?? {};
  const committed = (seat: number) => street[String(seat)] ?? 0;
  const opponents = scenario.seats
    .filter((seat) => seat.isHero !== true && seat.folded !== true)
    .map((seat) => ({ committed: committed(seat.seat), behind: seat.stack }));
  const heroCommitted = committed(hero.seat);
  const level = Math.max(heroCommitted, ...opponents.map((opponent) => opponent.committed));
  // A scenario states `toCall` and the ledger separately; a disagreement means the domain is misread.
  if (heroCommitted + scenario.toCall !== level) {
    throw new Error(`${scenario.id}: toCall ${scenario.toCall} does not reach the bet level ${level}`);
  }
  const pot = scenario.potBeforeStreet + Object.values(street).reduce((sum, chips) => sum + chips, 0);
  const cap = heroCommitted + Math.min(scenario.toCall, hero.stack);
  const outOfReach = opponents.reduce((sum, opponent) => sum + Math.max(0, opponent.committed - cap), 0);
  return {
    heroCommitted,
    heroStack: hero.stack,
    toCall: scenario.toCall,
    bigBlind: scenario.bigBlind,
    winnablePot: pot - outOfReach,
    opponents,
  };
}

/** The bar's presets as exact fractions of the pot after the call. */
const PRESET_FRACTIONS: readonly (readonly [number, number])[] = [
  [1, 3],
  [1, 2],
  [2, 3],
  [1, 1],
];

/** `numerator / denominator × value` to the nearest chip, halves up, in integers so no float can drift. */
function nearestChip(numerator: number, denominator: number, value: number): number {
  return Math.floor((2 * numerator * value + denominator) / (2 * denominator));
}

export interface Offer {
  readonly kinds: readonly string[];
  readonly aggression: 'bet' | 'raise' | null;
  /** Street totals the bar's buttons send, ascending. Empty when no bet or raise is offered. */
  readonly sizes: readonly number[];
  /** True when an opponent can put chips in above the bet, so a raise is more than a call. */
  readonly answerable: boolean;
  readonly callTo: number | null;
}

/**
 * The bar as a player reads it: fold, check or call, and a bet or raise when hero can put in more
 * than the bet and someone has chips to answer with. The floor is the bet plus the larger of the bet
 * faced and a big blind; the presets are fractions of the pot after the call, rounded to a chip.
 */
export function offerFor(ledger: Ledger): Offer {
  const level = ledger.heroCommitted + ledger.toCall;
  const ceiling = ledger.heroCommitted + ledger.heroStack;
  const kinds = ['fold', ledger.toCall === 0 ? 'check' : 'call'];
  const callTo =
    ledger.toCall === 0 ? null : ledger.heroCommitted + Math.min(ledger.toCall, ledger.heroStack);
  const someoneHasChips = ledger.opponents.some((opponent) => opponent.behind > 0);
  const answerable = ledger.opponents.some((opponent) => opponent.committed + opponent.behind > level);
  if (!someoneHasChips || ceiling <= level) return { kinds, aggression: null, sizes: [], answerable, callTo };
  const aggression = level === 0 ? 'bet' : 'raise';
  const floor = Math.min(level + Math.max(ledger.toCall, ledger.bigBlind), ceiling);
  const clamp = (to: number) => Math.min(Math.max(to, floor), ceiling);
  const afterCall = ledger.winnablePot + ledger.toCall;
  const sizes = new Set([floor, ceiling]);
  for (const [numerator, denominator] of PRESET_FRACTIONS) {
    sizes.add(clamp(ledger.heroCommitted + ledger.toCall + nearestChip(numerator, denominator, afterCall)));
  }
  return {
    kinds: [...kinds, aggression],
    aggression,
    sizes: [...sizes].filter((to) => to > level).sort((a, b) => a - b),
    answerable,
    callTo,
  };
}

/** A row as the grader sees it; the contract's `ActionCandidate` satisfies it. */
export interface Row {
  readonly action: string;
  readonly to?: number;
  readonly cost: number;
  readonly ev: number;
  readonly foldEquityAssumed?: number;
  readonly continuingShare?: number;
  readonly potShareIfCalled?: number;
  readonly allIn?: true;
}

/** Heads-up, one pot: a check or call against the share the callers leave, less the row they call. */
export function sameHandsGapOf(ledger: Ledger, equity: number, reading: Row, row: Row): number | null {
  const share = row.potShareIfCalled;
  if (share === undefined) return null;
  const final = ledger.winnablePot + ledger.toCall + 2 * (row.cost - ledger.toCall);
  const byCallers = share * final - row.cost;
  if (byCallers > equity * final - row.cost) return null;
  const readingThere =
    reading.action === 'fold'
      ? 0
      : reading.action === 'check'
        ? share * ledger.winnablePot
        : share * (ledger.winnablePot + reading.cost) - reading.cost;
  return readingThere - byCallers;
}

export interface ExpectedVerdict {
  readonly pricing: 'priced' | 'action-not-priced' | 'sizing-not-priced';
  readonly chosen: Row | null;
  readonly consistent: boolean;
  readonly close: boolean;
  readonly shortfall: number;
  readonly supported: readonly string[];
  readonly available: readonly string[];
  readonly measuredBestEv: number;
  readonly measuredBest: Row | null;
}

/**
 * The grading rule in a player's words. A set-aside action has no rows at all. A size is read only off
 * its own row. Anything but a fold stands if it loses no more than a quarter of a big blind against
 * folding; a fold stands if checking is not free and no line that needs no assumed fold rate beats it by
 * more than that. One that stands while behind is close.
 */
export function expectedVerdict(
  rows: readonly Row[],
  action: string,
  to: number | undefined,
  bigBlind: number,
  setAside: readonly string[],
): ExpectedVerdict {
  const kept = rows.filter((row) => !setAside.includes(row.action));
  const allowance = Math.max(1, bigBlind) / 4;
  const byAction = new Map<string, Row[]>();
  for (const row of kept) byAction.set(row.action, [...(byAction.get(row.action) ?? []), row]);
  const measured = kept.filter((row) => !((row.foldEquityAssumed ?? 0) > 0));
  const measuredBest = measured.reduce<Row | null>(
    (best, row) => (best === null || row.ev > best.ev ? row : best),
    null,
  );
  const measuredBestEv = Math.max(0, measuredBest?.ev ?? 0);
  const checkIsFree = byAction.has('check');
  const stands = (row: Row) =>
    row.action === 'fold'
      ? !checkIsFree && (measuredBest === null || measuredBest.ev <= allowance)
      : row.ev >= -allowance;
  const bestOf = (name: string) =>
    (byAction.get(name) ?? []).reduce<Row | null>(
      (best, row) => (best === null || row.ev > best.ev ? row : best),
      null,
    );
  const supported = [...byAction.keys()].filter((name) => {
    const best = bestOf(name);
    return best !== null && stands(best);
  });
  const ofAction = byAction.get(action) ?? [];
  const chosen = to === undefined ? bestOf(action) : (ofAction.find((row) => row.to === to) ?? null);
  const base = { supported, available: [...byAction.keys()], measuredBestEv, measuredBest };
  if (chosen === null) {
    const pricing = ofAction.length > 0 ? 'sizing-not-priced' : 'action-not-priced';
    return { ...base, pricing, chosen, consistent: false, close: false, shortfall: 0 };
  }
  const consistent = stands(chosen);
  const behindBy = chosen.action === 'fold' ? measuredBestEv : -chosen.ev;
  return {
    ...base,
    pricing: 'priced',
    chosen,
    consistent,
    close: consistent && behindBy > 0,
    shortfall: consistent ? 0 : Math.max(0, behindBy),
  };
}

/** One seat at showdown: everything it put in this street, its strength, and whether it gave up. */
export interface Stake {
  readonly street: number;
  readonly strength: number;
  readonly folded: boolean;
}

/**
 * What seat 0 collects, paid layer by layer: each layer holds what every seat put in between two
 * stake levels and goes to the strongest seat still in that reached it, split evenly on a tie. The
 * earlier streets' chips (`prior`) form the bottom layer, which every seat still in can win. A
 * layer only seat 0 reached comes back to it, which is how an uncalled bet is returned.
 */
export function seatZeroCollects(stakes: readonly Stake[], prior: number): number {
  const shareOf = (eligible: readonly number[]) => {
    if (eligible.length === 0) throw new Error('chips with nobody left to win them');
    const top = Math.max(...eligible.map((seat) => stakes[seat]?.strength ?? 0));
    const winners = eligible.filter((seat) => stakes[seat]?.strength === top);
    return winners.includes(0) ? 1 / winners.length : 0;
  };
  const still = stakes.flatMap((stake, seat) => (stake.folded ? [] : [seat]));
  let collected = prior > 0 ? prior * shareOf(still) : 0;
  const levels = [...new Set(stakes.map((stake) => stake.street).filter((chips) => chips > 0))].sort(
    (a, b) => a - b,
  );
  let below = 0;
  for (const level of levels) {
    let layer = 0;
    for (const stake of stakes) layer += Math.min(stake.street, level) - Math.min(stake.street, below);
    collected += layer * shareOf(still.filter((seat) => (stakes[seat]?.street ?? 0) >= level));
    below = level;
  }
  return collected;
}

/** Pocket pairs on this rainbow board can make no straight, flush or second pair, so rank alone decides. */
export const RIVER_BOARD = '2c 7d 9h Js Kc';
const PAIR_RANKS = ['3', '4', '5', '6', '8', 'T', 'Q', 'A'] as const;
const SUIT_PAIRS = [
  ['c', 'd'],
  ['h', 's'],
] as const;

export interface Holding {
  readonly cards: string;
  readonly strength: number;
}

/** The board is a queen-high straight that no pocket pair below a king improves, so every seat splits. */
export const SPLIT_BOARD = '8h 9c Td Jd Qs';
const SPLIT_RANKS = ['2', '3', '4', '5', '6', '7', 'A'] as const;

function dealSplitting(random: () => number, count: number): Holding[] {
  const holdings: Holding[] = [];
  for (let n = 0; n < count; n += 1) {
    const rank = SPLIT_RANKS[n % SPLIT_RANKS.length];
    const [first, second] = SUIT_PAIRS[Math.floor(n / SPLIT_RANKS.length)] ?? SUIT_PAIRS[0];
    holdings.push({ cards: `${rank}${first} ${rank}${second}`, strength: 0 });
  }
  return random() < 0.5 ? holdings : holdings.reverse();
}

/** `count` pocket pairs, at most two of one rank so the suits never collide; equal ranks tie. */
export function dealPairs(random: () => number, count: number): Holding[] {
  const used = new Map<number, number>();
  const holdings: Holding[] = [];
  while (holdings.length < count) {
    const strength = intBetween(random, 0, PAIR_RANKS.length - 1);
    const taken = used.get(strength) ?? 0;
    if (taken === SUIT_PAIRS.length) continue;
    used.set(strength, taken + 1);
    const [first, second] = SUIT_PAIRS[taken] ?? SUIT_PAIRS[0];
    const rank = PAIR_RANKS[strength];
    holdings.push({ cards: `${rank}${first} ${rank}${second}`, strength });
  }
  return holdings;
}

export interface RiverSeat {
  readonly committed: number;
  readonly behind: number;
  readonly holding: Holding;
}

/** A river decision with every hand known. `prior` is every earlier street, matched by each seat still in. */
export interface RiverSpot {
  readonly board: string;
  readonly bigBlind: number;
  readonly prior: number;
  readonly hero: RiverSeat;
  readonly opponents: readonly RiverSeat[];
  readonly foldRate: number;
  readonly stackMode: 'short' | 'exact' | 'covers';
}

export function levelOf(spot: RiverSpot): number {
  return Math.max(spot.hero.committed, ...spot.opponents.map((opponent) => opponent.committed));
}

export function potOf(spot: RiverSpot): number {
  return spot.prior + spot.hero.committed + spot.opponents.reduce((sum, seat) => sum + seat.committed, 0);
}

export function toCallOf(spot: RiverSpot): number {
  return levelOf(spot) - spot.hero.committed;
}

/** The pot less every opponent's chips above the most hero can put in. */
export function winnablePotOf(spot: RiverSpot): number {
  const cap = spot.hero.committed + Math.min(toCallOf(spot), spot.hero.behind);
  const outOfReach = spot.opponents.reduce((sum, seat) => sum + Math.max(0, seat.committed - cap), 0);
  return potOf(spot) - outOfReach;
}

export function ledgerOfSpot(spot: RiverSpot): Ledger {
  return {
    heroCommitted: spot.hero.committed,
    heroStack: spot.hero.behind,
    toCall: toCallOf(spot),
    bigBlind: spot.bigBlind,
    winnablePot: winnablePotOf(spot),
    opponents: spot.opponents.map((seat) => ({ committed: seat.committed, behind: seat.behind })),
  };
}

/**
 * Every seat with chips behind has matched the bet (or made it), so nothing is owed by anyone who can
 * still act; seats below the bet are all in for less. Hero may be short of the bet, exactly at it, or over it.
 */
export function riverSpot(random: () => number, mode: 'facing' | 'checked-to'): RiverSpot {
  const bigBlind = pick(random, [2, 10, 20, 50]);
  const count = intBetween(random, 1, 5);
  const splits = random() < 0.15;
  const [heroHolding, ...holdings] = (splits ? dealSplitting : dealPairs)(random, count + 1);
  if (heroHolding === undefined) throw new Error('no hero holding');
  const board = splits ? SPLIT_BOARD : RIVER_BOARD;
  const prior = (count + 1) * intBetween(random, 0, 10) * bigBlind + intBetween(random, 0, 3 * bigBlind);
  const foldRate = pick(random, [0, 0.2, 0.35, 0.5, 0.9, 1]);
  const level = mode === 'checked-to' && random() < 0.5 ? 0 : intBetween(random, 1, 40 * bigBlind);
  const opponents = holdings.map((holding, index): RiverSeat => {
    const shortAllIn = index > 0 && level > 0 && random() < 0.4;
    if (shortAllIn) return { committed: intBetween(random, 0, level - 1), behind: 0, holding };
    // Mostly one seat with chips behind, the shape in which "called" names one caller.
    const behind =
      index > 0 && random() < 0.6 ? 0 : random() < 0.15 ? 0 : intBetween(random, 1, 80 * bigBlind);
    return { committed: level, behind, holding };
  });
  if (mode === 'checked-to') {
    const stack = intBetween(random, 1, 100 * bigBlind);
    const heroSeat = { committed: level, behind: stack, holding: heroHolding };
    return { board, bigBlind, prior, hero: heroSeat, opponents, foldRate, stackMode: 'covers' };
  }
  const heroCommitted = random() < 0.7 ? 0 : intBetween(random, 0, level - 1);
  const owed = level - heroCommitted;
  const stackMode = owed >= 2 && random() < 0.4 ? 'short' : random() < 0.2 ? 'exact' : 'covers';
  const stack =
    stackMode === 'short'
      ? intBetween(random, 1, owed - 1)
      : stackMode === 'exact'
        ? owed
        : intBetween(random, owed + 1, owed + 100 * bigBlind);
  return {
    board,
    bigBlind,
    prior,
    hero: { committed: heroCommitted, behind: stack, holding: heroHolding },
    opponents,
    foldRate,
    stackMode,
  };
}

/**
 * Hero covers a bet that some seats have not yet matched. A seat still to act may hold less than it
 * owes, now and then a seat is already all in, and sometimes the bettor is all in so that nobody can
 * answer a raise. Half the boards play themselves, so hero's share can be any 1/n.
 */
export function seatsBehindSpot(random: () => number): RiverSpot {
  const bigBlind = pick(random, [2, 10, 20]);
  const count = intBetween(random, 2, 5);
  const splits = random() < 0.5;
  const [heroHolding, ...holdings] = (splits ? dealSplitting : dealPairs)(random, count + 1);
  if (heroHolding === undefined) throw new Error('no hero holding');
  const level = intBetween(random, 2, 30 * bigBlind);
  const unanswerable = random() < 0.15;
  const opponents = holdings.map((holding, index): RiverSeat => {
    if (index === 0)
      return { committed: level, behind: unanswerable ? 0 : intBetween(random, 1, 60 * bigBlind), holding };
    const roll = unanswerable ? 1 : random();
    if (roll < 0.1) return { committed: intBetween(random, 0, level - 1), behind: 0, holding };
    if (roll < 0.35) return { committed: level, behind: intBetween(random, 1, 60 * bigBlind), holding };
    const committed = intBetween(random, 0, level - 1);
    const owes = level - committed;
    const short = unanswerable || random() < 0.3;
    const behind = short ? intBetween(random, 1, owes) : intBetween(random, owes, owes + 60 * bigBlind);
    return { committed, behind, holding };
  });
  const heroCommitted = random() < 0.6 ? 0 : intBetween(random, 0, level - 1);
  const owed = level - heroCommitted;
  const stack = intBetween(random, owed + 1, owed + 100 * bigBlind);
  const prior =
    random() < 0.5 ? intBetween(random, 0, level) : (count + 1) * intBetween(random, 0, 10) * bigBlind;
  return {
    board: splits ? SPLIT_BOARD : RIVER_BOARD,
    bigBlind,
    prior,
    hero: { committed: heroCommitted, behind: stack, holding: heroHolding },
    opponents,
    foldRate: 0.35,
    stackMode: 'covers',
  };
}

/** Hero's share of a pot every seat contests: the whole of it, split among the strongest, or none. */
export function heroShareAgainstAll(spot: RiverSpot): number {
  const strengths = [spot.hero.holding.strength, ...spot.opponents.map((seat) => seat.holding.strength)];
  const top = Math.max(...strengths);
  if (spot.hero.holding.strength !== top) return 0;
  return 1 / strengths.filter((strength) => strength === top).length;
}

/** Heads-up against a range of pocket pairs and no stated fold rate, so the calling set narrows with size. */
export interface RangedSpot {
  readonly bigBlind: number;
  readonly prior: number;
  readonly level: number;
  readonly heroStack: number;
  readonly villainBehind: number;
  readonly hero: Holding;
  readonly range: readonly Holding[];
}

export function rangedSpot(random: () => number): RangedSpot {
  const [hero, ...range] = dealPairs(random, intBetween(random, 4, 9));
  if (hero === undefined) throw new Error('no hero holding');
  const bigBlind = pick(random, [2, 10, 20]);
  const prior = intBetween(random, 2, 40) * bigBlind;
  const level = random() < 0.5 ? intBetween(random, 1, Math.floor(prior / bigBlind)) * bigBlind : 0;
  const heroStack = intBetween(random, level + 1, level + 60 * bigBlind);
  const villainBehind = intBetween(random, 1, heroStack + 40 * bigBlind);
  return { bigBlind, prior, level, heroStack, villainBehind, hero, range };
}

/** Hero's share against the whole range, every hand weighted equally: a win, half a tie, or nothing. */
export function shareAgainstRange(spot: RangedSpot): number {
  const outcome = (villain: Holding) =>
    spot.hero.strength > villain.strength ? 1 : spot.hero.strength === villain.strength ? 0.5 : 0;
  return spot.range.reduce((sum, villain) => sum + outcome(villain), 0) / spot.range.length;
}

/**
 * The opponent's big flush draws rank below every pair on this flop, so they fold first, yet they are
 * ahead of hero's small draw. On a river the hands that call are never the ones hero does better against.
 */
export const DRAW_BOARD = 'Kh 9h 2c';
const DRAW_HEROES = ['5h 4h', '6h 5h', '7h 6h', '8h 7h', '4h 3h', '6h 4h'] as const;
const DRAW_PAIRS = ['3', '4', '5', '6', '7', '8', 'T', 'J', 'Q'] as const;
const DRAW_FLUSHES = ['Ah Qh', 'Ah Jh', 'Ah Th', 'Qh Jh', 'Qh Th', 'Jh Th'] as const;
const DRAW_OTHERS = ['Kc Qd', 'Kd Js', 'Ac Qd', 'Ad Js', 'Qc Jd'] as const;

/** Heads-up on the flop against a known list of hands, with the opponent covering every size hero has. */
export interface DrawSpot {
  readonly bigBlind: number;
  readonly prior: number;
  readonly level: number;
  readonly heroStack: number;
  readonly villainBehind: number;
  readonly hero: string;
  readonly range: readonly string[];
}

function sample<T>(random: () => number, items: readonly T[], count: number): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (out.length < count && pool.length > 0)
    out.push(...pool.splice(Math.floor(random() * pool.length), 1));
  return out;
}

export function drawSpot(random: () => number): DrawSpot {
  const bigBlind = pick(random, [2, 10, 20]);
  const prior = intBetween(random, 4, 30) * bigBlind;
  const level = random() < 0.6 ? 0 : intBetween(random, 1, Math.floor(prior / bigBlind / 2)) * bigBlind;
  const heroStack = intBetween(random, level + 5 * bigBlind, level + 60 * bigBlind);
  const range = [
    ...sample(random, DRAW_PAIRS, intBetween(random, 1, 4)).map((rank) => `${rank}c ${rank}d`),
    ...sample(random, DRAW_FLUSHES, intBetween(random, 1, 5)),
    ...sample(random, DRAW_OTHERS, intBetween(random, 0, 2)),
  ];
  return {
    bigBlind,
    prior,
    level,
    heroStack,
    villainBehind: heroStack + intBetween(random, 0, 40) * bigBlind,
    hero: pick(random, DRAW_HEROES),
    range,
  };
}

const matchups = new Map<string, number>();
const heroScores = new Map<string, number>();

/**
 * Hero's share against each hand over every turn and river: a win, half a tie, or nothing. Memoized,
 * because 120 matchups recur across every spot and the second evaluator is slow.
 */
export function drawShares(spot: DrawSpot): readonly number[] {
  const hero = parseCards(spot.hero);
  const board = parseCards(DRAW_BOARD);
  return spot.range.map((hand) => {
    const key = `${spot.hero}|${hand}`;
    const known = matchups.get(key);
    if (known !== undefined) return known;
    const villain = parseCards(hand);
    const seen = new Set([...hero, ...board, ...villain]);
    const deck = Array.from({ length: 52 }, (_, card) => card).filter((card) => !seen.has(card));
    let share = 0;
    let runouts = 0;
    for (let i = 0; i < deck.length; i += 1) {
      for (let j = i + 1; j < deck.length; j += 1) {
        const runout = [...board, deck[i] as number, deck[j] as number];
        const heroKey = `${spot.hero}|${deck[i]}|${deck[j]}`;
        const mine = heroScores.get(heroKey) ?? showdownScore([...hero, ...runout]);
        heroScores.set(heroKey, mine);
        const theirs = showdownScore([...villain, ...runout]);
        share += mine > theirs ? 1 : mine === theirs ? 0.5 : 0;
        runouts += 1;
      }
    }
    matchups.set(key, share / runouts);
    return share / runouts;
  });
}

/**
 * Hero's share against the whole list and against the hands that call `risk` into `pot`. The opponent
 * ranks hands by how they stand on the flop, and the part that calls is pot / (pot + risk / 2) of the
 * list, rounded up, with every hand tied with the weakest caller calling too.
 */
export function drawSharesCalled(spot: DrawSpot, shares: readonly number[], pot: number, risk: number) {
  const board = parseCards(DRAW_BOARD);
  const standing = spot.range.map((hand) => showdownScore([...parseCards(hand), ...board]));
  const order = standing.map((_, index) => index).sort((a, b) => (standing[b] ?? 0) - (standing[a] ?? 0));
  const callers = Math.max(1, Math.ceil((pot / (pot + risk / 2)) * order.length - 1e-9));
  const weakest = standing[order[callers - 1] ?? 0];
  const calling = order.filter((index, rank) => rank < callers || standing[index] === weakest);
  const mean = (indices: readonly number[]) =>
    indices.reduce((sum, index) => sum + (shares[index] ?? 0), 0) / indices.length;
  return { whole: mean(order), callers: mean(calling) };
}
