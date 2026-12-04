/**
 * A seat a scenario marks as folded is drawn as the live table draws one, because `Seat` takes its
 * words, card row and surface from `status`. Drawn as active, three folded players read as callers.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import { buildPots } from '@prl/poker-engine';
import { scenarioToPlayerView } from '../src/lib/scenario-view.ts';

describe('Lab folded seats', () => {
  const all = scenarios();

  it('gives every seat the status its scenario states', () => {
    let foldedSeen = 0;
    const wrong: string[] = [];
    for (const scenario of all) {
      const table = scenarioToPlayerView(scenario);
      assert.ok(table !== null, `${scenario.id} did not stage`);
      for (const seat of scenario.seats) {
        const expected = seat.folded === true ? 'folded' : 'active';
        if (expected === 'folded') foldedSeen += 1;
        const drawn = table.view.seats.find((view) => view.seat === seat.seat)?.status;
        if (drawn !== expected) wrong.push(`${scenario.id}#${seat.seat} ${seat.label}: ${drawn}`);
      }
    }
    assert.ok(
      foldedSeen >= 18,
      `only ${String(foldedSeen)} folded seat(s) were read; a sweep of nothing passes`,
    );
    assert.deepEqual(wrong, [], 'a seat was drawn with a status its scenario does not state');
  });

  it('leaves folded seats out of the main pot, as the engine does', () => {
    let foldedSeen = 0;
    const wrong: string[] = [];
    for (const scenario of all) {
      const table = scenarioToPlayerView(scenario);
      assert.ok(table !== null, `${scenario.id} did not stage`);
      foldedSeen += scenario.seats.filter((seat) => seat.folded === true).length;
      // A scenario does not say who put in the earlier streets, so every seat contributes alike.
      const [engineMain] = buildPots(
        scenario.seats.map((seat) => ({
          seat: seat.seat,
          committedTotal: 1,
          status: seat.folded === true ? 'folded' : 'active',
        })),
      );
      const shown = table.view.pots[0]?.eligibleSeats;
      if (JSON.stringify(shown) !== JSON.stringify(engineMain?.eligibleSeats)) {
        wrong.push(
          `${scenario.id}: ${JSON.stringify(shown)}, engine ${JSON.stringify(engineMain?.eligibleSeats)}`,
        );
      }
    }
    assert.ok(
      foldedSeen >= 18,
      `only ${String(foldedSeen)} folded seat(s) were read; a sweep of nothing passes`,
    );
    assert.deepEqual(wrong, [], 'a folded seat was made eligible for the main pot');
  });

  it('draws UTG, HJ and CO folded when the button opens', () => {
    const scenario = all.find((entry) => entry.id === 'fl-same-cards-on-the-button');
    assert.ok(scenario !== undefined);
    const table = scenarioToPlayerView(scenario);
    const folded = table?.view.seats.filter((seat) => seat.status === 'folded').map((seat) => seat.position);
    assert.deepEqual(folded, ['UTG', 'HJ', 'CO']);
  });
});
