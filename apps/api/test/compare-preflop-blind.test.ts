/**
 * The history the profiles read in `POST /legends/compare` logs only voluntary chips. Preflop the
 * opponent's chips up to the big blind are the forced blind, so a profile facing only the blind is not
 * facing aggression; above it, the opponent raised.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scenarios } from '@prl/content';
import { parseCards, redactFor } from '@prl/poker-engine';
import { buildHypotheticalState, type HypotheticalSpot } from '../src/rooms/bots.ts';
import { spotFromScenario } from '../src/routes/rooms.ts';

interface Logged {
  readonly seat: number;
  readonly type: string;
  readonly to: number | null;
}

function logged(spot: HypotheticalSpot): readonly Logged[] {
  return redactFor(buildHypotheticalState(spot), { viewerSeat: 0 }).actions.map((entry) => ({
    seat: entry.seat,
    type: entry.action.type,
    to: 'to' in entry.action ? entry.action.to : null,
  }));
}

test('every preflop catalogue scenario logs the opponent only for chips above the big blind', () => {
  const reached = { preflop: 0, blindOnlyNothingIn: 0, raised: 0 };
  const wrong: string[] = [];
  for (const scenario of scenarios()) {
    if (scenario.street !== 'preflop') continue;
    reached.preflop += 1;
    // Read off the table as a player would: the most any live opponent has put in, against the blind.
    const committed = scenario.committedThisStreet ?? {};
    const hero = scenario.seats.find((seat) => seat.isHero === true);
    assert.ok(hero !== undefined);
    const facing = Math.max(
      0,
      ...scenario.seats
        .filter((seat) => seat.isHero !== true && seat.folded !== true)
        .map((seat) => committed[seat.seat] ?? 0),
    );
    const expected = facing > scenario.bigBlind ? [{ seat: 1, type: 'raise', to: facing }] : [];
    if (facing > scenario.bigBlind) reached.raised += 1;
    else if ((committed[hero.seat] ?? 0) === 0 && scenario.toCall > 0) reached.blindOnlyNothingIn += 1;
    const actual = logged(spotFromScenario(scenario.id));
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      wrong.push(`${scenario.id}: ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
  }
  assert.deepEqual(wrong, [], 'logged unlike the table');
  assert.ok(reached.preflop >= 6, `preflop scenarios: ${reached.preflop}, floor 6`);
  assert.ok(reached.blindOnlyNothingIn >= 2, `blind only, hero nothing in: ${reached.blindOnlyNothingIn}`);
  assert.ok(reached.raised >= 2, `raised above the blind: ${reached.raised}, floor 2`);
});

const BIG_BLIND = 20;

function spot(
  street: HypotheticalSpot['street'],
  toCall: number,
  heroCommittedThisStreet: number,
): HypotheticalSpot {
  const board = { preflop: '', flop: 'Kd 7h 2h', turn: 'Kd 7h 2h 4c', river: 'Kd 7h 2h 4c 9s' }[street];
  const prior = street === 'preflop' ? 0 : 100;
  return {
    heroCards: parseCards('AhJh'),
    board: parseCards(board),
    street,
    pot: prior + toCall + 2 * heroCommittedThisStreet,
    toCall,
    heroCommittedThisStreet,
    heroStack: 1000,
    opponentStack: 1000,
    bigBlind: BIG_BLIND,
  };
}

test('preflop, the blind is not an action at the boundary, with or without hero chips in', () => {
  assert.deepEqual(logged(spot('preflop', 0, 0)), []);
  assert.deepEqual(logged(spot('preflop', 10, 0)), []);
  assert.deepEqual(logged(spot('preflop', BIG_BLIND, 0)), []);
  assert.deepEqual(logged(spot('preflop', BIG_BLIND + 1, 0)), [{ seat: 1, type: 'raise', to: 21 }]);
  assert.deepEqual(logged(spot('preflop', 10, 10)), []);
  // The call is under a blind, but the bet level is over it: a raise.
  assert.deepEqual(logged(spot('preflop', 10, 15)), [{ seat: 1, type: 'raise', to: 25 }]);
});

test('after the flop, any chips the opponent put in are a bet, however small', () => {
  for (const street of ['flop', 'turn', 'river'] as const) {
    assert.deepEqual(logged(spot(street, 0, 0)), [], street);
    assert.deepEqual(logged(spot(street, 10, 0)), [{ seat: 1, type: 'bet', to: 10 }], street);
    assert.deepEqual(logged(spot(street, BIG_BLIND, 0)), [{ seat: 1, type: 'bet', to: 20 }], street);
    assert.deepEqual(
      logged(spot(street, 10, 5)),
      [
        { seat: 0, type: 'bet', to: 5 },
        { seat: 1, type: 'raise', to: 15 },
      ],
      street,
    );
  }
});
