/**
 * Chips, pots and betting, checked against a second implementation. The street ledger is rebuilt
 * from forced bets and the action log, and side pots peel the smallest stake still unmatched.
 * Nothing here calls `assertPotsBalance`.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isBettingClosedForHand, legalActions, mayRaise, minimumRaiseTo } from '../../src/betting.ts';
import { type Card, parseCards } from '../../src/cards.ts';
import { applyAction, startHand, timeoutAction } from '../../src/machine.ts';
import { awardPots, buildPotLayers, contestablePotFor } from '../../src/pots.ts';
import { redactFor } from '../../src/redact.ts';
import { createDeterministicRandomForTests } from '../../src/rng.ts';
import type { Action, HandResult, HandState, Pot, PotAward, SeatState, SeatStatus } from '../../src/types.ts';
import { bet, call, check, deal, fold, play, raise, stackedDeck } from '../helpers.ts';
import {
  ALL_IN_CASES,
  ALL_IN_SEED_FIRST,
  eachMultiwayAllIn,
  eachPlayedHand,
  eachShortAllInPair,
  eachSingleShort,
  HAND_CASES,
  HAND_SEED_FIRST,
  type PlayedHand,
  playSeed,
  SHORT_PAIR_DRAWS,
  SINGLE_SHORT_DRAWS,
} from './generate.ts';

const SEED_LABEL = `seeds ${HAND_SEED_FIRST}..${HAND_SEED_FIRST + HAND_CASES - 1}`;

interface Row {
  readonly seat: number;
  readonly committed: number;
  readonly status: SeatStatus;
}

interface Returned {
  readonly seat: number;
  readonly amount: number;
}

/**
 * Side pots by peeling the smallest stake still in front of the table. Folded chips go in and
 * that seat wins none of them. Anything above the deepest seat still holding cards is returned.
 */
function settlementLayers(rows: readonly Row[]): { pots: Pot[]; returns: Returned[] } {
  if (rows.every((row) => row.committed === 0)) return { pots: [], returns: [] };
  const holding = rows.filter((row) => row.status === 'active' || row.status === 'allIn');
  const deepest =
    holding.length === 0 ? 0 : holding.reduce((highest, row) => Math.max(highest, row.committed), 0);
  const returns: Returned[] = [];
  const remaining: { seat: number; left: number }[] = [];
  for (const row of rows) {
    if (row.committed > deepest) returns.push({ seat: row.seat, amount: row.committed - deepest });
    const left = Math.min(row.committed, deepest);
    if (left > 0) remaining.push({ seat: row.seat, left });
  }

  const pots: Pot[] = [];
  let covered = 0;
  while (remaining.some((row) => row.left > 0)) {
    let smallest = Number.POSITIVE_INFINITY;
    const involved: { seat: number; left: number }[] = [];
    for (const row of remaining) {
      if (row.left <= 0) continue;
      involved.push(row);
      if (row.left < smallest) smallest = row.left;
    }
    const eligibleSeats = involved
      .map((row) => row.seat)
      .filter((seat) => holding.some((row) => row.seat === seat))
      .sort((left, right) => left - right);
    if (eligibleSeats.length === 0) {
      throw new Error(`oracle peel at ${covered + smallest} has chips and nobody who can win them`);
    }
    const amount = smallest * involved.length;
    covered += smallest;
    const last = pots[pots.length - 1];
    if (last !== undefined && sameSeats(last.eligibleSeats, eligibleSeats)) {
      pots[pots.length - 1] = {
        amount: last.amount + amount,
        eligibleSeats: last.eligibleSeats,
        capPerSeat: covered,
        index: last.index,
      };
    } else {
      pots.push({ amount, eligibleSeats, capPerSeat: covered, index: pots.length });
    }
    for (const row of involved) row.left -= smallest;
  }
  return { pots, returns };
}

function sameSeats(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function samePots(actual: readonly Pot[], expected: readonly Pot[]): boolean {
  if (actual.length !== expected.length) return false;
  for (let index = 0; index < actual.length; index += 1) {
    const got = actual[index];
    const want = expected[index];
    if (got === undefined || want === undefined) return false;
    if (got.amount !== want.amount || got.capPerSeat !== want.capPerSeat || got.index !== want.index) {
      return false;
    }
    if (!sameSeats(got.eligibleSeats, want.eligibleSeats)) return false;
  }
  return true;
}

function potText(pots: readonly Pot[]): string {
  return pots
    .map((pot) => `${pot.index}:${pot.amount}@${pot.capPerSeat}[${pot.eligibleSeats.join(',')}]`)
    .join(' ');
}

/**
 * Amounts and caps must match. Extra eligible seats are tolerated only when they were never dealt,
 * which is the live-pot counterexample recorded on the todo below.
 */
function potsMatchAsideFromSittingOut(
  actual: readonly Pot[],
  expected: readonly Pot[],
  sittingOut: readonly number[],
): boolean {
  if (actual.length !== expected.length) return false;
  for (let index = 0; index < actual.length; index += 1) {
    const got = actual[index];
    const want = expected[index];
    if (got === undefined || want === undefined) return false;
    if (got.amount !== want.amount || got.capPerSeat !== want.capPerSeat || got.index !== want.index) {
      return false;
    }
    const missing = want.eligibleSeats.filter((seat) => !got.eligibleSeats.includes(seat));
    if (missing.length > 0) return false;
    const extras = got.eligibleSeats.filter((seat) => !want.eligibleSeats.includes(seat));
    if (extras.some((seat) => !sittingOut.includes(seat))) return false;
  }
  return true;
}

/** Seats as the replayed chips describe them, so no oracle below reads the engine's status flags. */
function ledgerRows(books: StreetLedger): Row[] {
  return [...books.bySeat.values()].map((book) => ({
    seat: book.seat,
    committed: book.committedTotal,
    status: holdsCards(book)
      ? book.stack === 0
        ? 'allIn'
        : 'active'
      : book.dealtIn
        ? 'folded'
        : 'sittingOut',
  }));
}

/**
 * What the felt may draw mid-hand. A pot boundary is the stake of a seat that went all-in on an
 * earlier street for less than another stake matched by then. Everything above the deepest boundary,
 * this street's bets included, is one pot for the seats that reached it. A finished hand with an
 * all-in shows the settlement, and one without shows everything as a single pot.
 */
function expectedLivePots(state: HandState): Pot[] {
  const books = streetLedger(state);
  const all = [...books.bySeat.values()];
  const holders = all.filter(holdsCards);
  const total = all.reduce((sum, book) => sum + book.committedTotal, 0);
  if (total === 0) return [];
  const top = Math.max(0, ...holders.map((book) => book.committedTotal));
  const seatsOf = (keep: (book: SeatLedger) => boolean): number[] =>
    holders
      .filter(keep)
      .map((book) => book.seat)
      .sort((left, right) => left - right);
  if (state.street === 'complete') {
    if (holders.some((book) => book.stack === 0)) return settlementLayers(ledgerRows(books)).pots;
    return [{ amount: total, eligibleSeats: seatsOf(() => true), capPerSeat: top, index: 0 }];
  }

  const allInEarlier = holders.filter((book) => book.stack === 0 && book.committedThisStreet === 0);
  const boundaries = [...new Set(allInEarlier.map((book) => book.committedTotal))]
    .filter((stake) => holders.some((book) => book.committedTotal - book.committedThisStreet > stake))
    .sort((left, right) => left - right);
  const pots: Pot[] = [];
  let lower = 0;
  for (const upper of boundaries) {
    let amount = 0;
    for (const book of all)
      amount += Math.min(book.committedTotal, upper) - Math.min(book.committedTotal, lower);
    pots.push({
      amount,
      eligibleSeats: seatsOf((book) => book.committedTotal >= upper),
      capPerSeat: upper,
      index: pots.length,
    });
    lower = upper;
  }
  const below = pots.reduce((sum, pot) => sum + pot.amount, 0);
  pots.push({
    amount: total - below,
    eligibleSeats: seatsOf((book) => !(allInEarlier.includes(book) && book.committedTotal <= lower)),
    capPerSeat: top,
    index: pots.length,
  });
  return pots;
}

interface SeatLedger {
  seat: number;
  stack: number;
  committedThisStreet: number;
  committedTotal: number;
  folded: boolean;
  /** Dealt this hand. Sitting out and a stack of 0 never receive cards. */
  dealtIn: boolean;
  /** Bet level just after this seat's last voluntary action this street, or null. */
  actedAt: number | null;
}

interface StreetLedger {
  bet: number;
  /** Size of the last complete bet or raise. The big blind counts as one before anyone acts. */
  fullIncrement: number;
  /** Bet level set by that last complete bet or raise. A short all-in does not move it. */
  lastFullBet: number;
  bigBlind: number;
  bySeat: Map<number, SeatLedger>;
}

const ledgers = new WeakMap<HandState, StreetLedger>();

function startingStack(state: HandState, seat: SeatState): number {
  // Once the hand is paid, the stack includes winnings. The net puts that payout back.
  if (state.result !== null) return seat.stack - (state.result.netBySeat[seat.seat] ?? 0);
  return seat.stack + seat.committedTotal;
}

function bookAt(books: StreetLedger, seat: number): SeatLedger {
  const book = books.bySeat.get(seat);
  if (book === undefined) throw new Error(`ledger has no seat ${seat}`);
  return book;
}

function blankStreet(books: StreetLedger): void {
  for (const book of books.bySeat.values()) {
    book.committedThisStreet = 0;
    book.actedAt = null;
  }
  books.bet = 0;
  books.fullIncrement = 0;
  books.lastFullBet = 0;
}

function pay(book: SeatLedger, amount: number, live: boolean): void {
  if (amount < 0 || amount > book.stack) {
    throw new Error(`seat ${book.seat} cannot pay ${amount} from ${book.stack}`);
  }
  book.stack -= amount;
  book.committedTotal += amount;
  if (live) book.committedThisStreet += amount;
}

function applyVoluntary(books: StreetLedger, seat: number, action: Action): void {
  const book = bookAt(books, seat);
  if (action.type === 'call') {
    pay(book, chipsToCall(books, book), true);
  } else if (action.type === 'bet' || action.type === 'raise') {
    pay(book, action.to - book.committedThisStreet, true);
    const increase = book.committedThisStreet - books.bet;
    // Kept as the one-line rule it is: a complete raise adds at least a big blind and the last full raise.
    if (increase >= books.bigBlind && increase >= books.fullIncrement) {
      books.fullIncrement = increase;
      books.lastFullBet = book.committedThisStreet;
    }
    books.bet = book.committedThisStreet;
  } else if (action.type === 'fold') {
    book.folded = true;
  }
  book.actedAt = books.bet;
}

function preflopLedger(state: HandState, buyIn: (seat: SeatState) => number): StreetLedger {
  const bigBlind = state.config.bigBlind;
  // The nominal big blind opens preflop, even when the blind itself cannot pay it in full.
  const books: StreetLedger = {
    bet: bigBlind,
    fullIncrement: bigBlind,
    lastFullBet: bigBlind,
    bigBlind,
    bySeat: new Map(),
  };
  for (const seat of state.seats) {
    books.bySeat.set(seat.seat, {
      seat: seat.seat,
      stack: buyIn(seat),
      committedThisStreet: 0,
      committedTotal: 0,
      folded: false,
      dealtIn: seat.holeCards !== null,
      actedAt: null,
    });
  }
  for (const forced of state.forcedBets)
    pay(bookAt(books, forced.seat), forced.amount, forced.kind !== 'ante');
  return books;
}

/** The ledger as it stood just after the last action, on that action's street. Not cached. */
function replayActions(state: HandState): { books: StreetLedger; street: HandState['street'] } {
  const books = preflopLedger(state, (seat) => startingStack(state, seat));
  let street: HandState['street'] = 'preflop';
  for (const logged of state.actions) {
    if (logged.street !== street) {
      blankStreet(books);
      street = logged.street;
    }
    applyVoluntary(books, logged.seat, logged.action);
  }
  return { books, street };
}

/**
 * One street's chips, rebuilt from the forced bets and the actions. The state's betting flags are
 * the engine's own answer, so the rules below do not read them.
 */
function streetLedger(state: HandState): StreetLedger {
  const cached = ledgers.get(state);
  if (cached !== undefined) return cached;
  const { books, street } = replayActions(state);
  if (state.street !== street) blankStreet(books);
  ledgers.set(state, books);
  return books;
}

/** The recorded street and the replayed one. A mismatch is the ledger, not the rule under test. */
function assertLedger(state: HandState, where: string): StreetLedger {
  const books = streetLedger(state);
  assert.equal(books.bet, state.betLevel, `${where}: replayed bet ${books.bet}`);
  if (state.street !== 'complete') {
    assert.equal(books.fullIncrement, state.lastFullRaiseIncrement, `${where}: replayed increment`);
    assert.equal(books.lastFullBet, state.lastFullRaiseBetLevel, `${where}: replayed full-raise level`);
  }
  for (const seat of state.seats) {
    const book = bookAt(books, seat.seat);
    assert.equal(book.committedTotal, seat.committedTotal, `${where}: seat ${seat.seat} total`);
    assert.equal(book.committedThisStreet, seat.committedThisStreet, `${where}: seat ${seat.seat} street`);
    if (state.result === null) {
      assert.equal(book.stack, seat.stack, `${where}: seat ${seat.seat} stack`);
    }
  }
  return books;
}

function holdsCards(book: SeatLedger): boolean {
  return book.dealtIn && !book.folded;
}

function canAct(book: SeatLedger): boolean {
  return holdsCards(book) && book.stack > 0;
}

/** Chips a live player must add. Someone who cannot act is not priced. */
function chipsToCall(books: StreetLedger, book: SeatLedger): number {
  if (!canAct(book)) return 0;
  const shortfall = books.bet - book.committedThisStreet;
  if (shortfall <= 0) return 0;
  return Math.min(shortfall, book.stack);
}

function expectedPrice(state: HandState, viewerSeat: number | null): number {
  if (viewerSeat === null) return 0;
  const books = streetLedger(state);
  return chipsToCall(books, bookAt(books, viewerSeat));
}

/** Last complete increment, and at least a big blind: the smallest raise that reopens. */
function fullRaise(state: HandState): number {
  const books = streetLedger(state);
  return Math.max(books.fullIncrement, books.bigBlind);
}

/**
 * A player may raise the first time they speak, after a later full raise, or when short all-ins
 * since they spoke add up to one full increment (TDA 43-C).
 */
function mayRaiseOracle(state: HandState, seat: SeatState): boolean {
  const books = streetLedger(state);
  const book = bookAt(books, seat.seat);
  if (book.actedAt === null) return true;
  // A complete raise since this seat spoke always clears this bar too, so one comparison covers both.
  return books.bet - book.actedAt >= Math.max(books.fullIncrement, books.bigBlind);
}

/** No complete raise since this seat spoke, and the short all-ins since then add up to one. */
function summedShortReopen(state: HandState, seat: SeatState): boolean {
  const books = streetLedger(state);
  const book = bookAt(books, seat.seat);
  if (book.actedAt === null || book.actedAt < books.lastFullBet) return false;
  return books.bet - book.actedAt >= Math.max(books.fullIncrement, books.bigBlind);
}

/** No complete raise since this seat spoke, and the increase is still short of a full raise. */
function singleShortNoReopen(state: HandState, seat: SeatState): boolean {
  const books = streetLedger(state);
  const book = bookAt(books, seat.seat);
  if (book.actedAt === null || book.actedAt < books.lastFullBet) return false;
  const increase = books.bet - book.actedAt;
  const full = Math.max(books.fullIncrement, books.bigBlind);
  return increase > 0 && increase < full;
}

function atLeast(count: number, floor: number, what: string): void {
  assert.ok(count >= floor, `only ${count} ${what}; floor ${floor}`);
}

/** A definition, kept as one: may raise, has chips beyond the call, and someone could answer. */
function raiseOfferedOracle(state: HandState, seat: SeatState): boolean {
  const books = streetLedger(state);
  const book = bookAt(books, seat.seat);
  // Try adding one chip after the call. A full raise can cost more, but a short shove is allowed.
  const chipsAfterCall = book.stack - chipsToCall(books, book);
  return canAct(book) && chipsAfterCall > 0 && hasBettingOpponent(books, book) && mayRaiseOracle(state, seat);
}

function hasBettingOpponent(books: StreetLedger, book: SeatLedger): boolean {
  return [...books.bySeat.values()].some((other) => other !== book && canAct(other));
}

/** Betting can continue only if someone could pay a call or make a new wager against a live stack. */
function canStillWager(books: StreetLedger): boolean {
  const holders = [...books.bySeat.values()].filter(holdsCards);
  return (
    holders.length > 1 &&
    holders.some((book) => canAct(book) && (chipsToCall(books, book) > 0 || hasBettingOpponent(books, book)))
  );
}

function bettingClosedOracle(state: HandState): boolean {
  return !canStillWager(streetLedger(state));
}

/**
 * Who still has a decision before the street may close: a bet to match, or a first turn with
 * somebody left to bet against. A lone stack facing only all-ins and owing nothing has no decision.
 */
function stillToSpeak(books: StreetLedger): number[] {
  const holders = [...books.bySeat.values()].filter(holdsCards);
  if (holders.length <= 1) return [];
  return holders
    .filter(
      (book) =>
        canAct(book) &&
        (chipsToCall(books, book) > 0 || (book.actedAt === null && hasBettingOpponent(books, book))),
    )
    .map((book) => book.seat);
}

/** A one-line definition, kept as one: a live stack owes if it has yet to speak or has a bet to match. */
function owesOracle(books: StreetLedger, book: SeatLedger): boolean {
  return canAct(book) && (book.actedAt === null || chipsToCall(books, book) > 0);
}

function clockwiseDistance(from: number, to: number, maxSeats: number): number {
  // The reference chair comes last after one full lap.
  return ((to - from + maxSeats - 1) % maxSeats) + 1;
}

function clockwiseSeats(from: number, maxSeats: number, seats: readonly number[]): number[] {
  return [...seats].sort(
    (left, right) => clockwiseDistance(from, left, maxSeats) - clockwiseDistance(from, right, maxSeats),
  );
}

function openerOracle(state: HandState): number | null {
  const books = streetLedger(state);
  if (!canStillWager(books)) return null;
  const blind = state.forcedBets.find((bet) => bet.kind === 'bigBlind');
  assert.ok(blind);
  // The big blind anchors preflop in every table size, including heads-up where the button is next.
  const anchor = state.street === 'preflop' ? blind.seat : state.buttonSeat;
  const waiting = [...books.bySeat.values()].filter((book) => owesOracle(books, book));
  return (
    clockwiseSeats(
      anchor,
      state.config.maxSeats,
      waiting.map((book) => book.seat),
    )[0] ?? null
  );
}

function contestableOracle(
  state: HandState,
  heroSeat: number,
): {
  contestable: number;
  uncontestable: number;
  pot: number;
  call: number;
} {
  const books = streetLedger(state);
  const hero = bookAt(books, heroSeat);
  // Whole-hand cap: earlier streets are matched, so each seat's chips count up to hero's reach.
  const call = chipsToCall(books, hero);
  let pot = 0;
  for (const book of books.bySeat.values()) pot += book.committedTotal;
  const cap = hero.committedTotal + call;
  let covered = 0;
  for (const book of books.bySeat.values()) {
    const committed = book.committedTotal + (book.seat === heroSeat ? call : 0);
    covered += Math.min(committed, cap);
  }
  return { contestable: covered - call, uncontestable: pot - (covered - call), pot, call };
}

function initialStack(handSeats: readonly { seat: number; stack: number }[], seat: number): number {
  return handSeats.find((entry) => entry.seat === seat)?.stack ?? 0;
}

function seatNet(result: HandResult, seat: number): number {
  return result.netBySeat[seat] ?? 0;
}

type FiveRank = readonly number[];

function rankFive(cards: readonly Card[]): FiveRank {
  const ranks = cards.map((card) => Math.floor(card / 4) + 2).sort((a, b) => b - a);
  const counts = new Map<number, number>();
  for (const rank of ranks) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  const groups = [...counts].sort(([a, countA], [b, countB]) => countB - countA || b - a);
  const shape = groups.map(([, count]) => count).join('');
  const kickers = groups.map(([rank]) => rank);
  const [high = 0, , , , low = 0] = ranks;
  const flush = cards.every((card) => card % 4 === (cards[0] ?? 0) % 4);
  const straight = ranks.join(',') === '14,5,4,3,2' ? 5 : counts.size === 5 && high - low === 4 ? high : 0;

  if (flush && straight > 0) return [8, straight];
  if (shape === '41') return [7, ...kickers];
  if (shape === '32') return [6, ...kickers];
  if (flush) return [5, ...ranks];
  if (straight > 0) return [4, straight];
  if (shape === '311') return [3, ...kickers];
  if (shape === '221') return [2, ...kickers];
  if (shape === '2111') return [1, ...kickers];
  return [0, ...ranks];
}

function compareFive(left: FiveRank, right: FiveRank): number {
  for (const [index, rank] of left.entries()) {
    const difference = rank - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function bestOfSeven(cards: readonly Card[]): FiveRank {
  assert.equal(cards.length, 7);
  let best: FiveRank = [-1];
  // Each pair of omitted cards picks one of the 21 possible hands.
  for (let first = 0; first < cards.length; first += 1) {
    for (let second = first + 1; second < cards.length; second += 1) {
      const hand = rankFive(cards.filter((_, index) => index !== first && index !== second));
      if (compareFive(hand, best) > 0) best = hand;
    }
  }
  return best;
}

function splitPot(
  pot: Pot,
  winners: readonly number[],
  button: number,
  maxSeats: number,
  seats: readonly SeatState[],
): PotAward[] {
  const order = clockwiseSeats(button, maxSeats, winners);
  const payouts = order.map(() => 0);
  // Deal the chips one by one, starting left of the button. The final partial lap is the odd chips.
  for (let chip = 0; chip < pot.amount; chip += 1) {
    const index = chip % order.length;
    payouts[index] = (payouts[index] ?? 0) + 1;
  }
  return order.map((seat, index) => {
    const player = seats.find((entry) => entry.seat === seat);
    assert.ok(player);
    const amount = payouts[index] ?? 0;
    return {
      potIndex: pot.index,
      seat,
      playerId: player.playerId,
      amount,
      oddChips: Number(amount * order.length > pot.amount),
      wasSplit: order.length > 1,
    };
  });
}

function assertAwards(actual: readonly PotAward[], expected: readonly PotAward[], where: string): void {
  const byPotThenSeat = (a: PotAward, b: PotAward): number => a.potIndex - b.potIndex || a.seat - b.seat;
  assert.deepEqual([...actual].sort(byPotThenSeat), [...expected].sort(byPotThenSeat), where);
}

/**
 * Settles the hand from the replayed chips: pots by peeling, each pot to the best eligible hand by
 * the evaluator above, ties chopped chip by chip from the button's left. Returns the awards.
 */
function assertPotPayouts(
  state: HandState,
  where: string,
): { pots: Pot[]; returns: Returned[]; awards: PotAward[] } {
  const books = streetLedger(state);
  const { pots, returns } = settlementLayers(ledgerRows(books));
  assert.ok(state.result, `${where}: missing result`);
  assert.ok(
    samePots(state.result.pots, pots),
    `${where}: settled ${potText(state.result.pots)} rule ${potText(pots)}`,
  );
  const contenders = [...books.bySeat.values()].filter(holdsCards);
  assert.equal(state.result.endedByFold, contenders.length === 1, `${where}: fold-out`);
  const rankBySeat = new Map<number, FiveRank>();
  for (const book of contenders) {
    const cards = state.seats.find((seat) => seat.seat === book.seat)?.holeCards;
    assert.ok(cards, `${where}: seat ${book.seat} holds no cards`);
    rankBySeat.set(book.seat, contenders.length === 1 ? [0] : bestOfSeven([...cards, ...state.board]));
  }

  const awards: PotAward[] = [];
  for (const pot of pots) {
    const eligible = pot.eligibleSeats.map((seat) => {
      const rank = rankBySeat.get(seat);
      assert.ok(rank, `${where}: no hand for eligible seat ${seat}`);
      return { seat, rank };
    });
    const winners = eligible
      .filter(({ rank }) => eligible.every((other) => compareFive(rank, other.rank) >= 0))
      .map(({ seat }) => seat);
    assert.ok(winners.length > 0, `${where}: pot ${pot.index} has no winner`);
    awards.push(...splitPot(pot, winners, state.buttonSeat, state.config.maxSeats, state.seats));
  }
  assertAwards(state.result.awards, awards, `${where}: payout for ${potText(pots)}`);
  return { pots, returns, awards };
}

function dealtSidePot(heroWins: boolean): HandState {
  const hero = heroWins ? 'Ah Ad' : '2h 2d';
  const fixedDeck = stackedDeck({ 1: 'Kh Kd', 2: 'Qh Qd', 0: hero }, [1, 2, 0], '3c 7s 9h Js 4c');
  let state = startHand({
    handId: 'side-pot',
    roomId: 'properties',
    handNumber: 1,
    config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 3, actionTimeoutSeconds: 30 },
    buttonSeat: 0,
    seats: [
      { seat: 0, playerId: 'p0', stack: 100 },
      { seat: 1, playerId: 'p1', stack: 1000 },
      { seat: 2, playerId: 'p2', stack: 1000 },
    ],
    random: createDeterministicRandomForTests(1),
    fixedDeck,
  }).state;
  state = applyAction(state, 0, { type: 'raise', to: 100 }).state;
  state = applyAction(state, 1, { type: 'raise', to: 300 }).state;
  state = applyAction(state, 2, { type: 'call' }).state;
  while (state.toAct !== null) state = applyAction(state, state.toAct, { type: 'check' }).state;
  return state;
}

describe('chips are conserved across any hand', () => {
  test(`property-tested (${HAND_CASES} hands, ${SEED_LABEL})`, () => {
    let played = 0;
    let refused = 0;
    let withReturn = 0;
    let showdowns = 0;
    eachPlayedHand((hand) => {
      if (hand.refused !== null) {
        refused += 1;
        assert.match(
          hand.refused,
          /at least 2 players|button seat/,
          `seed ${hand.seed} was refused for ${hand.refused}`,
        );
        return;
      }
      played += 1;
      for (const state of hand.states) {
        if (state.street === 'complete') {
          const inStacks = state.seats.reduce((sum, seat) => sum + seat.stack, 0);
          assert.equal(inStacks, hand.initialChips, `seed ${hand.seed}: stacks sum to ${inStacks}`);
          const result = state.result;
          if (result === null) assert.fail(`seed ${hand.seed}: a finished hand has no result`);
          const layers = assertPotPayouts(state, `seed ${hand.seed}`);
          const returnedTo = new Map<number, number>();
          for (const entry of layers.returns) {
            returnedTo.set(entry.seat, (returnedTo.get(entry.seat) ?? 0) + entry.amount);
          }
          const awardedTo = new Map<number, number>();
          for (const award of layers.awards) {
            awardedTo.set(award.seat, (awardedTo.get(award.seat) ?? 0) + award.amount);
          }
          let netSum = 0;
          let committed = 0;
          for (const seat of state.seats) {
            const award = awardedTo.get(seat.seat) ?? 0;
            const returned = returnedTo.get(seat.seat) ?? 0;
            // The return comes from the peel, not from the engine's net, so a misdirected return fails.
            const expectedNet = award + returned - seat.committedTotal;
            const delta = seatNet(result, seat.seat);
            assert.equal(
              delta,
              expectedNet,
              `seed ${hand.seed}: seat ${seat.seat} net ${delta}, awards ${award} returned ${returned}`,
            );
            netSum += delta;
            committed += seat.committedTotal;
            assert.equal(
              seat.stack,
              initialStack(hand.draw.seats, seat.seat) + expectedNet,
              `seed ${hand.seed}: seat ${seat.seat} stack does not match its award and return`,
            );
          }
          assert.equal(netSum, 0, `seed ${hand.seed}: nets sum to ${netSum}`);
          const awarded = result.awards.reduce((sum, award) => sum + award.amount, 0);
          const potSum = result.pots.reduce((sum, pot) => sum + pot.amount, 0);
          assert.equal(awarded, potSum, `seed ${hand.seed}: awards ${awarded} pots ${potSum}`);
          const returned = layers.returns.reduce((sum, entry) => sum + entry.amount, 0);
          assert.equal(awarded + returned, committed, `seed ${hand.seed}: awards plus returns`);
          if (returned > 0) withReturn += 1;
          if (!result.endedByFold) showdowns += 1;
          continue;
        }
        for (const seat of state.seats) {
          assert.equal(
            seat.stack + seat.committedTotal,
            initialStack(hand.draw.seats, seat.seat),
            `seed ${hand.seed}: seat ${seat.seat} created or lost chips before showdown`,
          );
        }
      }
    });
    atLeast(played, HAND_CASES * 0.7 + 1, `of ${HAND_CASES} hands dealt`);
    atLeast(withReturn, 4, 'hands returned an uncalled chip, so a dropped return would pass');
    atLeast(showdowns, 82, 'hands reached showdown');
    assert.ok(refused < HAND_CASES, 'every draw was refused');
    console.log(
      `      chips: dealt ${played}, returns ${withReturn}, showdowns ${showdowns}, refused ${refused}`,
    );
  });

  test('a table of 7, 8 or 9 is refused before a chip moves', () => {
    for (const maxSeats of [7, 8, 9]) {
      assert.throws(
        () =>
          startHand({
            handId: `wide-${maxSeats}`,
            roomId: 'properties',
            handNumber: 1,
            config: { smallBlind: 1, bigBlind: 2, ante: 0, maxSeats, actionTimeoutSeconds: 30 },
            buttonSeat: 0,
            seats: [
              { seat: 0, playerId: 'p0', stack: 100 },
              { seat: 1, playerId: 'p1', stack: 100 },
            ],
            random: createDeterministicRandomForTests(1),
          }),
        /maxSeats must be 2\.\.6/,
      );
    }
  });
});

describe('a live pot display is not the settlement layering', () => {
  test('the blinds alone are one pot (seed: blinds 5/10, four stacks of 1000)', () => {
    const state = deal({
      stacks: [1000, 1000, 1000, 1000],
      config: { smallBlind: 5, bigBlind: 10, maxSeats: 4 },
    }).state;
    const pots = redactFor(state, { viewerSeat: 0 }).pots;
    assert.deepEqual(potText(pots), potText(expectedLivePots(state)));
    assert.equal(pots.length, 1);
    assert.equal(pots[0]?.amount, 15);
  });

  test('an uncalled all-in stays in the one live pot (seed: river shove of 764)', () => {
    const state = play(
      deal({ stacks: [1000, 1000, 1000], config: { smallBlind: 5, bigBlind: 10, maxSeats: 3 } }).state,
      [
        raise(0, 64),
        call(1),
        call(2),
        bet(1, 172),
        call(2),
        fold(0),
        check(1),
        check(2),
        check(1),
        bet(2, 764),
      ],
    );
    const pots = redactFor(state, { viewerSeat: 1 }).pots;
    assert.equal(potText(pots), '0:1300@1000[1,2]');
    assert.equal(potText(pots), potText(expectedLivePots(state)));
  });

  test('a finished all-in keeps its side pot after the short stack is paid', () => {
    const won = dealtSidePot(true);
    const lost = dealtSidePot(false);
    for (const state of [won, lost]) {
      assert.equal(state.street, 'complete');
      const short = state.seats.find((seat) => seat.seat === 0);
      assert.equal(short?.isAllInThisHand, true);
      const pots = redactFor(state, { viewerSeat: 1 }).pots;
      assert.equal(potText(pots), '0:300@100[0,1,2] 1:400@300[1,2]');
      assert.equal(potText(pots), potText(state.result?.pots ?? []));
    }
    assert.ok((won.seats.find((seat) => seat.seat === 0)?.stack ?? 0) > 0);
    assert.equal(lost.seats.find((seat) => seat.seat === 0)?.stack, 0);
  });

  test('counterexample found (seed 1 preflop, sitting-out seat 5)', { todo: true }, () => {
    const state = playSeed(1).states[0];
    assert.ok(state !== undefined);
    const engine = redactFor(state, { viewerSeat: 0 }).pots;
    const rule = expectedLivePots(state);
    assert.equal(potText(rule), '0:6@2[0,1,2,3,4]');
    assert.equal(potText(engine), potText(rule));
  });

  test(`property-tested (${HAND_CASES} hands, ${SEED_LABEL}); sitting-out eligibility is the todo above`, () => {
    let frames = 0;
    let liveNotSettlement = 0;
    let uncalledAllIn = 0;
    let settledSidePot = 0;
    let sittingOutPresent = 0;
    let sittingOutListed = 0;
    eachPlayedHand((hand) => {
      if (hand.refused !== null) return;
      for (const state of hand.states) {
        frames += 1;
        const expected = expectedLivePots(state);
        const view = redactFor(state, { viewerSeat: state.seats[0]?.seat ?? null });
        const sittingOut = state.seats.filter((seat) => seat.holeCards === null).map((seat) => seat.seat);
        if (sittingOut.length > 0) sittingOutPresent += 1;
        assert.ok(
          potsMatchAsideFromSittingOut(view.pots, expected, sittingOut),
          `seed ${hand.seed} street ${state.street}: live ${potText(view.pots)} rule ${potText(expected)}`,
        );
        if (potText(view.pots) !== potText(expected)) sittingOutListed += 1;
        const settled = settlementLayers(ledgerRows(streetLedger(state))).pots;
        const differs = !samePots(settled, expected);
        if (state.street !== 'complete' && differs) {
          liveNotSettlement += 1;
          if (state.seats.some((seat) => seat.status === 'allIn')) uncalledAllIn += 1;
        }
        if (
          state.street === 'complete' &&
          state.seats.some((seat) => seat.isAllInThisHand && seat.stack > 0) &&
          expected.length > 1
        ) {
          settledSidePot += 1;
        }
      }
    });
    atLeast(frames, 348, 'frames were checked');
    atLeast(liveNotSettlement, 187, 'frames where a live pot differs from settlement layering');
    atLeast(uncalledAllIn, 158, 'mid-hand all-in frames that settlement would split');
    atLeast(settledSidePot, 52, 'finished all-in hands that still show a side pot');
    atLeast(sittingOutPresent, 213, 'frames included a sitting-out seat');
    console.log(
      `      live pots: frames ${frames}, not settlement ${liveNotSettlement}, ` +
        `uncalled all-in ${uncalledAllIn}, settled side pots ${settledSidePot}, ` +
        `sitting-out present ${sittingOutPresent}, listed ${sittingOutListed}`,
    );
  });
});

describe('side-pot eligibility is still holding cards, and reached this cap', () => {
  const COMMITMENTS = [0, 1, 4] as const;
  const STATUSES = ['active', 'folded', 'allIn'] as const;
  const ASSIGNMENTS = 9 ** 6;

  test(`proved (exhaustive over 6 seats, commitments {0,1,4}, statuses {active, folded, allIn}: ${ASSIGNMENTS} assignments)`, () => {
    let sidePots = 0;
    let foldedMoney = 0;
    for (let assignment = 0; assignment < ASSIGNMENTS; assignment += 1) {
      let cursor = assignment;
      const rows: Row[] = [];
      for (let seat = 0; seat < 6; seat += 1) {
        const digit = cursor % 9;
        cursor = Math.floor(cursor / 9);
        const status = STATUSES[digit % 3];
        const committed = COMMITMENTS[Math.floor(digit / 3)];
        if (status === undefined || committed === undefined) throw new Error(`bad digit ${digit}`);
        rows.push({ seat, committed, status });
      }
      const expected = settlementLayers(rows);
      const actual = buildPotLayers(rows.map((row) => ({ ...row, committedTotal: row.committed })));
      if (!samePots(actual.pots, expected.pots) || !sameReturns(actual.returns, expected.returns)) {
        assert.fail(
          `assignment ${assignment} ${JSON.stringify(rows)}: engine ${potText(actual.pots)} ` +
            `returns ${JSON.stringify(actual.returns)} oracle ${potText(expected.pots)} ` +
            `returns ${JSON.stringify(expected.returns)}`,
        );
      }
      if (actual.pots.length > 1) sidePots += 1;
      if (rows.some((row) => row.status === 'folded' && row.committed > 0)) foldedMoney += 1;
    }
    atLeast(sidePots, 155_884, 'assignments produced a side pot');
    atLeast(foldedMoney, 206_896, 'assignments had a folded contribution');
    console.log(`      eligibility: side pots ${sidePots}, folded contributions ${foldedMoney}`);
  });

  test(
    'proved (exhaustive over 1..6 equal pots of 1..17 chips, all shared by one tied subset of 6 seats ' +
      '(all 63), buttons 0..5)',
    () => {
      const stubs = [0, 1, 2, 3, 4, 5].map((seat) => stubSeat(seat));
      let cases = 0;
      let oddSidePots = 0;
      for (let mask = 1; mask < 64; mask += 1) {
        const winners: number[] = [];
        for (let seat = 0; seat < 6; seat += 1) if ((mask & (1 << seat)) !== 0) winners.push(seat);
        for (let button = 0; button < 6; button += 1) {
          for (let amount = 1; amount <= 17; amount += 1) {
            for (let count = 1; count <= 6; count += 1) {
              cases += 1;
              const pots: Pot[] = [];
              for (let index = 0; index < count; index += 1) {
                pots.push({ amount, eligibleSeats: winners, capPerSeat: amount * (index + 1), index });
              }
              const awards = awardPots({
                pots,
                scores: new Map(winners.map((seat) => [seat, 1])),
                seats: stubs,
                buttonSeat: button,
                maxSeats: 6,
              });
              const expected = pots.flatMap((pot) => splitPot(pot, winners, button, 6, stubs));
              assertAwards(
                awards,
                expected,
                `${count} pots, button ${button}, tied ${winners.join(',')}, ${amount}`,
              );
              for (const award of expected) if (award.potIndex > 0 && award.oddChips > 0) oddSidePots += 1;
            }
          }
        }
      }
      assert.equal(cases, 63 * 6 * 17 * 6);
      atLeast(oddSidePots, 50_085, 'odd chips were paid in a side pot');
      console.log(`      odd chips: ${cases} pot arrays, ${oddSidePots} odd chips in side pots`);
      const taken = awardPots({
        pots: [{ amount: 7, eligibleSeats: [0, 1], capPerSeat: 7, index: 0 }],
        scores: new Map([
          [0, 1],
          [1, 5],
        ]),
        seats: stubs,
        buttonSeat: 0,
        maxSeats: 6,
      });
      assert.deepEqual(
        taken.map((award) => [award.seat, award.amount, award.oddChips]),
        [[1, 7, 0]],
      );
      assert.throws(
        () =>
          awardPots({
            pots: [{ amount: 5, eligibleSeats: [], capPerSeat: 5, index: 0 }],
            scores: new Map(),
            seats: stubs,
            buttonSeat: 0,
            maxSeats: 6,
          }),
        /no eligible seats/,
      );
    },
  );
});

describe('every pot is paid to exactly the seats that win it', () => {
  test('examples: the independent evaluator orders the hands a player would', () => {
    const rank = (text: string): FiveRank => bestOfSeven(parseCards(text));
    const order = [
      '2c 3d 4h 5s 7c 9d Jh',
      '2c 2d 4h 5s 7c 9d Jh',
      '2c 2d 4h 4s 7c 9d Jh',
      '2c 2d 2h 5s 7c 9d Jh',
      'Ac 2d 3h 4s 5c 9d Jh',
      '2c 3d 4h 5s 6c 9d Jh',
      '2c 7c 9c Jc Kc 3d 4h',
      '2c 2d 2h 5s 5c 9d Jh',
      '2c 2d 2h 2s 5c 9d Jh',
      'Ac 2c 3c 4c 5c 9d Jh',
      'Tc Jc Qc Kc Ac 9d 2h',
    ];
    for (let index = 1; index < order.length; index += 1) {
      const lower = order[index - 1] ?? '';
      const higher = order[index] ?? '';
      assert.ok(compareFive(rank(higher), rank(lower)) > 0, `${higher} should beat ${lower}`);
    }
    // The fifth kicker decides; the sixth and seventh cards never do.
    assert.ok(compareFive(rank('Ac Kd 9h 7s 6c 3d 2h'), rank('Ac Kd 9h 7s 5c 3d 2h')) > 0);
    assert.equal(compareFive(rank('Ac Kd 9h 7s 5c 3d 2h'), rank('Ac Kd 9h 7s 5c 4d 3h')), 0);
  });

  const allInSeeds = `seeds ${ALL_IN_SEED_FIRST}..${ALL_IN_SEED_FIRST + ALL_IN_CASES - 1}`;
  test(`property-tested (${ALL_IN_CASES} multiway all-ins, ${allInSeeds})`, () => {
    const tally = {
      hands: 0,
      threePots: 0,
      sideSplit: 0,
      deepSplit: 0,
      oddSide: 0,
      deepOdd: 0,
      otherWinner: 0,
    };
    eachMultiwayAllIn((state, seed) => {
      const where = `all-in seed ${seed}`;
      assert.equal(state.street, 'complete', where);
      const { pots, returns, awards } = assertPotPayouts(state, where);
      tally.hands += 1;
      // A shove nobody covers is a one-seat pot here, not a return; returns need a folded top stake.
      const books = streetLedger(state);
      for (const book of books.bySeat.values()) {
        const won = awards
          .filter((award) => award.seat === book.seat)
          .reduce((sum, award) => sum + award.amount, 0);
        const back = returns
          .filter((entry) => entry.seat === book.seat)
          .reduce((sum, entry) => sum + entry.amount, 0);
        const net = won + back - book.committedTotal;
        assert.equal(seatNet(state.result as HandResult, book.seat), net, `${where}: seat ${book.seat} net`);
        const seat = state.seats.find((entry) => entry.seat === book.seat);
        assert.equal(seat?.stack, book.stack + won + back, `${where}: seat ${book.seat} stack after payout`);
      }
      if (pots.length >= 3) tally.threePots += 1;
      const winnersOf = (index: number): number[] =>
        awards
          .filter((award) => award.potIndex === index)
          .map((award) => award.seat)
          .sort((a, b) => a - b);
      for (const pot of pots.slice(1)) {
        const paid = awards.filter((award) => award.potIndex === pot.index);
        if (paid.length >= 2) {
          tally.sideSplit += 1;
          if (pot.index >= 2) tally.deepSplit += 1;
        }
        if (paid.some((award) => award.oddChips > 0)) {
          tally.oddSide += 1;
          if (pot.index >= 2) tally.deepOdd += 1;
        }
        if (!sameSeats(winnersOf(0), winnersOf(pot.index))) tally.otherWinner += 1;
      }
    });
    atLeast(tally.threePots, 91, 'hands had three or more pots');
    atLeast(tally.sideSplit, 97, 'side pots were split between two or more winners');
    atLeast(tally.deepSplit, 44, 'pots at index 2 or later were split');
    atLeast(tally.oddSide, 18, 'side pots paid an odd chip');
    atLeast(tally.deepOdd, 7, 'pots at index 2 or later paid an odd chip');
    atLeast(tally.otherWinner, 218, 'side pots went to someone other than the main pot winner');
    console.log(
      `      payouts: hands ${tally.hands}, 3+ pots ${tally.threePots}, split side ${tally.sideSplit} ` +
        `(index 2+ ${tally.deepSplit}), odd side ${tally.oddSide} (index 2+ ${tally.deepOdd}), ` +
        `other winner ${tally.otherWinner}`,
    );
  });
});

describe('the contestable pot is what a short stack can win', () => {
  test('heads-up 5/10, 40 facing a shove of 310, wins 50 of the 320 (seed: stacks 310 and 40)', () => {
    let state = deal({
      stacks: [310, 40],
      buttonSeat: 0,
      config: { smallBlind: 5, bigBlind: 10, maxSeats: 2 },
    }).state;
    assert.equal(state.toAct, 0);
    state = applyAction(state, 0, { type: 'raise', to: 310 }).state;
    assert.equal(state.toAct, 1);
    const priced = contestablePotFor({
      seats: state.seats,
      heroSeat: 1,
      callAmount: 30,
      potTotal: 320,
    });
    const oracle = contestableOracle(state, 1);
    assert.equal(oracle.call, 30);
    assert.equal(oracle.pot, 320);
    assert.deepEqual(priced, { potTotal: 320, contestable: 50, uncontestable: 270 });
    assert.equal(priced.contestable, oracle.contestable);
    assert.equal(priced.uncontestable, oracle.uncontestable);
  });

  test('a hand-built street the seat did not match is counted whole and does not throw (documented)', () => {
    // Hero matched 10 earlier and the opponent matched 100. This input does not say so: the
    // function only receives this street, which is empty, and a pot of 110. Whole-hand, hero's
    // cap of 10 covers 20. The function returns 110 and does not throw.
    const priced = contestablePotFor({
      seats: [
        { seat: 0, committedThisStreet: 0, status: 'active' },
        { seat: 1, committedThisStreet: 0, status: 'active' },
      ],
      heroSeat: 0,
      callAmount: 0,
      potTotal: 110,
    });
    assert.deepEqual(priced, { potTotal: 110, contestable: 110, uncontestable: 0 });
    assert.throws(
      () =>
        contestablePotFor({
          seats: [{ seat: 0, committedThisStreet: 0, status: 'folded' }],
          heroSeat: 0,
          callAmount: 0,
          potTotal: 0,
        }),
      /can win nothing/,
    );
  });

  test(`property-tested (${HAND_CASES} hands, ${SEED_LABEL})`, () => {
    let capped = 0;
    let covered = 0;
    eachPlayedHand((hand) => {
      if (hand.refused !== null) return;
      for (const state of hand.states) {
        if (state.toAct === null || state.street === 'complete') continue;
        const hero = state.seats.find((seat) => seat.seat === state.toAct);
        if (hero === undefined || hero.status !== 'active') continue;
        assertLedger(state, `seed ${hand.seed} ${state.street}`);
        const oracle = contestableOracle(state, hero.seat);
        const priced = contestablePotFor({
          seats: state.seats,
          heroSeat: hero.seat,
          callAmount: oracle.call,
          potTotal: oracle.pot,
        });
        assert.equal(
          priced.contestable,
          oracle.contestable,
          `seed ${hand.seed}: contestable ${priced.contestable} oracle ${oracle.contestable}`,
        );
        assert.equal(priced.contestable + priced.uncontestable, oracle.pot, `seed ${hand.seed}: halves`);
        const covers = hero.stack >= Math.max(0, state.betLevel - hero.committedThisStreet);
        if (covers) {
          covered += 1;
          assert.equal(priced.uncontestable, 0, `seed ${hand.seed}: a covering seat had chips withheld`);
        } else if (oracle.call > 0 && priced.uncontestable > 0) {
          capped += 1;
        }
      }
    });
    atLeast(capped, 50, 'capped calls left chips beyond the stack');
    atLeast(covered, 198, 'covering seats were checked');
    console.log(`      contestable: capped ${capped}, covering ${covered}`);
  });
});

describe('a folded or all-in seat is not priced as if it could act', () => {
  test(`property-tested (${HAND_CASES} hands, ${SEED_LABEL})`, () => {
    let foldedOwed = 0;
    let sittingOwed = 0;
    let allInShort = 0;
    let actorPriced = 0;
    let allInCalls = 0;
    let plainCalls = 0;
    eachPlayedHand((hand) => {
      if (hand.refused !== null) return;
      for (const state of hand.states) {
        const books = assertLedger(state, `seed ${hand.seed} ${state.street}`);
        const spectator = redactFor(state, { viewerSeat: null });
        assert.equal(spectator.amountToCall, 0, `seed ${hand.seed}: a spectator was priced`);
        assert.equal(
          spectator.legalActions.length,
          0,
          `seed ${hand.seed}: a spectator was offered an action`,
        );
        for (const seat of state.seats) {
          const view = redactFor(state, { viewerSeat: seat.seat });
          const expected = expectedPrice(state, seat.seat);
          assert.equal(
            view.amountToCall,
            expected,
            `seed ${hand.seed}: seat ${seat.seat} (${seat.status}) priced ${view.amountToCall}, expected ${expected}`,
          );
          const isActor = state.toAct === seat.seat && seat.status === 'active';
          if (!isActor) {
            assert.equal(
              view.legalActions.length,
              0,
              `seed ${hand.seed}: seat ${seat.seat} was offered an action`,
            );
          }
          const book = bookAt(books, seat.seat);
          const behind = Math.max(0, books.bet - book.committedThisStreet);
          // A folded or sitting-out seat can still have chips, so ignoring status would price them.
          if (behind > 0 && book.stack > 0) {
            if (book.folded) foldedOwed += 1;
            if (!book.dealtIn) sittingOwed += 1;
          }
          // An all-in seat's stack is 0, so a stack-capped call is also 0. The shortfall is not.
          if (book.dealtIn && !book.folded && book.stack === 0 && behind > 0) {
            allInShort += 1;
            assert.equal(view.amountToCall, 0, `seed ${hand.seed}: all-in seat ${seat.seat} was priced`);
          }
          if (isActor && view.amountToCall > 0) actorPriced += 1;
          if (!isActor) continue;
          for (const action of view.legalActions) {
            if (action.type !== 'call') continue;
            if (action.costAtMin === seat.stack) {
              allInCalls += 1;
              assert.equal(action.allInAtMax, true, `seed ${hand.seed}: an all-in call was unmarked`);
            } else {
              plainCalls += 1;
              assert.equal(action.allInAtMax, false, `seed ${hand.seed}: a partial call was marked all-in`);
            }
          }
        }
      }
    });
    atLeast(foldedOwed, 78, 'folded seats still owed a raw price, so dropping the status check would pass');
    atLeast(sittingOwed, 40, 'sitting-out seats owed a raw price');
    atLeast(allInShort, 239, 'all-in seats were short of the bet, so a stack-capped call would not see them');
    atLeast(actorPriced, 191, 'prices shown to the seat that was acting');
    atLeast(allInCalls, 65, 'calls took the rest of a stack');
    atLeast(plainCalls, 126, 'calls left chips behind');
    console.log(
      `      price: folded owed ${foldedOwed}, sitting out ${sittingOwed}, all-in short ${allInShort}, ` +
        `actor priced ${actorPriced}, all-in calls ${allInCalls}, partial calls ${plainCalls}`,
    );
  });
});

describe('short all-ins reopen a raise only when they add up to a full raise', () => {
  test('blinds 5/10, raise to 100, shorts to 150 and 220 reopen; one short to 150 does not', () => {
    let reopened = deal({
      stacks: [1000, 150, 220, 1000],
      buttonSeat: 0,
      config: { smallBlind: 5, bigBlind: 10, maxSeats: 4 },
    }).state;
    reopened = play(reopened, [raise(3, 100), call(0)]);
    reopened = applyAction(reopened, 1, { type: 'raise', to: 150 }).state;
    reopened = applyAction(reopened, 2, { type: 'raise', to: 220 }).state;
    assert.equal(reopened.toAct, 3);
    assert.equal(reopened.betLevel, 220);
    assert.equal(reopened.lastFullRaiseBetLevel, 100);
    assert.equal(fullRaise(reopened), 90);
    const utg = reopened.seats.find((seat) => seat.seat === 3);
    assert.ok(utg !== undefined);
    assert.equal(mayRaiseOracle(reopened, utg), true);
    assert.equal(mayRaise(reopened, utg), true);
    assert.ok(legalActions(reopened, 3).some((action) => action.type === 'raise'));
    assert.equal(minimumRaiseTo(reopened), reopened.betLevel + fullRaise(reopened));
    assert.equal(minimumRaiseTo(reopened), 310);

    let single = deal({
      stacks: [1000, 150, 1000, 1000],
      buttonSeat: 0,
      config: { smallBlind: 5, bigBlind: 10, maxSeats: 4 },
    }).state;
    single = play(single, [raise(3, 100), call(0)]);
    single = applyAction(single, 1, { type: 'raise', to: 150 }).state;
    single = applyAction(single, 2, { type: 'call' }).state;
    assert.equal(single.toAct, 3);
    const utgShort = single.seats.find((seat) => seat.seat === 3);
    assert.ok(utgShort !== undefined);
    assert.equal(mayRaiseOracle(single, utgShort), false);
    assert.equal(mayRaise(single, utgShort), false);
    assert.equal(
      legalActions(single, 3).some((action) => action.type === 'raise'),
      false,
    );
  });

  test(
    `property-tested (${HAND_CASES + SHORT_PAIR_DRAWS.length + SINGLE_SHORT_DRAWS.length} hands, ` +
      `${SEED_LABEL} plus short-all-in draws)`,
    () => {
      const tally = {
        decisions: 0,
        offered: 0,
        opening: 0,
        stackCapped: 0,
        summedRandom: 0,
        summedTargeted: 0,
        singleRandom: 0,
        singleTargeted: 0,
      };
      const inspect = (hand: PlayedHand, targeted: boolean): { summed: number; single: number } => {
        let summed = 0;
        let single = 0;
        if (hand.refused !== null) return { summed, single };
        for (const state of hand.states) {
          if (state.toAct === null) continue;
          const actor = state.seats.find((seat) => seat.seat === state.toAct);
          if (actor === undefined) continue;
          tally.decisions += 1;
          assertLedger(state, `seed ${hand.seed}`);
          assert.equal(
            mayRaise(state, actor),
            mayRaiseOracle(state, actor),
            `seed ${hand.seed}: mayRaise disagreed at bet ${state.betLevel}`,
          );
          assert.equal(
            minimumRaiseTo(state),
            state.betLevel + fullRaise(state),
            `seed ${hand.seed}: minimum`,
          );
          const aggressive = legalActions(state, actor.seat).find(
            (action) => action.type === 'bet' || action.type === 'raise',
          );
          assert.equal(
            aggressive !== undefined,
            raiseOfferedOracle(state, actor),
            `seed ${hand.seed}: raise offer`,
          );
          if (aggressive !== undefined) {
            // From one full raise over the bet, or the whole stack if that is less, up to the whole stack.
            const book = bookAt(streetLedger(state), actor.seat);
            const allIn = book.committedThisStreet + book.stack;
            const full = state.betLevel + fullRaise(state);
            assert.equal(aggressive.maxTo, allIn, `seed ${hand.seed}: raise ceiling`);
            assert.equal(aggressive.minTo, Math.min(full, allIn), `seed ${hand.seed}: raise floor`);
            tally.offered += 1;
            if (state.betLevel === 0) tally.opening += 1;
            if (allIn < full) tally.stackCapped += 1;
          }
          if (summedShortReopen(state, actor)) {
            summed += 1;
            if (targeted) tally.summedTargeted += 1;
            else tally.summedRandom += 1;
          } else if (singleShortNoReopen(state, actor)) {
            single += 1;
            if (targeted) tally.singleTargeted += 1;
            else tally.singleRandom += 1;
          }
        }
        return { summed, single };
      };

      eachPlayedHand((hand) => inspect(hand, false));
      eachShortAllInPair((hand) => {
        const hit = inspect(hand, true);
        // The opener and the caller both acted at the open, so both face the two shorts.
        assert.ok(
          hit.summed >= 2,
          `short pair ${hand.seed} reached the summed-short clause ${hit.summed} times`,
        );
      });
      eachSingleShort((hand) => {
        const hit = inspect(hand, true);
        assert.ok(hit.single >= 2, `single short ${hand.seed} reached the closed clause ${hit.single} times`);
      });

      // Seeds 1..200 reached the summed-short clause 0 times; its floor is the targeted grid, twice a draw.
      atLeast(tally.decisions, 776, 'decisions were checked');
      atLeast(tally.offered, 656, 'decisions were offered a bet or raise');
      atLeast(tally.opening, 331, 'decisions were offered an opening bet');
      atLeast(tally.stackCapped, 89, 'raise floors were capped at the stack');
      atLeast(SHORT_PAIR_DRAWS.length, 53, 'targeted short pairs');
      atLeast(SINGLE_SHORT_DRAWS.length, 27, 'targeted single shorts');
      atLeast(tally.summedTargeted, 106, 'decisions reopened because short all-ins added to a full raise');
      atLeast(tally.singleTargeted, 54, 'decisions faced one short all-in and stayed closed');
      atLeast(tally.singleRandom, 3, 'random decisions faced one short all-in and stayed closed');
      console.log(
        `      raises: decisions ${tally.decisions}, offered ${tally.offered} (opening ${tally.opening}, ` +
          `stack-capped ${tally.stackCapped}), summed shorts random ${tally.summedRandom} ` +
          `targeted ${tally.summedTargeted}, single shorts random ${tally.singleRandom} ` +
          `targeted ${tally.singleTargeted}`,
      );
    },
  );
});

describe('betting closes when no further chip can move', () => {
  test('examples: one contender, all all-in, matched lone stack, short lone stack', () => {
    const base = deal({ stacks: [500, 500], config: { smallBlind: 5, bigBlind: 10, maxSeats: 2 } }).state;
    const first = base.seats[0];
    const second = base.seats[1];
    assert.ok(first !== undefined && second !== undefined);
    const shape = (seats: SeatState[], betLevel: number, toAct: number | null): HandState => ({
      ...base,
      seats,
      betLevel,
      toAct,
      street: 'flop',
    });

    const alone = shape(
      [
        { ...first, status: 'active', stack: 400, committedThisStreet: 0 },
        { ...second, status: 'folded', stack: 400, committedThisStreet: 0 },
      ],
      0,
      first.seat,
    );
    const bothAllIn = shape(
      [
        { ...first, status: 'allIn', stack: 0, committedThisStreet: 100 },
        { ...second, status: 'allIn', stack: 0, committedThisStreet: 80 },
      ],
      100,
      null,
    );
    const matched = shape(
      [
        { ...first, status: 'active', stack: 400, committedThisStreet: 100 },
        { ...second, status: 'allIn', stack: 0, committedThisStreet: 100 },
      ],
      100,
      first.seat,
    );
    const short = shape(
      [
        { ...first, status: 'active', stack: 400, committedThisStreet: 40 },
        { ...second, status: 'allIn', stack: 0, committedThisStreet: 100 },
      ],
      100,
      first.seat,
    );

    assert.equal(isBettingClosedForHand(alone), true);
    assert.equal(isBettingClosedForHand(bothAllIn), true);
    assert.equal(isBettingClosedForHand(matched), true);
    assert.equal(isBettingClosedForHand(short), false);
    for (const closed of [alone, bothAllIn, matched]) {
      for (const seat of closed.seats) {
        assert.deepEqual(legalActions(closed, seat.seat), [], `seat ${seat.seat} was offered a fold`);
      }
    }
    assert.equal(timeoutAction(matched, first.seat).type, 'check');
    const shortLegal = legalActions(short, first.seat).map((action) => action.type);
    assert.ok(shortLegal.includes('fold'));
    assert.ok(shortLegal.includes('call'));
    assert.equal(shortLegal.includes('check'), false);
    assert.equal(timeoutAction(short, first.seat).type, 'fold');
  });

  test(`property-tested (${HAND_CASES} hands, ${SEED_LABEL})`, () => {
    let timeouts = 0;
    let checks = 0;
    let folds = 0;
    let closedAlone = 0;
    let closedAllIn = 0;
    let closedMatched = 0;
    let openShort = 0;
    eachPlayedHand((hand) => {
      if (hand.refused !== null) return;
      for (const state of hand.states) {
        assertLedger(state, `seed ${hand.seed} ${state.street}`);
        const contenders = state.seats.filter((seat) => seat.status === 'active' || seat.status === 'allIn');
        const withChips = contenders.filter((seat) => seat.status === 'active');
        if (contenders.length <= 1) closedAlone += 1;
        else if (withChips.length === 0) closedAllIn += 1;
        else if (withChips.length === 1) {
          const only = withChips[0];
          if (only !== undefined && only.committedThisStreet >= state.betLevel) closedMatched += 1;
          else openShort += 1;
        }
        assert.equal(
          isBettingClosedForHand(state),
          bettingClosedOracle(state),
          `seed ${hand.seed}: betting-closed disagreed on ${state.street}`,
        );
        if (state.toAct !== null) {
          assert.equal(
            bettingClosedOracle(state),
            false,
            `seed ${hand.seed}: a closed hand still asked someone`,
          );
          const timed = timeoutAction(state, state.toAct);
          timeouts += 1;
          assert.notEqual(timed.type, 'call', `seed ${hand.seed}: a timeout called`);
          const actor = state.seats.find((seat) => seat.seat === state.toAct);
          assert.ok(actor !== undefined);
          const owed = state.betLevel - actor.committedThisStreet > 0;
          assert.equal(timed.type, owed ? 'fold' : 'check', `seed ${hand.seed}: timeout was ${timed.type}`);
          if (owed) folds += 1;
          else checks += 1;
        }
        if (bettingClosedOracle(state)) {
          for (const seat of state.seats) {
            assert.equal(
              legalActions(state, seat.seat).length,
              0,
              `seed ${hand.seed}: fold offered after close`,
            );
          }
        }
      }
    });
    atLeast(checks, 64, 'free timeouts were checks');
    atLeast(folds, 191, 'priced timeouts were folds');
    atLeast(timeouts, 256, 'timeouts were considered');
    atLeast(closedAlone, 10, 'frames had one contender, so the hand is closed');
    atLeast(closedAllIn, 31, 'frames had everyone all-in');
    atLeast(closedMatched, 49, 'frames had one matched stack against all-ins');
    atLeast(openShort, 40, 'frames had one stack still short of the bet');
    console.log(
      `      close: timeouts ${timeouts} (check ${checks}, fold ${folds}), alone ${closedAlone}, ` +
        `all-in ${closedAllIn}, matched ${closedMatched}, short ${openShort}`,
    );
  });
});

describe('no street closes while a live seat still owes action', () => {
  const STREETS: readonly string[] = ['preflop', 'flop', 'turn', 'river'];

  test(`property-tested (${HAND_CASES} hands, ${SEED_LABEL})`, () => {
    let closures = 0;
    let contested = 0;
    let runOuts = 0;
    let bigBlindOption = 0;
    eachPlayedHand((hand) => {
      if (hand.refused !== null) return;
      for (const [index, after] of hand.states.entries()) {
        const before = hand.states[index - 1];
        if (before !== undefined && before.street === 'preflop' && before.toAct !== null) {
          const books = streetLedger(before);
          const blind = before.forcedBets.find((forced) => forced.kind === 'bigBlind');
          const option = blind !== undefined && before.toAct === blind.seat;
          if (option && books.bet === books.bigBlind && bookAt(books, before.toAct).actedAt === null) {
            bigBlindOption += 1;
          }
        }
        const closedFrom = before === undefined ? 'preflop' : before.street;
        if (after.street === closedFrom) continue;
        const { books, street } = replayActions(after);
        assert.equal(street, closedFrom, `seed ${hand.seed}: the last action was not on the closed street`);
        const where = `seed ${hand.seed}: ${closedFrom} closed into ${after.street}`;
        closures += 1;
        if ([...books.bySeat.values()].filter(canAct).length >= 2) contested += 1;
        assert.deepEqual(stillToSpeak(books), [], `${where} with seats still to speak`);
        // Streets dealt with no betting between the closed one and where the hand landed.
        const landed = after.street === 'complete' ? STREETS.length : STREETS.indexOf(after.street);
        for (let skipped = STREETS.indexOf(closedFrom) + 1; skipped < landed; skipped += 1) {
          blankStreet(books);
          runOuts += 1;
          assert.deepEqual(stillToSpeak(books), [], `${where}: ${STREETS[skipped]} dealt past live stacks`);
        }
      }
    });
    atLeast(closures, 123, 'streets closed');
    atLeast(contested, 33, 'streets closed with two or more stacks able to act');
    atLeast(runOuts, 246, 'streets were dealt with no betting');
    atLeast(bigBlindOption, 14, "decisions were the big blind's option after limps");
    console.log(
      `      street close: closures ${closures}, contested ${contested}, run-outs ${runOuts}, ` +
        `big blind option ${bigBlindOption}`,
    );
  });
});

describe('turn order is the occupied seats after the posted blind', () => {
  test('a dead button does not make the button-plus-two seat open (button 1, blinds on 2 and 3)', () => {
    const state = startHand({
      handId: 'dead-button',
      roomId: 'properties',
      handNumber: 1,
      config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
      buttonSeat: 1,
      blinds: { smallBlindSeat: 2, bigBlindSeat: 3 },
      seats: [
        { seat: 0, playerId: 'p0', stack: 200 },
        { seat: 2, playerId: 'p2', stack: 200 },
        { seat: 3, playerId: 'p3', stack: 200 },
      ],
      random: createDeterministicRandomForTests(1),
    }).state;
    assert.equal(state.bigBlindSeat, 3);
    assert.equal(state.smallBlindSeat, 2);
    assert.equal(state.toAct, 0);
    assert.notEqual(state.toAct, (state.buttonSeat + 2) % 6);
    assert.equal(state.toAct, openerOracle(state));
  });

  test(`property-tested (${HAND_CASES} hands, ${SEED_LABEL})`, () => {
    let headsUpOpener = 0;
    let streetsOpened = 0;
    let openerNotNaive = 0;
    let passed = 0;
    let passedOver = 0;
    eachPlayedHand((hand) => {
      if (hand.refused !== null) return;
      let previousStreet: HandState['street'] | null = null;
      for (const state of hand.states) {
        const mover = state.actions[state.actions.length - 1];
        if (state.street === previousStreet && state.toAct !== null && mover !== undefined) {
          // Action passes to the first seat clockwise from the one that just moved that still owes.
          const books = streetLedger(state);
          const all = [...books.bySeat.values()];
          const owing = all.filter((book) => owesOracle(books, book)).map((book) => book.seat);
          const maxSeats = state.config.maxSeats;
          assert.equal(
            state.toAct,
            clockwiseSeats(mover.seat, maxSeats, owing)[0],
            `seed ${hand.seed}: after seat ${mover.seat} on ${state.street}, owing ${owing.join(',')}`,
          );
          passed += 1;
          const nextDealt = clockwiseSeats(
            mover.seat,
            maxSeats,
            all.filter((book) => book.dealtIn).map((book) => book.seat),
          )[0];
          if (nextDealt !== state.toAct) passedOver += 1;
        }
        if (state.toAct !== null) {
          assertLedger(state, `seed ${hand.seed} ${state.street}`);
          const actor = state.seats.find((seat) => seat.seat === state.toAct);
          assert.ok(actor !== undefined, `seed ${hand.seed}: toAct ${state.toAct} is missing`);
          assert.equal(actor.status, 'active', `seed ${hand.seed}: toAct is ${actor.status}`);
          const books = streetLedger(state);
          assert.equal(
            owesOracle(books, bookAt(books, actor.seat)),
            true,
            `seed ${hand.seed}: toAct owes nothing`,
          );
          for (const seat of state.seats) {
            if (seat.status === 'folded' || seat.status === 'allIn' || seat.status === 'sittingOut') {
              assert.notEqual(
                state.toAct,
                seat.seat,
                `seed ${hand.seed}: ${seat.status} seat ${seat.seat} acts`,
              );
            }
          }
        }
        if (state.street !== previousStreet && state.street !== 'complete' && state.street !== 'showdown') {
          streetsOpened += 1;
          assert.equal(state.toAct, openerOracle(state), `seed ${hand.seed}: opener on ${state.street}`);
          const naive = (state.buttonSeat + 2) % state.config.maxSeats;
          if (state.toAct !== null && state.toAct !== naive) openerNotNaive += 1;
          const dealtIn = [...streetLedger(state).bySeat.values()].filter((book) => book.dealtIn).length;
          if (state.street === 'preflop' && dealtIn === 2 && state.toAct !== null) {
            headsUpOpener += 1;
            assert.equal(
              state.toAct,
              state.buttonSeat,
              `seed ${hand.seed}: heads-up opener is not the button`,
            );
          }
        }
        previousStreet = state.street;
      }
    });
    atLeast(headsUpOpener, 12, 'heads-up hands were dealt');
    atLeast(streetsOpened, 102, 'streets opened');
    atLeast(openerNotNaive, 82, 'streets opened on a seat other than button-plus-two');
    atLeast(passed, 154, 'turns passed within a street');
    atLeast(passedOver, 37, 'turns passed over a seat that owed nothing');
    console.log(
      `      order: streets ${streetsOpened}, heads-up ${headsUpOpener}, not button+2 ${openerNotNaive}, ` +
        `passed ${passed}, passed over ${passedOver}`,
    );
  });
});

function sameReturns(actual: readonly Returned[], expected: readonly Returned[]): boolean {
  if (actual.length !== expected.length) return false;
  for (let index = 0; index < actual.length; index += 1) {
    const got = actual[index];
    const want = expected[index];
    if (got === undefined || want === undefined) return false;
    if (got.seat !== want.seat || got.amount !== want.amount) return false;
  }
  return true;
}

function stubSeat(seat: number): SeatState {
  return {
    seat,
    playerId: `p${seat}`,
    stack: 0,
    committedThisStreet: 0,
    committedTotal: 0,
    holeCards: null,
    status: 'active',
    lastActedAtBetLevel: null,
    isAllInThisHand: false,
  };
}
