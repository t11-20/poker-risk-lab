import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import type { RoomMember, RoomSummary, WsServerMessage } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { ruleValue } from '../../../packages/ui/test/support/css-math.ts';
import type { TableStageStatus, TableStageStatusShape } from '../src/components/TableStage.tsx';
import type { LiveTable as LiveTableModel, TableState } from '../src/lib/use-live-table.ts';
import { importPage, markup } from './page-render.ts';

const { COMPLETED_HAND_VIEW, FLOP_DECISION_VIEW, SEATED_OUT_ROSTER, SEATED_OUT_VIEW } = await import(
  '../src/fixtures/table.ts'
);
const { STARTING_UNITS } = await import('../src/fixtures/session.ts');
const { EMPTY_TABLE_STATE, tableReducer } = await import('../src/lib/use-live-table.ts');
const { reviewHrefFor } = await import('../src/lib/coach-body.ts');
type Table = typeof EMPTY_TABLE_STATE;
type View = Table['view'];
type UndealtInput = Pick<
  LiveTableModel,
  'dealingIn' | 'outOfUnits' | 'readerSeat' | 'status' | 'tableOver'
> & {
  readonly table: Pick<TableState, 'seat'>;
};
type HintInput = Pick<
  LiveTableModel,
  'dealingIn' | 'isMyTurn' | 'outOfUnits' | 'phase' | 'readerSeat' | 'status' | 'tableOver'
> & {
  readonly table: Pick<TableState, 'betweenHands' | 'revision' | 'seat' | 'view'>;
};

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

const livePath = '../src/app/play/LiveTable.tsx';
const liveUrl = new URL(livePath, import.meta.url).href;
// Seed the model a socket snapshot would supply before rendering the real live table.
const modelUrl = `data:text/javascript,${encodeURIComponent(`
  let model;
  export function seedModel(value) { model = value; }
  export function useLiveTable() { return model; }
`)}`;
const { seedModel } = (await import(modelUrl)) as { seedModel(model: LiveTableModel): void };
const modelHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/use-live-table.ts' && context.parentURL === liveUrl) {
      return { url: modelUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const liveModule = await importPage<{
  LiveTable: () => ReactElement;
  stageStatusOf?: (live: {
    phase: 'ready';
    status: 'live';
    closed: null;
    busySignup: null;
    table: Table;
  }) => string;
  liveStageShape?: (
    status: TableStageStatus,
    table: Pick<TableState, 'room' | 'userId'>,
  ) => TableStageStatusShape;
  hintSentence?: (live: HintInput) => string;
  reservedHint?: (live: HintInput) => string | null;
  idleMessageFor?: (live: UndealtInput, status: string) => string;
  idleCopyFor?: (
    live: UndealtInput & { waitingTable: boolean },
    status: string,
  ) => { message: string; title?: string };
  undealtMessage?: (live: UndealtInput) => string;
  ConnectionControls?: (props: { live: LiveTableModel; fallbackRef: { current: null } }) => ReactElement;
}>(livePath).finally(() => modelHook.deregister());
const { TableStage } = await importPage<{
  TableStage: (props: {
    status: string;
    view: View;
    report: null;
    idleMessage?: string;
    roster?: { room: Pick<RoomSummary, 'maxSeats' | 'members'>; viewerId: string | null };
  }) => ReactElement;
}>('../src/components/TableStage.tsx');

const reader: RoomMember = {
  userId,
  displayName: 'Reader',
  seat: 2,
  stack: 1250,
  isBot: false,
  botProfile: null,
  botDifficulty: null,
  connected: true,
  awaitingBigBlind: false,
};

function seatPlates(html: string): readonly string[] {
  return [...html.matchAll(/<li class="prl-seat[^>]*>[\s\S]*?<\/li>/gu)].map(([plate]) => plate);
}

function dataSlots(html: string): readonly string[] {
  return [...html.matchAll(/data-slot="([^"]+)"/gu)].map((match) => match[1] ?? '');
}

it('keeps the undealt message in one felt column and distinguishes a free chair', () => {
  const path = new URL('../../../packages/ui/src/styles/components.css', import.meta.url);
  const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
  assert.equal(ruleValue(css, '.prl-table__centre--undealt', 'grid-template'), 'none / minmax(0, 1fr)');
  assert.equal(ruleValue(css, '.prl-seat--free .prl-seat__avatar', 'border-style'), 'dashed');
});

function undealtInput(
  overrides: Partial<UndealtInput> & {
    readonly seat?: number | null;
    readonly readerSeat?: number | null;
  } = {},
): UndealtInput {
  const { seat = null, readerSeat = null, ...rest } = overrides;
  return {
    status: 'live',
    dealingIn: false,
    outOfUnits: false,
    readerSeat,
    tableOver: null,
    table: { seat },
    ...rest,
  };
}

function hintInput(
  overrides: Partial<HintInput> & {
    readonly seat?: number | null;
    readonly revision?: number;
    readonly view?: View;
  } = {},
): HintInput {
  const { seat = null, revision = 1, view = null, ...rest } = overrides;
  return {
    phase: 'ready',
    status: 'live',
    dealingIn: false,
    outOfUnits: false,
    readerSeat: null,
    isMyTurn: false,
    tableOver: null,
    table: { seat, revision, view, betweenHands: true },
    ...rest,
  };
}

const noop = (): undefined => undefined;
function liveModel(table: Table, overrides: Partial<LiveTableModel> = {}): LiveTableModel {
  return {
    phase: 'ready',
    busySignup: null,
    resuming: false,
    waitingTable: false,
    status: 'live',
    closed: null,
    setupError: null,
    displayName: 'Reader',
    inviteCode: null,
    join: { state: 'idle' },
    table,
    turn: null,
    report: null,
    coachProblem: null,
    coachOff: null,
    seatNames: {},
    highlightedCards: [],
    isMyTurn: false,
    readerSeat: table.seat === null ? 0 : null,
    dealingIn: false,
    outOfUnits: false,
    tableOver: null,
    switchWarning: null,
    start: noop,
    confirmSwitch: noop,
    keepOtherTable: noop,
    stayAtOtherTable: noop,
    startFreshTable: noop,
    startPrivateTable: noop,
    joinByInviteCode: noop,
    sit: noop,
    stand: noop,
    deal: noop,
    act: noop,
    askCoach: noop,
    ...overrides,
  };
}

function tableAtSnapshot(seat: number | null, revision: number): Table {
  return { ...EMPTY_TABLE_STATE, room, userId, seat, revision, betweenHands: true };
}

describe('the first table snapshot after a reload', () => {
  it('distinguishes a welcome from undealt, active and finished snapshots', () => {
    const { stageStatusOf } = liveModule;
    assert.ok(stageStatusOf);
    const status = (table: Table) =>
      stageStatusOf({ phase: 'ready', status: 'live', closed: null, busySignup: null, table });
    const welcomed = welcome();
    assert.equal(status(welcomed), 'loading');
    assert.equal(status(snapshot(welcomed, null)), 'undealt');
    assert.equal(status(snapshot(welcomed, FLOP_DECISION_VIEW)), 'ready');
    assert.equal(status(snapshot(welcomed, COMPLETED_HAND_VIEW)), 'complete');
  });

  it('keeps a finished hand and its review state across a reconnect', () => {
    const { stageStatusOf } = liveModule;
    assert.ok(stageStatusOf);
    const finished = snapshot(welcome(), COMPLETED_HAND_VIEW);
    const reconnected = snapshot(welcome(finished), null);
    assert.equal(reconnected.view, COMPLETED_HAND_VIEW);
    assert.equal(reconnected.betweenHands, true);
    assert.equal(reviewHrefFor(reconnected.view), '/review/fixture-hand-0013');
    assert.equal(
      stageStatusOf({ phase: 'ready', status: 'live', closed: null, busySignup: null, table: reconnected }),
      'complete',
    );
  });

  it('does not resurrect an unfinished hand the server can no longer continue', () => {
    const { stageStatusOf } = liveModule;
    assert.ok(stageStatusOf);
    const inHand = snapshot(welcome(), FLOP_DECISION_VIEW);
    const reconnected = snapshot(welcome(inHand), null);
    assert.equal(reconnected.view, null);
    assert.equal(reconnected.betweenHands, true);
    assert.equal(
      stageStatusOf({ phase: 'ready', status: 'live', closed: null, busySignup: null, table: reconnected }),
      'undealt',
    );
  });

  it('renders the undealt fixture route with the same neutral copy', async () => {
    const { default: PlayPage } = await importPage<{
      default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;
    }>('../src/app/play/page.tsx');
    const html = markup(await PlayPage({ searchParams: Promise.resolve({ state: 'undealt' }) }));
    assert.match(html, /No hand in progress/u);
    assert.match(html, /Take a seat to be dealt in\./u);
    assert.match(html, /prl-seat__name">Balanced bot</u);
    const slots = dataSlots(html);
    assert.deepEqual(slots, ['hero', 'left-low', 'left-high', 'top', 'right-high', 'right-low']);
    assert.equal(new Set(slots).size, slots.length);
    const heroPlate = seatPlates(html).find((plate) => plate.includes('data-slot="hero"')) ?? '';
    assert.match(heroPlate, /Seat 1, free/u);
    assert.doesNotMatch(html, /first hand|Waiting for the table\.|Loading the table\.|prl-play__skeletons/u);
    assert.doesNotMatch(html, />You<|No table yet|prl-play__idle-table/u);
    assert.equal([...html.matchAll(/class="prl-table"/gu)].length, 1);
  });

  it('renders the seated-reader fixture states with chair 4 at the bottom', async () => {
    const { default: PlayPage } = await importPage<{
      default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;
    }>('../src/app/play/page.tsx');

    for (const state of ['undealt-reader', 'seated-out']) {
      const html = markup(await PlayPage({ searchParams: Promise.resolve({ state }) }));
      const heroPlate = seatPlates(html).find((plate) => plate.includes('data-slot="hero"')) ?? '';
      assert.match(heroPlate, /Reader<span[^>]*> \(you\)<\/span>/u);
      assert.match(heroPlate, /prl-seat__avatar[^>]*>4<\/span>/u);
      assert.doesNotMatch(html, /It is your decision\./u);
      if (state === 'seated-out') {
        assert.doesNotMatch(html, />Fold</u);
        assert.match(html, /Waiting for another player to act\./u);
      } else {
        assert.match(html, /prl-play__idle-title">No hand in progress<\/p><p>Deal a hand when ready\.<\/p>/u);
      }
    }
  });

  for (const [state, announcement] of [
    ['undealt', 'No hand is in progress.'],
    ['loading', ''],
    ['error', ''],
    ['undealt-reader', 'No hand is in progress.'],
    ['seated-out', 'Waiting for another player to act.'],
  ] as const) {
    it(`announces the ${state} fixture without claiming a decision`, async () => {
      const { default: PlayPage } = await importPage<{
        default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;
      }>('../src/app/play/page.tsx');
      const html = markup(await PlayPage({ searchParams: Promise.resolve({ state }) }));
      const narration = html.match(/class="prl-live-region" role="status">([^<]*)<\/div>/u)?.[1];
      assert.equal(narration, announcement);
    });
  }

  it('keeps the seated-out fixture inside the rules of a real hand', () => {
    const { seats, pots, potTotal } = SEATED_OUT_VIEW;
    const active = seats.filter((seat) => seat.status === 'active' || seat.status === 'allIn');
    assert.deepEqual(
      active.map((seat) => seat.seat),
      [0, 2],
    );
    assert.equal(SEATED_OUT_VIEW.viewerSeat, null);
    assert.ok(seats.every((seat) => !seat.isSelf));
    const toAct = seats.find((seat) => seat.seat === SEATED_OUT_VIEW.toAct);
    assert.equal(toAct?.status, 'active');
    assert.equal(toAct?.isSelf, false);
    assert.equal(toAct?.position, 'BB');
    assert.equal(active.find((seat) => seat.seat !== SEATED_OUT_VIEW.toAct)?.position, 'CO');
    assert.ok(seats.every((seat) => seat.playerId !== 'fixture-user'));
    for (const seat of seats) {
      assert.equal(seat.stack + seat.committedTotal, STARTING_UNITS, `starting stack at seat ${seat.seat}`);
    }
    assert.equal(pots.length, 1, 'the fixture has a single pot');
    // The folded small blind's chips are also in the main pot.
    const committed = seats.reduce((sum, seat) => sum + seat.committedTotal, 0);
    for (const pot of pots) {
      assert.ok(pot.eligibleSeats.every((seat) => seats.some((entry) => entry.seat === seat)));
      assert.ok(!pot.eligibleSeats.includes(3));
      assert.equal(pot.amount, committed, 'the pot contains every committed chip');
    }
    assert.equal(potTotal, committed);
  });

  it('draws seated members, their stacks and the free chair from the room snapshot', () => {
    const members = [
      { ...reader, userId: 'bot', displayName: 'Steady Bot', seat: 0, stack: 890, isBot: true },
      { ...reader, userId: 'watcher', displayName: 'Watcher', seat: null, stack: 0 },
      reader,
    ];
    const html = markup(
      createElement(TableStage, {
        status: 'undealt',
        view: null,
        report: null,
        roster: { room: { maxSeats: 3, members }, viewerId: userId },
      }),
    );

    const plates = seatPlates(html);
    const heroPlate = plates.find((plate) => plate.includes('data-slot="hero"')) ?? '';
    const freePlate = plates.find((plate) => plate.includes('Seat 2, free')) ?? '';

    assert.match(heroPlate, /Reader<span[^>]*> \(you\)<\/span>/u);
    assert.match(heroPlate, /prl-seat__avatar[^>]*>3<\/span>/u);
    assert.match(freePlate, /^<li class="prl-seat prl-seat--free"/u);
    assert.match(html, /prl-seat__name">Steady Bot<.*?Stack<.*?prl-seat__stat-value">890</u);
    assert.match(html, /prl-seat__stat-value">1,250</u);
    assert.equal([...html.matchAll(/data-slot=/gu)].length, 3);
    assert.doesNotMatch(html, /Watcher|prl-seat__cards|prl-badge--dealer/u);
  });
});

describe('the undealt felt follows the state of the connection and the deal-in flow', () => {
  it('never asks for a deal while the socket is not live', () => {
    const { undealtMessage } = liveModule;
    assert.ok(undealtMessage);
    assert.equal(
      undealtMessage(undealtInput({ status: 'reconnecting', seat: 0 })),
      'The table continues once connected.',
    );
  });

  it('says what "Deal me in" is doing instead of asking for it again', () => {
    const { undealtMessage } = liveModule;
    assert.ok(undealtMessage);
    assert.equal(
      undealtMessage(undealtInput({ dealingIn: true, readerSeat: 1 })),
      'Taking your seat and dealing a hand.',
    );
    assert.equal(undealtMessage(undealtInput({ dealingIn: true, seat: 1 })), 'Dealing a hand.');
  });

  it('chooses the seated, unseated, full and busted next steps', () => {
    const { undealtMessage } = liveModule;
    assert.ok(undealtMessage);
    assert.equal(undealtMessage(undealtInput({ seat: 0 })), 'Deal a hand when ready.');
    assert.equal(undealtMessage(undealtInput({ readerSeat: 2 })), 'Take a seat to be dealt in.');
    assert.equal(undealtMessage(undealtInput()), 'All seats are taken. You can watch once a hand is dealt.');
    assert.equal(
      undealtMessage(undealtInput({ seat: 0, outOfUnits: true })),
      'Reset your units to be dealt in.',
    );
  });

  it('wires those messages only to the undealt state', () => {
    const { idleMessageFor } = liveModule;
    assert.ok(idleMessageFor);
    const seated = undealtInput({ seat: 0 });
    assert.equal(idleMessageFor(seated, 'undealt'), 'Deal a hand when ready.');
    assert.equal(idleMessageFor(seated, 'idle'), 'Nothing has been dealt yet.');
  });

  it('says the reader’s own table is waiting, on a fresh tab’s felt only', () => {
    const { idleCopyFor } = liveModule;
    assert.ok(idleCopyFor);
    const waiting = { ...undealtInput({ seat: 0 }), waitingTable: true };
    assert.deepEqual(idleCopyFor(waiting, 'idle'), {
      message: 'Press “Deal me in” to sit back down.',
      title: 'Your table is waiting',
    });
    assert.deepEqual(idleCopyFor({ ...waiting, waitingTable: false }, 'idle'), {
      message: 'Nothing has been dealt yet.',
    });
    assert.deepEqual(idleCopyFor(waiting, 'undealt'), { message: 'Deal a hand when ready.' });
  });

  it('draws the waiting table’s title and sentence on the felt', () => {
    seedModel(liveModel(EMPTY_TABLE_STATE, { phase: 'idle', status: null, waitingTable: true }));
    const html = markup(createElement(liveModule.LiveTable));
    assert.match(html, /prl-play__idle-title">Your table is waiting</u);
    assert.match(html, /Press “Deal me in” to sit back down\./u);
    assert.doesNotMatch(html, /No table yet/u);
  });

  it('maps every live table state to the stage roster props behaviourally', () => {
    const { liveStageShape } = liveModule;
    assert.ok(liveStageShape);
    const seatedRoom = {
      ...room,
      members: [reader, { ...reader, userId: 'usr_other', displayName: 'Other', seat: 4 }],
    };
    const seated = { ...EMPTY_TABLE_STATE, room: seatedRoom, userId };
    const expectedRoster = { room: seatedRoom, viewerId: userId };

    assert.deepEqual(liveStageShape('undealt', seated), { status: 'undealt', roster: expectedRoster });
    for (const status of ['ready', 'complete', 'idle', 'loading', 'error'] as const) {
      assert.deepEqual(liveStageShape(status, seated), { status, roster: expectedRoster });
    }
    assert.deepEqual(liveStageShape('ready', { ...seated, userId: 'usr_other' }), {
      status: 'ready',
      roster: { room: seatedRoom, viewerId: 'usr_other' },
    });
    assert.deepEqual(liveStageShape('ready', { ...seated, userId: null }), {
      status: 'ready',
      roster: { room: seatedRoom, viewerId: null },
    });

    const noRoom = { ...EMPTY_TABLE_STATE, room: null, userId };
    assert.throws(() => liveStageShape('undealt', noRoom), /without its room/u);
    for (const status of ['ready', 'complete', 'idle', 'loading', 'error'] as const) {
      const shape = liveStageShape(status, noRoom);
      assert.deepEqual(shape, { status });
      assert.equal(Object.hasOwn(shape, 'roster'), false);
    }
  });

  it('renders the seated reader in the hero slot from a dealt live snapshot', () => {
    const table = {
      ...tableAtSnapshot(3, 1),
      betweenHands: false,
      room: { ...room, ...SEATED_OUT_ROSTER.room },
      userId: SEATED_OUT_ROSTER.viewerId,
      view: SEATED_OUT_VIEW,
    };
    seedModel(liveModel(table));

    const html = markup(createElement(liveModule.LiveTable));
    const plate = seatPlates(html).find((seat) => seat.includes('prl-seat__name">Reader'));
    assert.ok(plate, 'the stage should draw the seated reader from the live roster');
    assert.match(plate, /data-slot="hero"/u);
    assert.match(plate, /Reader<span[^>]*> \(you\)<\/span>/u);
  });
});

describe('the connection hint and controls wait for the first snapshot', () => {
  it('keeps first-deal claims out of the hint and follows the deal-in round trip', () => {
    const { hintSentence } = liveModule;
    assert.ok(hintSentence);
    assert.equal(hintSentence(hintInput({ revision: 0 })), 'Loading the table…');
    assert.equal(hintSentence(hintInput({ seat: 0 })), 'No hand is in progress.');
    assert.equal(
      hintSentence(hintInput({ dealingIn: true, readerSeat: 1 })),
      'Taking seat 2 and dealing a hand.',
    );
    assert.equal(hintSentence(hintInput({ dealingIn: true, seat: 1 })), 'Dealing a hand.');
  });

  it('offers no deal once nobody else at the table has units', () => {
    const { hintSentence, undealtMessage } = liveModule;
    assert.ok(hintSentence && undealtMessage);
    const won = { kind: 'won', opponents: ['Ada'] } as const;
    const alone = { kind: 'alone' } as const;
    assert.equal(hintSentence(hintInput({ seat: 0, tableOver: won })), 'Every opponent is out of units.');
    assert.equal(
      hintSentence(hintInput({ seat: 0, tableOver: alone })),
      'A hand needs another seated player with units.',
    );
    assert.equal(
      undealtMessage(undealtInput({ seat: 0, tableOver: alone })),
      'A hand needs another seated player with units.',
    );
  });

  it('leaves out of units between hands to the band’s one notice', () => {
    const { hintSentence } = liveModule;
    assert.ok(hintSentence);
    assert.equal(hintSentence(hintInput({ seat: 0, outOfUnits: true })), '');
  });

  it('draws neither the seat nor deal control between welcome and the first state frame', () => {
    const { ConnectionControls } = liveModule;
    assert.ok(ConnectionControls);
    const render = (table: Table): string =>
      markup(createElement(ConnectionControls, { live: liveModel(table), fallbackRef: { current: null } }));

    const standingWelcome = render(tableAtSnapshot(null, 0));
    assert.doesNotMatch(standingWelcome, /Take seat 1/u);
    const standingSnapshot = render(tableAtSnapshot(null, 1));
    assert.match(standingSnapshot, /Take seat 1/u);

    const seatedWelcome = render(tableAtSnapshot(0, 0));
    assert.doesNotMatch(seatedWelcome, /Deal a hand/u);
    const seatedSnapshot = render(tableAtSnapshot(0, 1));
    assert.match(seatedSnapshot, /Deal a hand/u);
  });

  it('leaves every deal after the first to the band (REGRESSION)', () => {
    const { ConnectionControls } = liveModule;
    assert.ok(ConnectionControls);
    const finished = { ...tableAtSnapshot(0, 1), view: COMPLETED_HAND_VIEW };
    const panel = markup(
      createElement(ConnectionControls, { live: liveModel(finished), fallbackRef: { current: null } }),
    );
    assert.doesNotMatch(panel, />Deal a hand</u, 'the panel offers the next deal beside the band’s');
    assert.match(panel, />Stand up</u, 'the panel is drawn for a seated reader between hands');

    seedModel(liveModel(finished));
    const page = markup(createElement(liveModule.LiveTable));
    assert.deepEqual(page.match(/>Deal (?:a|the next) hand</gu), ['>Deal the next hand<']);
  });
});

it('sets the live table’s changing hint apart from the static line beside it', () => {
  const table = { ...tableAtSnapshot(0, 1), betweenHands: false, view: FLOP_DECISION_VIEW };
  seedModel(liveModel(table, { isMyTurn: true }));
  const html = markup(createElement(liveModule.LiveTable));
  const panel = /<section class="[^"]*\bprl-play__connection--live\b[^"]*"[^>]*>(.*?)<\/section>/su.exec(
    html,
  )?.[1];
  assert.ok(panel, 'the live connection panel is rendered');
  const lines = /<div class="prl-play__connection-lines">(.*?)<\/div>/su.exec(panel)?.[1];
  assert.ok(lines, 'the transport status and hand hint are rendered together');
  const [status, hint] = [...lines.matchAll(/<p([^>]*)>(.*?)<\/p>/gsu)];
  assert.equal(status?.[1]?.includes('prl-play__connection-hint'), false);
  assert.equal(hint?.[2], 'A hand is in progress — your turn.');
  assert.match(
    hint?.[1] ?? '',
    /\bprl-play__connection-hint\b/u,
    'the changing hint paragraph carries the emphasis class',
  );
});

describe('the lobby says how to start once', () => {
  it('renders one "Deal me in" instruction and no other how-to-start line (REGRESSION)', () => {
    // The 390 lobby said it four times: the status line, "The table opens once connected.", the felt's
    // "Your table appears here once you are dealt in." and the band's "Deal in to play.".
    seedModel(liveModel(EMPTY_TABLE_STATE, { phase: 'idle', status: null, readerSeat: null }));
    const html = markup(createElement(liveModule.LiveTable));
    assert.equal(html.match(/Press “Deal me in”/gu)?.length, 1, 'the status line should say it once');
    for (const line of [
      'The table opens once connected.',
      'appears here once you are dealt in',
      'Deal in to play.',
      'Waiting for the table.',
    ]) {
      assert.ok(!html.includes(line), `the lobby still says "${line}"`);
    }
    assert.match(html, /No table yet/u);
  });

  it('gives the idle hint no sentence, and keeps the one for a connecting table', () => {
    const { hintSentence } = liveModule;
    assert.ok(hintSentence);
    assert.equal(hintSentence(hintInput({ phase: 'idle', status: null })), '');
    assert.equal(
      hintSentence(hintInput({ phase: 'ready', status: 'connecting' })),
      'The table opens once connected.',
    );
  });
});

describe('a busted reader resets at the table, and the restack moves nothing above the button', () => {
  const RESET = />Reset my units to the starting amount<\/button>/u;
  const band = (html: string): string => html.slice(html.indexOf('class="prl-play__decision"'));
  const hint = (html: string): string | undefined =>
    /<p class="prl-note prl-play__connection-hint"[^>]*>[^<]*<\/p>/u.exec(html)?.[0];
  const finished = (): Table => ({ ...tableAtSnapshot(0, 1), view: COMPLETED_HAND_VIEW });

  it('puts the reset in the band, under a warning, only for a reader who is out', () => {
    seedModel(liveModel(finished(), { outOfUnits: true }));
    const busted = band(markup(createElement(liveModule.LiveTable)));
    assert.match(busted, /class="prl-callout prl-callout--warning"/u);
    assert.match(busted, RESET);

    seedModel(liveModel(finished()));
    assert.doesNotMatch(markup(createElement(liveModule.LiveTable)), RESET);
  });

  it('keeps the hint’s line, hidden, exactly while the bust hides it', () => {
    seedModel(liveModel(finished(), { outOfUnits: true }));
    assert.equal(
      hint(markup(createElement(liveModule.LiveTable))),
      '<p class="prl-note prl-play__connection-hint" aria-hidden="true">Between hands. Deal when ready.</p>',
    );
    seedModel(liveModel(finished()));
    assert.equal(
      hint(markup(createElement(liveModule.LiveTable))),
      '<p class="prl-note prl-play__connection-hint">Between hands. Deal when ready.</p>',
    );
  });

  it('reserves the hint only when a bust has emptied it, as the line the restack brings back', () => {
    const { reservedHint } = liveModule;
    assert.ok(reservedHint);
    const out = { outOfUnits: true, seat: 0 } as const;
    assert.equal(
      reservedHint(hintInput({ ...out, view: COMPLETED_HAND_VIEW })),
      'Between hands. Deal when ready.',
    );
    assert.equal(reservedHint(hintInput(out)), 'No hand is in progress.');
    assert.equal(reservedHint(hintInput({ seat: 0, view: COMPLETED_HAND_VIEW })), null);
    // Dealt out of another member's hand: the band warns, but the hint is shown, so nothing is held.
    const dealtOut = hintInput({ ...out, view: FLOP_DECISION_VIEW });
    assert.equal(reservedHint({ ...dealtOut, table: { ...dealtOut.table, betweenHands: false } }), null);
    assert.equal(reservedHint(hintInput({ outOfUnits: true, phase: 'idle', status: null })), null);
    assert.equal(reservedHint(hintInput({ ...out, dealingIn: true })), null);
  });

  it('lays out both undealt sentences while the bust can swap them, and only then', () => {
    seedModel(liveModel(tableAtSnapshot(0, 1), { outOfUnits: true }));
    const busted = markup(createElement(liveModule.LiveTable));
    assert.match(
      busted,
      /<span class="prl-play__steady"><span>Reset your units to be dealt in\.<\/span><span aria-hidden="true">Deal a hand when ready\.<\/span><\/span>/u,
    );
    assert.equal(
      hint(busted),
      '<p class="prl-note prl-play__connection-hint" aria-hidden="true">No hand is in progress.</p>',
    );

    seedModel(liveModel(tableAtSnapshot(0, 1)));
    const seated = markup(createElement(liveModule.LiveTable));
    assert.match(seated, /<p>Deal a hand when ready\.<\/p>/u);
    assert.doesNotMatch(seated, /prl-play__steady/u);
  });
});
