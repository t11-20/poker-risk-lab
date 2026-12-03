/**
 * Chips, pots and betting, checked against a second implementation. Expected amounts are the
 * chips each seat put in, grouped by who can still win them. Nothing here calls `assertPotsBalance`.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isBettingClosedForHand, legalActions, mayRaise, minimumRaiseTo } from '../../src/betting.ts';
import { applyAction, startHand, timeoutAction } from '../../src/machine.ts';
import { awardPots, buildPotLayers, contestablePotFor } from '../../src/pots.ts';
import { redactFor } from '../../src/redact.ts';
import { createDeterministicRandomForTests } from '../../src/rng.ts';
import type { HandResult, HandState, Pot, SeatState, SeatStatus } from '../../src/types.ts';
import { bet, call, check, deal, fold, play, raise, stackedDeck } from '../helpers.ts';
import {
  eachPlayedHand,
  eachShortAllInPair,
  eachSingleShort,
  HAND_CASES,
  HAND_SEED_FIRST,
  type PlayedHand,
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
 * Layers from commitments. A band's amount is how many seats covered it times its width, which is
 * not the engine's per-seat subtraction. Eligibility is "still active or all-in, and reached the cap".
 */
function settlementLayers(rows: readonly Row[]): { pots: Pot[]; returns: Returned[] } {
  const contributors = rows.filter((row) => row.committed > 0);
  if (contributors.length === 0) return { pots: [], returns: [] };
  const live = rows.filter((row) => row.status === 'active' || row.status === 'allIn');
  if (live.length === 0) {
    return {
      pots: [],
      returns: contributors.map((row) => ({ seat: row.seat, amount: row.committed })),
    };
  }
  const cap = live.reduce((highest, row) => Math.max(highest, row.committed), 0);
  const returns: Returned[] = [];
  for (const row of contributors) {
    const excess = row.committed - cap;
    if (excess > 0) returns.push({ seat: row.seat, amount: excess });
  }
  const contested = (committed: number): number => Math.min(committed, cap);
  const levels = [...new Set(contributors.map((row) => contested(row.committed)))]
    .filter((level) => level > 0)
    .sort((left, right) => left - right);

  const raw: Pot[] = [];
  let previous = 0;
  for (const level of levels) {
    const payers = contributors.filter((row) => contested(row.committed) >= level).length;
    const amount = payers * (level - previous);
    const eligibleSeats = live
      .filter((row) => contested(row.committed) >= level)
      .map((row) => row.seat)
      .sort((left, right) => left - right);
    if (amount > 0) {
      if (eligibleSeats.length === 0) {
        throw new Error(`oracle layer at ${level} has chips and nobody who can win them`);
      }
      raw.push({ amount, eligibleSeats, capPerSeat: level, index: raw.length });
    }
    previous = level;
  }

  // Adjacent bands that pay the same seats are one pot. The cap shown is the higher band.
  const pots: Pot[] = [];
  for (const pot of raw) {
    const last = pots[pots.length - 1];
    if (last !== undefined && sameSeats(last.eligibleSeats, pot.eligibleSeats)) {
      pots[pots.length - 1] = {
        amount: last.amount + pot.amount,
        eligibleSeats: last.eligibleSeats,
        capPerSeat: pot.capPerSeat,
        index: last.index,
      };
      continue;
    }
    pots.push({ ...pot, index: pots.length });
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

function rowsOf(state: HandState, committed: (seat: SeatState) => number): Row[] {
  return state.seats.map((seat) => ({ seat: seat.seat, committed: committed(seat), status: seat.status }));
}

/** What a live frame may draw. Earlier streets are layered; this street joins the top layer. */
function expectedLivePots(state: HandState): Pot[] {
  const contesting = state.seats.filter((seat) => seat.status !== 'folded');
  if (state.street === 'complete' && contesting.some((seat) => seat.isAllInThisHand)) {
    return settlementLayers(rowsOf(state, (seat) => seat.committedTotal)).pots;
  }
  const total = state.seats.reduce((sum, seat) => sum + seat.committedTotal, 0);
  if (total === 0) return [];
  let cap = 0;
  for (const seat of contesting) cap = Math.max(cap, seat.committedTotal);
  // The whole-pot list is every seat that has not folded, including one sitting out.
  const whole: Pot = {
    amount: total,
    eligibleSeats: contesting.map((seat) => seat.seat),
    capPerSeat: cap,
    index: 0,
  };
  if (state.street === 'complete') return [whole];

  const matched = settlementLayers(
    rowsOf(state, (seat) => seat.committedTotal - seat.committedThisStreet),
  ).pots;
  const top = matched[matched.length - 1];
  if (matched.length < 2 || top === undefined) return [whole];
  const belowTotal = matched.slice(0, -1).reduce((sum, pot) => sum + pot.amount, 0);
  return [...matched.slice(0, -1), { ...top, amount: total - belowTotal, capPerSeat: cap }];
}

function rawCall(state: HandState, seat: SeatState): number {
  const owed = state.betLevel - seat.committedThisStreet;
  if (owed <= 0) return 0;
  return Math.min(owed, seat.stack);
}

/** The view price. A seat that cannot act owes nothing, whatever `amountToCall` would say. */
function expectedPrice(state: HandState, viewerSeat: number | null): number {
  if (viewerSeat === null) return 0;
  const seat = state.seats.find((entry) => entry.seat === viewerSeat);
  if (seat === undefined || seat.status !== 'active') return 0;
  return rawCall(state, seat);
}

function fullRaise(state: HandState): number {
  return Math.max(state.lastFullRaiseIncrement, state.config.bigBlind);
}

/**
 * TDA 43-C, read off the street rather than `mayRaise`. A complete raise since this seat acted
 * reopens, and so does a run of short all-ins that adds up to one full increment.
 */
function mayRaiseOracle(state: HandState, seat: SeatState): boolean {
  if (seat.lastActedAtBetLevel === null) return true;
  if (seat.lastActedAtBetLevel < state.lastFullRaiseBetLevel) return true;
  return state.betLevel - seat.lastActedAtBetLevel >= fullRaise(state);
}

/** No complete raise since this seat acted, and the short all-ins since then add up to one. */
function summedShortReopen(state: HandState, seat: SeatState): boolean {
  if (seat.lastActedAtBetLevel === null) return false;
  if (seat.lastActedAtBetLevel < state.lastFullRaiseBetLevel) return false;
  return state.betLevel - seat.lastActedAtBetLevel >= fullRaise(state);
}

/** No complete raise since this seat acted, and the increase is still short of a full raise. */
function singleShortNoReopen(state: HandState, seat: SeatState): boolean {
  if (seat.lastActedAtBetLevel === null) return false;
  if (seat.lastActedAtBetLevel < state.lastFullRaiseBetLevel) return false;
  const increase = state.betLevel - seat.lastActedAtBetLevel;
  return increase > 0 && increase < fullRaise(state);
}

function atLeast(count: number, floor: number, what: string): void {
  assert.ok(count >= floor, `only ${count} ${what}; floor ${floor}`);
}

function raiseOfferedOracle(state: HandState, seat: SeatState): boolean {
  if (bettingClosedOracle(state)) return false;
  if (!mayRaiseOracle(state, seat)) return false;
  if (seat.stack <= 0) return false;
  const someoneCanCall = state.seats.some(
    (other) => other.seat !== seat.seat && other.status === 'active' && other.stack > 0,
  );
  if (!someoneCanCall) return false;
  return seat.committedThisStreet + seat.stack > state.betLevel;
}

function bettingClosedOracle(state: HandState): boolean {
  const contenders = state.seats.filter((seat) => seat.status === 'active' || seat.status === 'allIn');
  if (contenders.length <= 1) return true;
  const withChips = contenders.filter((seat) => seat.status === 'active');
  if (withChips.length === 0) return true;
  if (withChips.length === 1) {
    const only = withChips[0];
    return only !== undefined && only.committedThisStreet >= state.betLevel;
  }
  return false;
}

function owesOracle(state: HandState, seat: SeatState): boolean {
  if (seat.status !== 'active') return false;
  if (seat.lastActedAtBetLevel === null) return true;
  return seat.committedThisStreet < state.betLevel;
}

function occupiedSeats(state: HandState): number[] {
  return state.seats
    .filter((seat) => seat.status !== 'sittingOut')
    .map((seat) => seat.seat)
    .sort((left, right) => left - right);
}

function clockwiseFrom(start: number, maxSeats: number, occupied: readonly number[]): number[] {
  const ring: number[] = [];
  for (let step = 0; step < maxSeats; step += 1) {
    const seat = (start + step) % maxSeats;
    if (occupied.includes(seat)) ring.push(seat);
  }
  return ring;
}

function nextSeat(from: number, maxSeats: number, occupied: readonly number[]): number | undefined {
  for (let step = 1; step <= maxSeats; step += 1) {
    const seat = (from + step) % maxSeats;
    if (occupied.includes(seat)) return seat;
  }
  return undefined;
}

/** First seat who owes an action, walking from the posted blind rather than from `button + 2`. */
function openerOracle(state: HandState): number | null {
  const occupied = occupiedSeats(state);
  if (occupied.length === 0 || state.street === 'complete' || state.street === 'showdown') return null;
  const start =
    state.street === 'preflop'
      ? occupied.length === 2
        ? state.buttonSeat
        : nextSeat(state.bigBlindSeat, state.config.maxSeats, occupied)
      : nextSeat(state.buttonSeat, state.config.maxSeats, occupied);
  if (start === undefined) return null;
  for (const seatNumber of clockwiseFrom(start, state.config.maxSeats, occupied)) {
    const seat = state.seats.find((entry) => entry.seat === seatNumber);
    if (seat !== undefined && owesOracle(state, seat)) return seatNumber;
  }
  return null;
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
  const hero = state.seats.find((seat) => seat.seat === heroSeat);
  if (hero === undefined) throw new Error(`seed missing seat ${heroSeat}`);
  const call = rawCall(state, hero);
  const pot = state.seats.reduce((sum, seat) => sum + seat.committedTotal, 0);
  const cap = hero.committedTotal + call;
  let covered = 0;
  for (const seat of state.seats) {
    const committed = seat.committedTotal + (seat.seat === heroSeat ? call : 0);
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
          let netSum = 0;
          let committed = 0;
          for (const seat of state.seats) {
            const delta = seatNet(result, seat.seat);
            netSum += delta;
            committed += seat.committedTotal;
            assert.ok(delta >= -seat.committedTotal, `seed ${hand.seed}: seat ${seat.seat} net ${delta}`);
            assert.equal(
              seat.stack,
              initialStack(hand.draw.seats, seat.seat) + delta,
              `seed ${hand.seed}: seat ${seat.seat} stack does not match its net`,
            );
          }
          assert.equal(netSum, 0, `seed ${hand.seed}: nets sum to ${netSum}`);
          const awarded = result.awards.reduce((sum, award) => sum + award.amount, 0);
          const potSum = result.pots.reduce((sum, pot) => sum + pot.amount, 0);
          assert.equal(awarded, potSum, `seed ${hand.seed}: awards ${awarded} pots ${potSum}`);
          const layers = settlementLayers(rowsOf(state, (seat) => seat.committedTotal));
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
    atLeast(showdowns, 80, 'hands reached showdown');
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

  test(`property-tested (${HAND_CASES} hands, ${SEED_LABEL})`, () => {
    let frames = 0;
    let liveNotSettlement = 0;
    let uncalledAllIn = 0;
    let settledSidePot = 0;
    eachPlayedHand((hand) => {
      if (hand.refused !== null) return;
      for (const state of hand.states) {
        frames += 1;
        const expected = expectedLivePots(state);
        const view = redactFor(state, { viewerSeat: state.seats[0]?.seat ?? null });
        assert.equal(
          potText(view.pots),
          potText(expected),
          `seed ${hand.seed} street ${state.street}: live ${potText(view.pots)} expected ${potText(expected)}`,
        );
        const settled = settlementLayers(rowsOf(state, (seat) => seat.committedTotal)).pots;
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
    atLeast(frames, HAND_CASES + 1, 'frames were checked');
    atLeast(liveNotSettlement, 200, 'frames where a live pot differs from settlement layering');
    atLeast(uncalledAllIn, 100, 'mid-hand all-in frames that settlement would split');
    atLeast(settledSidePot, 40, 'finished all-in hands that still show a side pot');
    console.log(
      `      live pots: frames ${frames}, not settlement ${liveNotSettlement}, ` +
        `uncalled all-in ${uncalledAllIn}, settled side pots ${settledSidePot}`,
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
    atLeast(sidePots, 100_000, 'assignments produced a side pot');
    atLeast(foldedMoney, 100_000, 'assignments had a folded contribution');
    console.log(`      eligibility: side pots ${sidePots}, folded contributions ${foldedMoney}`);
  });

  test('proved (exhaustive over pot amounts 1..17, every non-empty subset of 6 seats, buttons 0..5)', () => {
    const stubs = [0, 1, 2, 3, 4, 5].map((seat) => stubSeat(seat));
    let ties = 0;
    for (let mask = 1; mask < 64; mask += 1) {
      const winners: number[] = [];
      for (let seat = 0; seat < 6; seat += 1) if ((mask & (1 << seat)) !== 0) winners.push(seat);
      for (let button = 0; button < 6; button += 1) {
        const order = leftOfButton(button, 6, winners);
        for (let amount = 1; amount <= 17; amount += 1) {
          ties += 1;
          const awards = awardPots({
            pots: [{ amount, eligibleSeats: winners, capPerSeat: amount, index: 0 }],
            scores: new Map(winners.map((seat) => [seat, 1])),
            seats: stubs,
            buttonSeat: button,
            maxSeats: 6,
          });
          const share = Math.floor(amount / winners.length);
          const extra = new Set(order.slice(0, amount - share * winners.length));
          for (const seat of winners) {
            const award = awards.find((entry) => entry.seat === seat);
            const odd = extra.has(seat) ? 1 : 0;
            assert.equal(
              award?.amount,
              share + odd,
              `button ${button} winners ${winners.join(',')} amount ${amount} seat ${seat}`,
            );
            assert.equal(award?.oddChips, odd);
          }
          assert.equal(
            awards.reduce((sum, award) => sum + award.amount, 0),
            amount,
            `button ${button} amount ${amount} was not fully awarded`,
          );
        }
      }
    }
    assert.equal(ties, 63 * 6 * 17);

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
    atLeast(capped, 40, 'capped calls left chips beyond the stack');
    atLeast(covered, 150, 'covering seats were checked');
    console.log(`      contestable: capped ${capped}, covering ${covered}`);
  });
});

describe('a folded or all-in seat is not priced as if it could act', () => {
  test(`property-tested (${HAND_CASES} hands, ${SEED_LABEL})`, () => {
    let foldedOwed = 0;
    let sittingOwed = 0;
    let actorPriced = 0;
    let allInCalls = 0;
    let plainCalls = 0;
    eachPlayedHand((hand) => {
      if (hand.refused !== null) return;
      for (const state of hand.states) {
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
          if (seat.status !== 'active' && rawCall(state, seat) > 0) {
            if (seat.status === 'folded') foldedOwed += 1;
            if (seat.status === 'sittingOut') sittingOwed += 1;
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
    atLeast(foldedOwed, 50, 'folded seats still owed a raw price, so dropping the status check would pass');
    atLeast(sittingOwed, 20, 'sitting-out seats owed a raw price');
    atLeast(actorPriced, 150, 'prices shown to the seat that was acting');
    atLeast(allInCalls, 40, 'calls took the rest of a stack');
    atLeast(plainCalls, 80, 'calls left chips behind');
    console.log(
      `      price: folded owed ${foldedOwed}, sitting out ${sittingOwed}, actor priced ${actorPriced}, ` +
        `all-in calls ${allInCalls}, partial calls ${plainCalls}`,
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
    assert.equal(minimumRaiseTo(reopened), 220 + 90);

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
      const tally = { decisions: 0, summedRandom: 0, summedTargeted: 0, singleRandom: 0, singleTargeted: 0 };
      const inspect = (hand: PlayedHand, targeted: boolean): { summed: number; single: number } => {
        let summed = 0;
        let single = 0;
        if (hand.refused !== null) return { summed, single };
        for (const state of hand.states) {
          if (state.toAct === null) continue;
          const actor = state.seats.find((seat) => seat.seat === state.toAct);
          if (actor === undefined) continue;
          tally.decisions += 1;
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
          const offered = legalActions(state, actor.seat).some(
            (action) => action.type === 'bet' || action.type === 'raise',
          );
          assert.equal(offered, raiseOfferedOracle(state, actor), `seed ${hand.seed}: raise offer`);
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

      // Seeds 1..200 reached the summed-short clause 0 times. The floor is the targeted grid, twice per draw.
      atLeast(tally.decisions, 1, 'decisions were checked');
      atLeast(SHORT_PAIR_DRAWS.length, 53, 'targeted short pairs');
      atLeast(SINGLE_SHORT_DRAWS.length, 27, 'targeted single shorts');
      atLeast(tally.summedTargeted, 106, 'decisions reopened because short all-ins added to a full raise');
      atLeast(tally.singleTargeted, 54, 'decisions faced one short all-in and stayed closed');
      atLeast(tally.singleRandom, 3, 'random decisions faced one short all-in and stayed closed');
      console.log(
        `      raises: decisions ${tally.decisions}, summed shorts random ${tally.summedRandom} ` +
          `targeted ${tally.summedTargeted}, single shorts random ${tally.singleRandom} ` +
          `targeted ${tally.singleTargeted}`,
      );
    },
  );
});

describe('betting closes when no further chip can move', () => {
  test('proved (exhaustive over the four shapes: one contender, all all-in, matched lone stack, short lone stack)', () => {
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
    atLeast(checks, 40, 'free timeouts were checks');
    atLeast(folds, 150, 'priced timeouts were folds');
    atLeast(timeouts, 200, 'timeouts were considered');
    atLeast(closedAlone, 8, 'frames had one contender, so the hand is closed');
    atLeast(closedAllIn, 20, 'frames had everyone all-in');
    atLeast(closedMatched, 40, 'frames had one matched stack against all-ins');
    atLeast(openShort, 30, 'frames had one stack still short of the bet');
    console.log(
      `      close: timeouts ${timeouts} (check ${checks}, fold ${folds}), alone ${closedAlone}, ` +
        `all-in ${closedAllIn}, matched ${closedMatched}, short ${openShort}`,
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
    eachPlayedHand((hand) => {
      if (hand.refused !== null) return;
      let previousStreet: HandState['street'] | null = null;
      for (const state of hand.states) {
        if (state.toAct !== null) {
          const actor = state.seats.find((seat) => seat.seat === state.toAct);
          assert.ok(actor !== undefined, `seed ${hand.seed}: toAct ${state.toAct} is missing`);
          assert.equal(actor.status, 'active', `seed ${hand.seed}: toAct is ${actor.status}`);
          assert.equal(owesOracle(state, actor), true, `seed ${hand.seed}: toAct owes nothing`);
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
          if (state.street === 'preflop' && occupiedSeats(state).length === 2 && state.toAct !== null) {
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
    atLeast(headsUpOpener, 8, 'heads-up hands were dealt');
    atLeast(streetsOpened, HAND_CASES / 2 + 1, 'streets opened');
    atLeast(openerNotNaive, 80, 'streets opened on a seat other than button-plus-two');
    console.log(
      `      order: streets ${streetsOpened}, heads-up ${headsUpOpener}, not button+2 ${openerNotNaive}`,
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

function leftOfButton(button: number, maxSeats: number, winners: readonly number[]): number[] {
  const order: number[] = [];
  for (let step = 1; step <= maxSeats; step += 1) {
    const seat = (button + step) % maxSeats;
    if (winners.includes(seat)) order.push(seat);
  }
  return order;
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
