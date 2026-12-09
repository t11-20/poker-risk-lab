import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { redactFor } from '@prl/poker-engine';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { call, deal, play as playHand, raise } from '../../../packages/poker-engine/test/helpers.ts';
import type { LiveTable, TableState } from '../src/lib/use-live-table.ts';
import { importPage, markup } from './page-render.ts';

const { COMPLETED_HAND_VIEW, FLOP_DECISION_VIEW } = await import('../src/fixtures/table.ts');
const play = await importPage<{
  tableViewForSeat?: (table: Pick<TableState, 'seat' | 'view'>) => TableState['view'];
  takeSeatOffer?: (
    live: Pick<LiveTable, 'status' | 'dealingIn' | 'readerSeat'> & {
      table: Pick<TableState, 'revision' | 'seat'>;
      sit: () => void;
    },
  ) => ReactElement | undefined;
}>('../src/app/play/LiveTable.tsx');
const { TableStage } = await importPage<{
  TableStage: (props: {
    status: 'complete';
    view: TableState['view'];
    report: null;
    idleAction?: ReactNode;
  }) => ReactElement;
}>('../src/components/TableStage.tsx');

it('renders a retained finished hand without a viewer plate or HUD after standing', () => {
  assert.ok(play.tableViewForSeat);
  const seated = { seat: 0, view: COMPLETED_HAND_VIEW };
  assert.equal(play.tableViewForSeat(seated), seated.view);
  const view = play.tableViewForSeat({ ...seated, seat: null });
  assert.ok(view !== null);
  assert.equal(view.viewerSeat, null);
  const formerSeat = view.seats.find((seat) => seat.seat === 0);
  assert.equal(formerSeat?.holeCards, null);
  const html = markup(createElement(TableStage, { status: 'complete', view, report: null }));
  assert.match(html, /class="prl-seat__name">Seat 1</u);
  assert.doesNotMatch(html, /prl-seat--self|prl-play__hud|\(you\)/u);
});

it('keeps cards the former viewer showed at showdown', () => {
  assert.ok(play.tableViewForSeat);
  const { state } = deal({ stacks: [100, 100] });
  const settled = playHand(state, [raise(0, 100), call(1)]);
  const view = redactFor(settled, { viewerSeat: 0 });
  const shown = view.result?.showdowns.find(({ seat }) => seat === 0)?.holeCards;
  assert.ok(shown);

  const watching = play.tableViewForSeat({ seat: null, view });
  assert.ok(watching);
  assert.equal(watching.viewerSeat, null);
  const formerSeat = watching.seats.find(({ seat }) => seat === 0);
  assert.equal(formerSeat?.isSelf, false);
  assert.deepEqual(formerSeat?.holeCards, shown);
});

it('leaves a mid-hand view alone while the reader has no seat in the room', () => {
  assert.ok(play.tableViewForSeat);
  assert.equal(play.tableViewForSeat({ seat: null, view: FLOP_DECISION_VIEW }), FLOP_DECISION_VIEW);
});

it('offers the same seat in the finished band as the connection panel', () => {
  assert.ok(play.takeSeatOffer);
  const live = {
    status: 'live' as const,
    dealingIn: false,
    readerSeat: 2,
    table: { revision: 3, seat: null },
    sit: () => undefined,
  };
  const action = play.takeSeatOffer(live);
  assert.ok(action);
  const html = markup(
    createElement(TableStage, {
      status: 'complete',
      view: COMPLETED_HAND_VIEW,
      report: null,
      idleAction: action,
    }),
  );
  assert.match(html, /class="prl-action-bar__idle-action"><button[^>]*>Take seat 3<\/button>/u);
  assert.equal(play.takeSeatOffer({ ...live, readerSeat: null }), undefined);
  assert.equal(play.takeSeatOffer({ ...live, dealingIn: true }), undefined);
  assert.equal(play.takeSeatOffer({ ...live, status: 'reconnecting' }), undefined);
  assert.equal(play.takeSeatOffer({ ...live, table: { ...live.table, seat: 2 } }), undefined);
  assert.equal(play.takeSeatOffer({ ...live, table: { ...live.table, revision: 0 } }), undefined);
});

// The server render never reaches the socket-backed seat transition that wires these props.
const liveTableSource = readFileSync(new URL('../src/app/play/LiveTable.tsx', import.meta.url), 'utf8');
const stageProps = /<TableStage\s+([\s\S]*?)\n\s*\/>/u.exec(liveTableSource)?.[1] ?? '';

it('passes the seat-aware view from LiveTable to the stage', () => {
  assert.match(stageProps, /\bview=\{tableViewForSeat\(table\)\}/u);
});

it('passes the seat offer from LiveTable to the finished stage', () => {
  assert.match(stageProps, /\bidleAction=\{status === 'complete' \? takeSeatOffer\(live\) : undefined\}/u);
});
