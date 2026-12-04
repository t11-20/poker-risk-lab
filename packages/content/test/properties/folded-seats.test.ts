/**
 * Property P04: a seat that has folded is not an opponent who can call. The oracle is the same spot with
 * every folded seat removed and its chips this street moved into the pot it already joined, so a folded
 * seat that changes the situation in any other way fails, whatever its stack.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scenario, ScenarioSeat } from '@prl/contracts';
import { content, readSituation } from '../../src/index.ts';

const VARIANTS = 12;
const SEED_FIRST = 41001;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const below = (next: () => number, bound: number): number => Math.floor(next() * bound);

/** Folded seats' stacks redrawn from 0 to a million, and one more folded seat when a chair is free. */
function variant(scenario: Scenario, next: () => number): Scenario {
  const committed = { ...(scenario.committedThisStreet ?? {}) };
  const hero = scenario.seats.find((seat) => seat.isHero === true);
  const matched = (hero === undefined ? 0 : (committed[hero.seat] ?? 0)) + scenario.toCall;
  const seats: ScenarioSeat[] = scenario.seats.map((seat) =>
    seat.folded === true ? { ...seat, stack: below(next, 1_000_001) } : seat,
  );
  const free = [0, 1, 2, 3, 4, 5].filter((chair) => !seats.some((seat) => seat.seat === chair));
  if (free.length > 0 && below(next, 4) !== 0) {
    const chair = free[below(next, free.length)] as number;
    seats.push({ seat: chair, label: `F${chair}`, stack: below(next, 1_000_001), folded: true });
    const put = below(next, matched + 1);
    if (put > 0) committed[chair] = put;
  }
  return { ...scenario, seats, committedThisStreet: committed };
}

/** The same spot with nobody folded at the table: their chips stay in the middle, their seats go. */
function withoutFolded(scenario: Scenario): Scenario {
  const committed = scenario.committedThisStreet ?? {};
  const folded = scenario.seats.filter((seat) => seat.folded === true);
  const stayed: Record<number, number> = {};
  for (const seat of scenario.seats) {
    const put = committed[seat.seat];
    if (seat.folded !== true && put !== undefined) stayed[seat.seat] = put;
  }
  return {
    ...scenario,
    seats: scenario.seats.filter((seat) => seat.folded !== true),
    potBeforeStreet:
      scenario.potBeforeStreet + folded.reduce((sum, seat) => sum + (committed[seat.seat] ?? 0), 0),
    committedThisStreet: stayed,
  };
}

test(`P04: a folded seat, at any stack and with any chips out, changes nothing about the spot but the pot it paid into (property-tested, every shipped scenario x ${VARIANTS} variants, seeds ${SEED_FIRST}..)`, () => {
  const reach = { variants: 0, foldedSeats: 0, deepFolded: 0, foldedWithChipsOut: 0 };
  for (const [index, scenario] of content().scenarios.entries()) {
    for (let round = 0; round < VARIANTS; round += 1) {
      const seed = SEED_FIRST + index * VARIANTS + round;
      const changed = variant(scenario, mulberry32(seed));
      const context = `${scenario.id}, seed ${seed}`;
      assert.deepEqual(readSituation(changed), readSituation(withoutFolded(changed)), context);
      const folded = changed.seats.filter((seat) => seat.folded === true);
      const live = changed.seats.filter((seat) => seat.isHero !== true && seat.folded !== true);
      const deepest = Math.max(...live.map((seat) => seat.stack));
      reach.variants += 1;
      if (folded.length > 0) reach.foldedSeats += 1;
      if (folded.some((seat) => seat.stack > deepest)) reach.deepFolded += 1;
      if (folded.some((seat) => (changed.committedThisStreet?.[seat.seat] ?? 0) > 0)) {
        reach.foldedWithChipsOut += 1;
      }
    }
  }
  assert.ok(reach.variants >= 400, `variants: ${reach.variants}, floor 400`);
  assert.ok(
    reach.deepFolded >= 200,
    `a folded seat deeper than every live one: ${reach.deepFolded}, floor 200`,
  );
  assert.ok(
    reach.foldedWithChipsOut >= 100,
    `a folded seat with chips out this street: ${reach.foldedWithChipsOut}, floor 100`,
  );
});
