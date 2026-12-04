/**
 * The public action facts a live table hands the bots' opponent models. The simulator and `apps/bot`
 * build theirs from `PlayerView.amountToCall`, so a short stack facing a shove must read the same here.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { PublicActionEvent } from '@prl/poker-ai';
import { createSecureRandom } from '@prl/poker-engine';
import { LiveTable } from '../src/rooms/table.ts';
import { createManualClock } from '../src/rooms/timers.ts';

const DEEP = 'usr_deep';
const SHORT = 'usr_short';
const SHORT_STACK = 50;

it('a short stack facing a shove is recorded facing what it can put in, not the whole bet (REGRESSION)', async () => {
  // The table fed the model `betLevel - committed`: 490 for a seat holding 40 behind.
  let handCount = 0;
  const table = new LiveTable({
    roomId: 'room_facts',
    config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 2, actionTimeoutSeconds: 30 },
    clock: createManualClock(),
    random: createSecureRandom(),
    nextHandId: () => {
      handCount += 1;
      return `hand_facts${handCount}`;
    },
  });
  const facts: PublicActionEvent[] = [];
  table.subscribe((notice) => facts.push(...notice.publicActions));
  await table.sit({ userId: DEEP, displayName: 'Deep', seat: 0, stack: 1_000 });
  await table.sit({ userId: SHORT, displayName: 'Short', seat: 1, stack: SHORT_STACK });
  await table.startHand();

  // The deep seat shoves whenever it may, and the short seat calls, so the short seat faces a bet
  // larger than its stack whichever seat holds the button.
  const owedBeforeActing: { readonly owed: number; readonly gap: number }[] = [];
  for (let guard = 0; guard < 10 && table.handInProgress; guard += 1) {
    const deepView = table.viewFor(DEEP);
    const shortView = table.viewFor(SHORT);
    assert.ok(deepView !== null && shortView !== null);
    const actor = deepView.legalActions.length > 0 ? DEEP : SHORT;
    const view = actor === DEEP ? deepView : shortView;
    if (view.legalActions.length === 0) break;
    const types = view.legalActions.map((entry) => entry.type);
    const shove = view.legalActions.find((entry) => entry.type === 'raise' || entry.type === 'bet');
    let action: Parameters<LiveTable['submitAction']>[1]['action'];
    if (actor === DEEP && shove?.maxTo !== undefined) {
      action = { type: shove.type as 'bet' | 'raise', to: shove.maxTo };
    } else if (types.includes('call')) {
      action = { type: 'call' };
    } else {
      action = { type: 'check' };
    }
    if (actor === SHORT) {
      const own = shortView.seats.find((seat) => seat.isSelf);
      assert.ok(own !== undefined);
      const betLevel = Math.max(...shortView.seats.map((seat) => seat.committedThisStreet));
      owedBeforeActing.push({
        owed: shortView.amountToCall,
        gap: betLevel - own.committedThisStreet,
      });
    }
    await table.submitAction(actor, {
      action,
      actionId: `act_${guard}`,
      expectedSequence: view.actionSequence,
    });
  }

  const shortSeat = table.seatOf(SHORT);
  const shortFacts = facts.filter((fact) => fact.seat === shortSeat);
  assert.equal(shortFacts.length, owedBeforeActing.length, 'one fact per action the short seat took');
  const capped = owedBeforeActing.filter((entry) => entry.gap > entry.owed);
  assert.ok(capped.length > 0, 'the short seat faced a bet larger than its stack at least once');
  for (const [index, entry] of owedBeforeActing.entries()) {
    assert.equal(shortFacts[index]?.toCall, entry.owed, `short seat's action ${index}`);
  }
  table.close();
});
