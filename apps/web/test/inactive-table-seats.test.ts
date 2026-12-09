import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { RoomMember, RoomSummary } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const { FLOP_DECISION_VIEW } = await import('../src/fixtures/table.ts');
const { TableStage } = await importPage<{
  TableStage: (props: {
    status: string;
    view: typeof FLOP_DECISION_VIEW | null;
    report: null;
    roster: { room: Pick<RoomSummary, 'maxSeats' | 'members'>; viewerId: string | null };
  }) => ReactElement;
}>('../src/components/TableStage.tsx');

const bot: RoomMember = {
  userId: 'fixture-bot-1',
  displayName: 'Patient Technician 1',
  seat: 1,
  stack: 0,
  isBot: true,
  botProfile: null,
  botDifficulty: null,
  connected: true,
  awaitingBigBlind: false,
};
const members = [
  bot,
  {
    ...bot,
    userId: 'fixture-bot-2',
    seat: 2,
    displayName: 'Calling Station',
    stack: 1000,
    awaitingBigBlind: true,
  },
  { ...bot, userId: 'guest', seat: null, displayName: 'Watcher', isBot: false },
  { ...bot, userId: 'fixture-user', seat: 0, displayName: 'Reader', isBot: false },
];
const roster = { room: { maxSeats: 6, members }, viewerId: 'fixture-user' };

it('keeps occupied chairs missing from the hand visible with their roster status and stack', () => {
  const view = {
    ...FLOP_DECISION_VIEW,
    seats: FLOP_DECISION_VIEW.seats.filter(({ seat }) => seat !== 1 && seat !== 2),
  };
  const html = markup(createElement(TableStage, { status: 'ready', view, report: null, roster }));
  const inactive = [...html.matchAll(/<li class="prl-seat prl-seat--sitting-out"[^>]*>[\s\S]*?<\/li>/gu)].map(
    ([plate]) => plate,
  );
  assert.equal(inactive.length, 2);
  assert.match(
    inactive[0] ?? '',
    /data-slot="left-low".*?Patient Technician 1<.*?prl-seat__stat-value">0<.*?prl-seat__status">busted</u,
  );
  assert.match(
    inactive[1] ?? '',
    /data-slot="left-high".*?Calling Station<.*?prl-seat__stat-value">1,000<.*?prl-seat__status">sitting out</u,
  );
  assert.doesNotMatch(inactive.join(''), /prl-seat__cards|prl-badge--dealer|tabindex|<button/u);
  assert.doesNotMatch(html, /Watcher/u);
  assert.match(html, /prl-seat__stat-value">970</u);
});

it('marks a busted seat and a seat waiting for the big blind before a deal', () => {
  const html = markup(createElement(TableStage, { status: 'undealt', view: null, report: null, roster }));
  assert.match(html, /prl-seat__name">Patient Technician 1<.*?prl-seat__status">busted</u);
  assert.match(html, /prl-seat__name">Calling Station<.*?prl-seat__status">sitting out</u);
});
