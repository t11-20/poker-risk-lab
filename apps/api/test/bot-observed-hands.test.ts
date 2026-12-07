/**
 * A bot folds each completed hand into its opponent model once, and keeps only the last hand id to
 * do it, so its dedupe state does not grow with the life of the room.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OpponentModel } from '@prl/poker-ai';
import { createSecureRandom } from '@prl/poker-engine';
import { BotRunner, seedFor } from '../src/rooms/bots.ts';
import { LiveTable, type TableNotice } from '../src/rooms/table.ts';
import { createManualClock } from '../src/rooms/timers.ts';

const HANDS = 60;
const BOT_IDS = ['usr_bot0', 'usr_bot1'] as const;

interface BotInternals {
  readonly model: OpponentModel;
  readonly lastObservedHandId: string | null;
}

describe('BotRunner observed hands', () => {
  it('counts every hand exactly once through repeated notices, holding one hand id', async () => {
    const clock = createManualClock();
    const problems: string[] = [];
    let handCount = 0;
    const table = new LiveTable({
      roomId: 'room_observed',
      config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 2, actionTimeoutSeconds: 30 },
      clock,
      random: createSecureRandom(),
      nextHandId: () => {
        handCount += 1;
        return `hand_observed${handCount}`;
      },
      onProblem: (message) => problems.push(message),
    });

    // The table publishes `handCompleted` once per hand, so a repeat can only be shown by delivering
    // the completing notice to the runner again.
    let botListener: ((notice: TableNotice) => void) | null = null;
    const subscribe = table.subscribe.bind(table);
    table.subscribe = (listener) => {
      botListener = listener;
      return subscribe(listener);
    };
    const runner = new BotRunner({
      table,
      clock,
      thinkingDelayMs: 10,
      onProblem: (message) => problems.push(message),
    });
    assert.ok(botListener !== null, 'the runner subscribed');
    const deliver: (notice: TableNotice) => void = botListener;

    const completed: TableNotice[] = [];
    let seatingAfterSettle = 0;
    table.subscribe((notice) => {
      if (notice.handCompleted) completed.push(notice);
      else if (notice.reason === 'seating' && completed.length > 0 && !table.handInProgress) {
        seatingAfterSettle += 1;
      }
    });

    const seats = [
      { userId: 'usr_bot0', profileId: 'patient-technician' },
      { userId: 'usr_bot1', profileId: 'calling-station' },
    ];
    for (const [seat, { userId, profileId }] of seats.entries()) {
      await table.sit({
        userId,
        displayName: `Bot ${seat}`,
        seat,
        stack: 1_000,
        isBot: true,
        botProfile: profileId,
      });
      runner.add({
        userId,
        seat,
        profileId,
        difficulty: 'educational',
        seed: seedFor('room_observed', seat, 7),
      });
    }
    const bots = (runner as unknown as { bots: Map<string, BotInternals> }).bots;

    for (let hand = 1; hand <= HANDS; hand += 1) {
      // Stacks move every hand, so each restack publishes a seating notice for the settled hand.
      for (const userId of BOT_IDS) await table.restack(userId, 1_000);
      await table.startHand();
      for (let ticks = 0; table.handInProgress && ticks < 1_000; ticks += 1) {
        clock.advance(10);
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.equal(table.handInProgress, false, `hand ${hand} finished`);
      const last = completed.at(-1);
      assert.ok(last !== undefined && last.handId === `hand_observed${hand}`, `hand ${hand} completed`);
      // After a seating notice, so a dedupe that forgets on any other notice is caught; without its
      // actions, which the model rightly refuses for a hand it has completed.
      for (const userId of BOT_IDS) await table.restack(userId, 1_000 + hand);
      const repeat = { ...last, publicActions: [] };
      deliver(repeat);
      deliver(repeat);
    }
    for (const userId of BOT_IDS) await table.restack(userId, 900);

    assert.equal(completed.length, HANDS, 'one completing notice per hand');
    assert.ok(seatingAfterSettle > 0, `seating notices after a settle: ${seatingAfterSettle}`);
    // The model refuses a repeat on its own; the runner's dedupe is what keeps it from being asked.
    assert.deepEqual(problems, [], 'a repeated completion reached an opponent model');
    for (const userId of BOT_IDS) {
      const bot = bots.get(userId);
      assert.ok(bot !== undefined);
      assert.equal(bot.model.snapshot.handsObserved, HANDS, `${userId} counted each hand once`);
      assert.equal(bot.lastObservedHandId, `hand_observed${HANDS}`, `${userId} holds only the last hand id`);
    }
    runner.stop();
  });
});
