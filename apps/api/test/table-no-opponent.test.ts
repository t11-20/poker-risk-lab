/**
 * The web view stops offering a deal once nobody else has chips, but the server stays the authority:
 * a deal it cannot make is refused, never dealt to one seat. Bots are never topped up, so this is
 * where every won match and every emptied bot table ends.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSecureRandom } from '@prl/poker-engine';
import { LiveTable } from '../src/rooms/table.ts';
import { systemClock } from '../src/rooms/timers.ts';

function heads(): LiveTable {
  let count = 0;
  return new LiveTable({
    roomId: 'room_no_opponent',
    config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 2, actionTimeoutSeconds: 30 },
    clock: systemClock,
    random: createSecureRandom(),
    nextHandId: () => {
      count += 1;
      return `hand_none${count}`;
    },
  });
}

describe('a table with one seat holding chips deals nothing', () => {
  it('refuses the deal once the bot is out of chips, and deals again once both have some', async () => {
    const table = heads();
    try {
      await table.sit({ userId: 'usr_reader', displayName: 'Reader', seat: 0, stack: 2000 });
      await table.sit({ userId: 'usr_bot', displayName: 'Bot', seat: 1, stack: 1000, isBot: true });
      assert.equal(await table.restack('usr_bot', 0), 'applied');
      await assert.rejects(table.startHand(), (error: { code?: string; logDetail?: string }) => {
        assert.equal(error.code, 'illegal_action');
        assert.match(error.logDetail ?? '', /a hand needs two seats with chips; this table has 1/u);
        return true;
      });
      assert.equal(table.handInProgress, false);
      // The control: the same table deals once a second seat has chips.
      assert.equal(await table.restack('usr_bot', 1000), 'applied');
      assert.ok((await table.startHand()).handId.length > 0);
    } finally {
      table.close();
    }
  });
});
