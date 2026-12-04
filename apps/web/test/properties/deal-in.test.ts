/**
 * Property P16: "Deal me in" never deals for a reader the latest roster shows with no units in front of
 * them, never into a hand in progress, on a socket that is not live, or after a refusal; and it does deal
 * when none of those holds. Exhaustive over every step and every consistent snapshot of the inputs read.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type DealIn,
  type DealInSnapshot,
  dealInStep,
  type TableState,
} from '../../src/lib/use-live-table.ts';

const ME = 'user-reader';
const STEPS: readonly DealIn[] = ['off', 'wantSeat', 'sitSent', 'dealSent'];

function roster(seat: number | null, stack: number): TableState['room'] {
  return {
    id: 'room-1',
    name: 'Bot table',
    maxSeats: 6,
    members: [
      { userId: ME, displayName: 'Reader', seat, stack, isBot: false },
      { userId: 'bot-1', displayName: 'Bot', seat: 1, stack: 1000, isBot: true },
    ],
  } as unknown as TableState['room'];
}

function* snapshots(): Generator<DealInSnapshot> {
  for (const live of [false, true])
    for (const notice of [null, 'refused'])
      for (const revision of [0, 1])
        for (const seat of [null, 0, 2])
          for (const stack of [0, 1, 1000])
            for (const betweenHands of [false, true])
              for (const readerSeat of [null, 2]) {
                yield {
                  live,
                  readerSeat,
                  table: { seat, betweenHands, notice, revision, room: roster(seat, stack), userId: ME },
                } as DealInSnapshot;
              }
}

test('P16: a deal is sent exactly when the reader is seated with units, between hands, live and unrefused (proved (exhaustive over 4 steps x 288 snapshots))', () => {
  const reach = { cases: 0, dealt: 0, refusedAtZero: 0 };
  for (const step of STEPS) {
    for (const seen of snapshots()) {
      const { next, send } = dealInStep(step, seen);
      const table = seen.table;
      const me = table.room?.members.find((member) => member.userId === ME);
      const hasUnits = table.seat !== null && me !== undefined && me.stack > 0;
      const ready = step === 'sitSent' || (step === 'wantSeat' && table.revision > 0);
      const should = seen.live && table.notice === null && table.betweenHands && ready && hasUnits;
      const context = `step ${step}, ${JSON.stringify({ ...seen, table: { ...table, room: me } })}`;
      assert.equal(send?.kind === 'deal', should, context);
      if (send?.kind === 'deal') assert.equal(next, 'dealSent', context);
      reach.cases += 1;
      if (should) reach.dealt += 1;
      const wouldDealButForUnits =
        seen.live && table.notice === null && table.betweenHands && ready && table.seat !== null;
      if (wouldDealButForUnits && !hasUnits) reach.refusedAtZero += 1;
    }
  }
  assert.equal(reach.cases, 4 * 288);
  assert.ok(reach.dealt >= 8, `deals: ${reach.dealt}, floor 8`);
  assert.ok(reach.refusedAtZero >= 4, `seated at 0 where a deal would go: ${reach.refusedAtZero}, floor 4`);
});
