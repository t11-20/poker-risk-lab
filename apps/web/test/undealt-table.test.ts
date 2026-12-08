import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RoomSummary, WsServerMessage } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const { COMPLETED_HAND_VIEW, FLOP_DECISION_VIEW } = await import('../src/fixtures/table.ts');
const { EMPTY_TABLE_STATE, tableReducer } = await import('../src/lib/use-live-table.ts');
type Table = typeof EMPTY_TABLE_STATE;
type View = Table['view'];

const userId = 'usr_reader';
const room: RoomSummary = {
  id: 'room_practice',
  name: 'Practice table',
  ownerUserId: userId,
  maxSeats: 6,
  smallBlind: 5,
  bigBlind: 10,
  ante: 0,
  startingStack: 1000,
  actionTimeoutSeconds: 60,
  status: 'open',
  visibility: 'invite_only',
  members: [],
  createdAt: '2026-01-01T00:00:00Z',
};

function frame(table: Table, message: WsServerMessage): Table {
  return tableReducer(table, { kind: 'frame', frame: message });
}

function welcome(table = EMPTY_TABLE_STATE): Table {
  return frame(table, {
    type: 'welcome',
    clientNonce: 'reload',
    protocolVersion: 1,
    userId,
    seat: null,
    room,
    serverTimeMs: 0,
  });
}

function snapshot(table: Table, view: View): Table {
  return frame(table, { type: 'state', view, room, deadlineMs: null, serverTimeMs: 0, revision: 1 });
}

const liveModule = await importPage<{
  stageStatusOf?: (live: { phase: 'ready'; status: 'live'; closed: null; table: Table }) => string;
}>('../src/app/play/LiveTable.tsx');
const { TableStage } = await importPage<{
  TableStage: (props: { status: string; view: View; report: null; idleMessage?: string }) => ReactElement;
}>('../src/components/TableStage.tsx');

describe('the first table snapshot after a reload', () => {
  it('distinguishes a welcome from undealt, active and finished snapshots', () => {
    const { stageStatusOf } = liveModule;
    assert.ok(stageStatusOf);
    const status = (table: Table) => stageStatusOf({ phase: 'ready', status: 'live', closed: null, table });
    const welcomed = welcome();
    assert.equal(status(welcomed), 'loading');
    assert.equal(status(snapshot(welcomed, null)), 'undealt');
    assert.equal(status(snapshot(welcomed, FLOP_DECISION_VIEW)), 'ready');
    assert.equal(status(snapshot(welcomed, COMPLETED_HAND_VIEW)), 'complete');
  });

  it('replaces an old hand when the new socket sends an authoritative null view', () => {
    const inHand = snapshot(welcome(), FLOP_DECISION_VIEW);
    const undealt = snapshot(welcome(inHand), null);
    assert.equal(undealt.view, null);
    assert.equal(undealt.betweenHands, true);
    assert.equal(undealt.turnAnnouncement, '');
  });

  it('draws the empty felt with the relevant next step and no waiting message', () => {
    for (const idleMessage of ['Deal the first hand when ready.', 'Take a seat to be dealt in.']) {
      const html = markup(
        createElement(TableStage, { status: 'undealt', view: null, report: null, idleMessage }),
      );
      assert.match(html, /class="prl-play__idle-table"/u);
      assert.match(html, /No hand dealt yet/u);
      assert.ok(html.includes(idleMessage));
      assert.doesNotMatch(html, /Waiting for the table\.|>You<|No table yet/u);
    }
  });
});
