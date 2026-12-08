/**
 * What each plate says once a hand has settled. "Won" is read from the pot awards and never from a net
 * change; a net is worded as one. Rendered through `PokerTable`, because the live table, the fixtures and
 * the replay each reach the plates by a different prop.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { seatResultsFromNets, seatResultsFromPots, seatResultText } from '../src/seat-results.ts';
import type { PlayerView, SeatStatus } from '../src/view-types.ts';
import { loadComponent } from './support/render-component.ts';

/** The side-pot hand of the play fixture: hero all in for 300, two callers of 600, a dead small blind. */
const POTS = [
  { amount: 905, eligibleSeats: [0, 3, 4], capPerSeat: 300, index: 0 },
  { amount: 600, eligibleSeats: [3, 4], capPerSeat: 600, index: 1 },
];
const AWARDS = [
  { potIndex: 0, seat: 0, amount: 905 },
  { potIndex: 1, seat: 3, amount: 600 },
];
const NETS = { 0: 605, 1: 0, 2: 0, 3: 0, 4: -600, 5: -5 };

describe('seat results from the awards', () => {
  it('says each winner won the pots it took, though the side-pot winner broke even', () => {
    const results = seatResultsFromPots({ pots: POTS, awards: AWARDS, netBySeat: NETS });
    assert.deepEqual(results[0], { kind: 'won', amount: 905 });
    assert.deepEqual(results[3], { kind: 'won', amount: 600 });
    assert.deepEqual(results[4], { kind: 'lost', amount: 600 });
    assert.deepEqual(results[5], { kind: 'lost', amount: 5 });
    assert.equal(results[1], undefined);
  });

  it('does not count an uncalled bet that went back as a win, as the hand-end note does not', () => {
    // Seat 1 bet 200 into a caller of 50: the top 150 is a pot only seat 1 could win, and goes back.
    const results = seatResultsFromPots({
      pots: [
        { amount: 100, eligibleSeats: [0, 1], capPerSeat: 50, index: 0 },
        { amount: 150, eligibleSeats: [1], capPerSeat: 200, index: 1 },
      ],
      awards: [
        { potIndex: 0, seat: 1, amount: 100 },
        { potIndex: 1, seat: 1, amount: 150 },
      ],
      netBySeat: { 0: -50, 1: 50 },
    });
    assert.deepEqual(results[1], { kind: 'won', amount: 100 });
    assert.deepEqual(results[0], { kind: 'lost', amount: 50 });
  });
});

describe('seat results from nets alone', () => {
  it('words a net as gained, lost or broke even, never as won', () => {
    const results = seatResultsFromNets(NETS);
    assert.equal(seatResultText(results[0] ?? { kind: 'even' }), 'gained 605');
    assert.equal(seatResultText(results[4] ?? { kind: 'even' }), 'lost 600');
    assert.equal(seatResultText(results[3] ?? { kind: 'won', amount: 1 }), 'broke even');
    assert.equal(seatResultText({ kind: 'won', amount: 1505 }), 'won 1,505');
  });
});

function seat(index: number, status: SeatStatus, committedTotal: number): PlayerView['seats'][number] {
  return {
    seat: index,
    playerId: `p${index}`,
    stack: 1000,
    committedThisStreet: 0,
    committedTotal,
    status,
    position: null,
    holeCards: null,
    isSelf: index === 0,
    isButton: false,
    isToAct: false,
  } as PlayerView['seats'][number];
}

function settled(street: PlayerView['street'], result: unknown): PlayerView {
  return {
    handId: 'hand-1',
    roomId: 'room-1',
    handNumber: 13,
    config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 6, actionTimeoutSeconds: 60 },
    street,
    board: [0, 1, 2, 3, 4],
    buttonSeat: 4,
    seats: [
      seat(0, 'allIn', 300),
      seat(1, 'folded', 0),
      seat(2, 'folded', 0),
      seat(3, 'active', 600),
      seat(4, 'active', 600),
      seat(5, 'folded', 5),
    ],
    toAct: null,
    betLevel: 0,
    minimumRaiseTo: 10,
    potTotal: 1505,
    pots: POTS,
    forcedBets: [],
    actions: [],
    actionSequence: 0,
    legalActions: [],
    amountToCall: 0,
    result,
    viewerSeat: 0,
  } as unknown as PlayerView;
}

interface TableProps {
  readonly view: PlayerView;
  readonly seatResults?: unknown;
  readonly terminalOutcome?: string;
}

async function statuses(props: TableProps): Promise<readonly string[]> {
  const PokerTable = await loadComponent<TableProps>('components/PokerTable', 'PokerTable');
  const markup = renderToStaticMarkup(createElement(PokerTable, props));
  return [...markup.matchAll(/<p class="prl-seat__status"[^>]*>([^<]*)<\/p>/gu)].map((m) => m[1] ?? '');
}

const LIVE_RESULT = { showdowns: [{ seat: 0 }], pots: POTS, awards: AWARDS, netBySeat: NETS };

describe('the plates of a settled table', () => {
  it('read the live result: who won, who lost, and folded seats unchanged', async () => {
    // DOM order: opponents from seat 1, then the viewer.
    assert.deepEqual(await statuses({ view: settled('complete', LIVE_RESULT) }), [
      'folded',
      'folded',
      'won 600',
      'lost 600',
      'folded',
      'won 905',
    ]);
  });

  it('take a replay’s nets when its result is null, and say them as nets', async () => {
    const lines = await statuses({
      view: settled('complete', null),
      seatResults: seatResultsFromNets(NETS),
      terminalOutcome: 'showdown',
    });
    assert.deepEqual(lines, ['folded', 'folded', 'broke even', 'lost 600', 'folded', 'gained 605']);
  });

  it('keep the past-tense status when nothing says how the hand ended', async () => {
    const lines = await statuses({ view: settled('complete', null) });
    assert.deepEqual(lines, ['folded', 'folded', 'stayed in', 'stayed in', 'folded', 'went all in']);
  });

  it('say nothing of a result before the pot is awarded', async () => {
    const lines = await statuses({ view: settled('showdown', null), seatResults: seatResultsFromNets(NETS) });
    assert.ok(!lines.some((line) => /won|lost|gained|even/u.test(line)), lines.join(' | '));
  });
});
