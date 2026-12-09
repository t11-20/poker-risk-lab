import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { RoomMember, RoomSummary } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const { COMPLETED_HAND_VIEW, FLOP_DECISION_VIEW } = await import('../src/fixtures/table.ts');
const { TableStage } = await importPage<{
  TableStage: (props: {
    status: string;
    view: typeof FLOP_DECISION_VIEW | null;
    report: null;
    roster?: { room: Pick<RoomSummary, 'maxSeats' | 'members'>; viewerId: string | null };
    seatNames?: Readonly<Record<number, string>>;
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
  {
    ...bot,
    userId: 'fixture-bot-3',
    seat: 3,
    displayName: 'Resumed Regular',
    stack: 1000,
    awaitingBigBlind: false,
  },
  { ...bot, userId: 'guest', seat: null, displayName: 'Watcher', isBot: false },
  { ...bot, userId: 'fixture-user', seat: 0, displayName: 'Reader', isBot: false },
];
const roster = { room: { maxSeats: 6, members }, viewerId: 'fixture-user' };
const completedWithFreeChair = {
  ...COMPLETED_HAND_VIEW,
  seats: COMPLETED_HAND_VIEW.seats.filter(({ seat }) => seat !== 1),
};

const newcomer = { ...bot, userId: 'newcomer', seat: 3, displayName: 'Newcomer', isBot: false };
const reusedChair = {
  roster: { room: { maxSeats: 6, members: [newcomer] }, viewerId: 'fixture-user' },
  seatNames: { 3: newcomer.displayName },
  report: null,
};

function namedSeats(view: typeof COMPLETED_HAND_VIEW) {
  return view.seats.map((seat) => (seat.seat === 3 ? { ...seat, displayName: 'Dealt regular' } : seat));
}

function seatPlates(html: string): readonly string[] {
  return [...html.matchAll(/<li class="prl-seat[^>]*>[\s\S]*?<\/li>/gu)].map(([plate]) => plate);
}

function dataSlots(html: string): readonly string[] {
  return [...html.matchAll(/data-slot="([^"]+)"/gu)].map((match) => match[1] ?? '');
}

it('keeps occupied chairs missing from the hand visible with their roster status and stack', () => {
  const view = {
    ...FLOP_DECISION_VIEW,
    seats: FLOP_DECISION_VIEW.seats.filter(({ seat }) => seat !== 1 && seat !== 2 && seat !== 3),
  };
  const html = markup(createElement(TableStage, { status: 'ready', view, report: null, roster }));
  const inactive = [...html.matchAll(/<li class="prl-seat prl-seat--sitting-out"[^>]*>[\s\S]*?<\/li>/gu)].map(
    ([plate]) => plate,
  );
  assert.equal(inactive.length, 3);
  assert.match(
    inactive[0] ?? '',
    /data-slot="left-low".*?Patient Technician 1<.*?prl-seat__stat-value">0<.*?prl-seat__status">busted</u,
  );
  assert.match(inactive[1] ?? '', /data-slot="left-high"/u);
  assert.match(inactive[1] ?? '', /Calling Station</u);
  assert.match(inactive[1] ?? '', /prl-seat__stat-value">1,000</u);
  assert.match(inactive[1] ?? '', /prl-seat__status">sitting out</u);
  assert.match(
    inactive[2] ?? '',
    /data-slot="top".*?Resumed Regular<.*?prl-seat__stat-value">1,000<.*?prl-seat__status">sitting out</u,
  );
  assert.doesNotMatch(inactive.join(''), /prl-seat__cards|prl-badge--dealer|tabindex|<button/u);
  assert.doesNotMatch(html, /Watcher/u);
  assert.match(html, /prl-seat__stat-value">970</u);
});

it('keeps the compact ring when the roster has nobody outside the hand', () => {
  const view = {
    ...FLOP_DECISION_VIEW,
    seats: FLOP_DECISION_VIEW.seats.filter(({ seat }) => seat <= 2),
  };
  const compactMembers = [
    ...view.seats.map((seat) => ({
      ...bot,
      userId: `compact-${seat.seat}`,
      seat: seat.seat,
      displayName: `Compact ${seat.seat + 1}`,
      stack: seat.stack,
      isBot: seat.seat !== 0,
    })),
    { ...bot, userId: 'compact-watcher', seat: null, displayName: 'Watcher' },
  ];
  const compactRoster = { room: { maxSeats: 6, members: compactMembers }, viewerId: 'compact-0' };
  const withRoster = markup(
    createElement(TableStage, { status: 'ready', view, report: null, roster: compactRoster }),
  );
  const withoutRoster = markup(createElement(TableStage, { status: 'ready', view, report: null }));

  assert.deepEqual(dataSlots(withRoster), ['left-high', 'right-high', 'hero']);
  assert.deepEqual(dataSlots(withRoster), dataSlots(withoutRoster));
});

it('starts the full ring at a seated reader the hand has not dealt in', () => {
  const view = {
    ...FLOP_DECISION_VIEW,
    viewerSeat: null,
    seats: FLOP_DECISION_VIEW.seats
      .filter(({ seat }) => seat !== 3)
      .map((seat) => ({ ...seat, isSelf: false, holeCards: null, isToAct: false })),
  };
  const ringBots = [0, 1, 2, 4, 5].map((seat) => ({
    ...bot,
    userId: `ring-bot-${seat}`,
    seat,
    displayName: `Ring bot ${seat + 1}`,
    stack: 1000,
  }));
  const ringRoster = {
    room: {
      maxSeats: 6,
      members: [
        ...ringBots,
        {
          ...bot,
          userId: 'ring-reader',
          seat: 3,
          displayName: 'Reader',
          stack: 1250,
          isBot: false,
          awaitingBigBlind: true,
        },
      ],
    },
    viewerId: 'ring-reader',
  };
  const html = markup(createElement(TableStage, { status: 'ready', view, report: null, roster: ringRoster }));
  const plates = seatPlates(html);
  const heroPlate = plates.find((plate) => plate.includes('data-slot="hero"')) ?? '';
  const topPlate = plates.find((plate) => plate.includes('data-slot="top"')) ?? '';

  assert.match(heroPlate, /^<li class="prl-seat prl-seat--sitting-out"/u);
  assert.match(heroPlate, /Reader<span[^>]*> \(you\)<\/span>/u);
  assert.match(heroPlate, /prl-seat__avatar[^>]*>4<\/span>/u);
  assert.match(heroPlate, /prl-seat__status">sitting out</u);
  assert.match(topPlate, /Seat 1/u);
});

it('does not draw a reader who changed chairs once in the hand and once outside it', () => {
  const reseatedRoster = {
    room: {
      maxSeats: 6,
      members: [
        { ...bot, userId: 'newcomer', seat: 0, displayName: 'Newcomer', isBot: false },
        { ...bot, userId: 'fixture-user', seat: 1, displayName: 'Reader', isBot: false },
      ],
    },
    viewerId: 'fixture-user',
  };
  const html = markup(
    createElement(TableStage, {
      status: 'complete',
      view: completedWithFreeChair,
      report: null,
      roster: reseatedRoster,
      seatNames: { 0: 'Newcomer', 1: 'Reader' },
    }),
  );

  assert.equal((html.match(/\(you\)/gu) ?? []).length, 1);
  const heroName = html.match(/prl-table__hero.*?prl-seat__name">([^<]*)/u)?.[1];
  assert.equal(heroName, 'Reader');
  assert.equal(seatPlates(html).filter((plate) => plate.includes('prl-seat--sitting-out')).length, 0);
});

it('draws a re-seated opponent exactly once while the completed hand remains visible', () => {
  const movedOpponent = { ...bot, userId: 'fixture-bot-3', seat: 1, displayName: 'Moved opponent' };
  const html = markup(
    createElement(TableStage, {
      status: 'complete',
      view: completedWithFreeChair,
      report: null,
      roster: { room: { maxSeats: 6, members: [movedOpponent] }, viewerId: 'fixture-user' },
      seatNames: { 1: movedOpponent.displayName },
    }),
  );

  const plates = seatPlates(html).filter((plate) => plate.includes('prl-seat__name">Moved opponent<'));
  assert.equal(plates.length, 1, 'the moved opponent should get exactly one plate');
  assert.doesNotMatch(plates[0] ?? '', /prl-seat--sitting-out/u);
});

it('labels a completed plate with the dealt player after a newcomer takes the chair', () => {
  const view = { ...COMPLETED_HAND_VIEW, seats: namedSeats(COMPLETED_HAND_VIEW) };
  const html = markup(createElement(TableStage, { ...reusedChair, status: 'complete', view }));

  const plate = seatPlates(html).find((candidate) => candidate.includes('data-slot="top"'));
  assert.equal(plate?.match(/prl-seat__name">([^<]*)/u)?.[1], 'Dealt regular');
  assert.doesNotMatch(html, /Newcomer/u);
  assert.doesNotMatch(html, /prl-play__street|prl-hand-glance/u);
});

it('labels a plate with the dealt name while the roster still lists that player under another', () => {
  // An account erased mid-hand stays on the roster until settlement while the hand calls it by its seat.
  const view = {
    ...FLOP_DECISION_VIEW,
    seats: FLOP_DECISION_VIEW.seats.map((seat) =>
      seat.seat === 3 ? { ...seat, displayName: 'Seat 4' } : seat,
    ),
  };
  const dealt = { ...bot, userId: 'fixture-bot-3', seat: 3, displayName: 'Chosen name' };
  const html = markup(
    createElement(TableStage, {
      status: 'ready',
      view,
      report: null,
      roster: { room: { maxSeats: 6, members: [dealt] }, viewerId: 'fixture-user' },
    }),
  );
  assert.match(html, /prl-seat__name">Seat 4</u);
  assert.doesNotMatch(html, /Chosen name/u);
});

for (const [tag, className] of [
  ['p', 'prl-play__street'],
  ['span', 'prl-hand-glance__latest'],
]) {
  it(`uses the dealt name in ${className} when chair names disagree`, () => {
    const view = {
      ...FLOP_DECISION_VIEW,
      seats: namedSeats(FLOP_DECISION_VIEW),
      actions: [
        {
          sequence: 1,
          seat: 3,
          playerId: 'fixture-bot-3',
          street: 'flop' as const,
          action: { type: 'check' as const },
          amountPaid: 0,
          betLevelAfter: 0,
          potAfter: FLOP_DECISION_VIEW.potTotal,
          wasAutomatic: false,
          actionId: null,
        },
      ],
    };
    const html = markup(createElement(TableStage, { ...reusedChair, status: 'ready', view }));
    const phrase = html.match(new RegExp(`<${tag} class="${className}">(.*?)</${tag}>`, 'su'));
    assert.ok(phrase, `missing ${className}`);
    assert.equal(phrase[1]?.match(/(?:Dealt regular|Newcomer) checked/u)?.[0], 'Dealt regular checked');
    assert.doesNotMatch(html, /Newcomer/u);
  });
}

it('marks a busted seat and a seat waiting for the big blind before a deal', () => {
  const html = markup(createElement(TableStage, { status: 'undealt', view: null, report: null, roster }));
  assert.match(html, /prl-seat__name">Patient Technician 1<.*?prl-seat__status">busted</u);
  assert.match(html, /prl-seat__name">Calling Station<.*?prl-seat__status">sitting out</u);
  for (const name of ['Patient Technician 1', 'Calling Station']) {
    const plate = seatPlates(html).find((candidate) => candidate.includes(`prl-seat__name">${name}<`)) ?? '';
    assert.match(plate, /prl-seat--sitting-out/u, `${name} should be drawn dimmed`);
  }
});
