import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { lessonsInReadingOrder } from '@prl/content';
import type { CoachReport } from '@prl/contracts';
import {
  applyAction,
  createDeterministicRandomForTests,
  type HandState,
  redactFor,
  startHand,
} from '@prl/poker-engine';
import { plainLineOf } from '@prl/poker-math';
import { cardNotationText } from '../src/cards.ts';
import {
  COACH_DISCLAIMER,
  type CoachReading,
  coachAssumptions,
  coachLine,
  coachNamer,
  coachReportFor,
  coachWhy,
  probabilityText,
} from '../src/coach.ts';
import { NEW_SESSION, type StepResult, step } from '../src/step.ts';
import { newTable, READER_SEAT, TABLE_CONFIG } from '../src/table.ts';
import { splitForChat } from '../src/telegram.ts';
import { tableText } from '../src/view.ts';
import {
  actionButtonsOf,
  buttonsOf,
  find,
  message,
  passiveChoice,
  press,
  realCoach,
  testDeps,
} from './helpers.ts';

/** The words `CoachPanel.tsx` rule 3 bans, as whole words, in any case. */
const BANNED = /\b(?:correct|optimal|best play|GTO)\b/i;

/** The engine's line for a range, which names every seat that holds it. */
const RANGE_LINE = /^(.+?) (?:holds|each hold) one of [\d,]+ two-card combinations\b/u;

const GUIDE_NOTE =
  /^Price: .+\nThe reading below is the starting guide's\. It does not compare your equity with the price above\.\n\n/m;

/** Every Coach reading and every message of a few real hands, with the real Coach. */
function playWithCoach(): { readings: CoachReading[]; texts: string[]; whys: string[]; tables: string[] } {
  const deps = testDeps(21, realCoach);
  const readings: CoachReading[] = [];
  const texts: string[] = [];
  const whys: string[] = [];
  const tables: string[] = [];
  const menu = step(NEW_SESSION, { kind: 'command', name: 'start', args: '' }, deps);
  const about = step(menu.session, { kind: 'command', name: 'about', args: '' }, deps);
  texts.push(message(menu).text, message(about).text);
  let current: StepResult = press(menu.session, find(buttonsOf(menu), /^Play a hand$/), deps);
  for (let hand = 0; hand < 4; hand += 1) {
    let pick = hand;
    while (current.session.phase.kind === 'deciding') {
      readings.push(current.session.phase.coach);
      texts.push(message(current).text);
      tables.push(message(current).text);
      const why = press(current.session, find(buttonsOf(current), /^Why\?$/), deps);
      texts.push(message(why).text);
      whys.push(message(why).text);
      pick += 1;
      current = press(current.session, passiveChoice(actionButtonsOf(current), pick), deps);
    }
    texts.push(message(current).text);
    const next = buttonsOf(current).find((button) => /^(Deal the next hand|Reset units)$/.test(button.label));
    if (next === undefined) break;
    current = press(current.session, next, deps);
    if (current.session.phase.kind === 'idle') {
      current = press(current.session, find(buttonsOf(current), /^Play a hand$/), deps);
    }
  }
  return { readings, texts, whys, tables };
}

describe('the Coach in chat', () => {
  const { readings, texts, whys, tables } = playWithCoach();
  const reports = readings.flatMap((reading) => (reading.kind === 'report' ? [reading.report] : []));

  test('the run produced real reports to check', () => {
    assert.ok(reports.length >= 3, `only ${reports.length} reports from ${readings.length} readings`);
  });

  test('wherever the suggestion appears, the disclaimer and every assumption appear with it', () => {
    for (const reading of readings) {
      const why = coachWhy(reading);
      if (reading.kind !== 'report') continue;
      assert.match(why, /One reading: /);
      const plain = plainLineOf(reading.report);
      assert.ok(plain !== null, 'this Coach writes the plain line');
      assert.ok(why.includes(` confidence).\n${cardNotationText(plain)}\n`), 'right under the reading');
      assert.ok(why.includes(COACH_DISCLAIMER), 'the disclaimer is in the Why? text');
      assert.ok(reading.report.assumptions.length > 0);
      for (const assumption of coachAssumptions(reading.report))
        assert.ok(why.includes(assumption), assumption);
      for (const limit of reading.report.uncertainty.limitations) assert.ok(why.includes(limit), limit);
    }
  });

  test('a report from before the plain line prints its reason alone', () => {
    const [report] = reports;
    assert.ok(report);
    const { plain, ...older } = report.suggestion;
    const suggestion = older as CoachReport['suggestion'];
    const why = coachWhy({ kind: 'report', at: 'x', report: { ...report, suggestion } });
    assert.doesNotMatch(why, /undefined/);
    assert.ok(!why.includes(plain));
    assert.ok(why.includes(cardNotationText(older.reason)));
  });

  test('the one-liner carries figures with method and interval, and no suggestion', () => {
    for (const reading of readings) {
      if (reading.kind !== 'report') continue;
      const line = coachLine(reading);
      assert.doesNotMatch(line, /One reading:/);
      assert.doesNotMatch(line, /suggest/i);
      assert.match(line, /\(exact enumeration, no sampling\)|Monte Carlo, 2,000 samples, 95% interval/);
      if (reading.report.equity.method === 'monte-carlo') assert.match(line, /± \d+\.\d\d pts/);
    }
  });

  test('no message says correct, optimal, best play or GTO', () => {
    assert.ok(texts.length > 10, `scanned ${texts.length} messages`);
    for (const text of texts) assert.doesNotMatch(text, BANNED, text);
  });

  test('a sampled figure that arrives without its interval says so', () => {
    const report = reports.find((entry) => entry.equity.method === 'monte-carlo');
    assert.ok(report, 'a Monte Carlo report to strip the interval from');
    const stripped: CoachReading = {
      kind: 'report',
      at: 'x',
      report: { ...report, uncertainty: { ...report.uncertainty, confidenceInterval: null } },
    };
    assert.match(coachLine(stripped), /no interval reported: treat as approximate/);
  });

  test('when the price is against less than the whole pot, the side pot is named', () => {
    const report = reports.find((entry) => entry.toCall > 0);
    assert.ok(report, 'a report with a price');
    const capped: CoachReading = {
      kind: 'report',
      at: 'x',
      report: { ...report, potTotal: report.potOdds.pot + 22 },
    };
    assert.match(coachLine(capped), /the other 22 units are a side pot you cannot win/);
    assert.doesNotMatch(coachLine({ kind: 'report', at: 'x', report }), /side pot/);
  });

  test('separate pots get no single share; one pot, or a report without the field, keeps it', () => {
    const report = reports.find((entry) => entry.toCall > 0 && entry.potOdds.splitAcrossPots !== true);
    assert.ok(report, 'a single-pot report with a price');
    const share = `${probabilityText(report.potOdds.breakEvenEquity)} needed to call`;
    assert.ok(coachLine({ kind: 'report', at: 'x', report }).includes(share));
    const split: CoachReading = {
      kind: 'report',
      at: 'x',
      report: { ...report, potOdds: { ...report.potOdds, splitAcrossPots: true } },
    };
    const line = coachLine(split);
    assert.ok(!line.includes(share), line);
    assert.match(line, /separate pots by an all-in for less, so no single share prices it/u);
  });

  test('a probability outside 0..1 is refused, not printed', () => {
    assert.equal(probabilityText(1.6), '(not a probability)');
    assert.equal(probabilityText(Number.NaN), '(not a probability)');
    assert.equal(probabilityText(-0.2), '(not a probability)');
    assert.equal(probabilityText(0.412), '41.2%');
    assert.equal(probabilityText(1 + 1e-12), '100.0%');
  });

  test('a call names what its button names, a check or fold no amount, a bet or raise its size', () => {
    const priced = reports.find((entry) => entry.toCall > 0);
    assert.ok(priced, 'a report with a price');
    // Read from units, so the span sentence applies.
    const { basis: _guide, ...unitsReading } = priced.suggestion;
    const report: CoachReport = { ...priced, suggestion: unitsReading };
    const suggesting = (suggestion: Partial<CoachReport['suggestion']>, toCall = report.toCall): string => {
      const { sizeRange: _dropped, ...rest } = report.suggestion;
      return coachWhy({
        kind: 'report',
        at: 'x',
        report: { ...report, toCall, suggestion: { ...rest, ...suggestion } },
      });
    };
    const call = suggesting({ action: 'call', sizeRange: { min: 1_000, max: 1_000 } }, 358);
    assert.match(call, /^One reading: Call 358 units \(/m);
    assert.doesNotMatch(call, /1,000/);
    assert.match(suggesting({ action: 'check', sizeRange: { min: 10, max: 10 } }), /^One reading: Check \(/m);
    assert.match(suggesting({ action: 'fold' }), /^One reading: Fold \(/m);
    const spread = coachWhy({
      kind: 'report',
      at: 'x',
      report: {
        ...report,
        candidates: [20, 28, 35].map((to, at) => ({
          action: 'raise',
          to,
          cost: to,
          ev: [9, 9.6, 9.3][at] ?? 0,
          derivation: '.',
        })),
        suggestion: { ...report.suggestion, action: 'raise', sizeRange: { min: 20, max: 35 } },
      },
    });
    assert.match(spread, /^One reading: Raise to 20–35 units \(/m);
    assert.match(
      spread,
      /^Raising to 28 is worth the most of the sizes from 20 to 35 units, and each other size is within one big blind of it\.$/m,
    );
    const single = suggesting({ action: 'bet', sizeRange: { min: 40, max: 40 } });
    assert.match(single, /^One reading: Bet to 40 units \(/m);
    for (const text of [single, call]) assert.doesNotMatch(text, /priced from/, 'one size has no span');
  });

  test('a starting guide reading says what it is and ranks no size by worth', () => {
    const guided = reports.filter((report) => report.suggestion.basis === 'starting-guide');
    assert.ok(guided.length > 0, 'the bot asks for the guide');
    for (const report of guided) {
      const why = coachWhy({ kind: 'report', at: 'x', report });
      assert.match(why, /^One reading: (?:Fold|Call|Raise)[^\n]* \(low confidence\)\.\nStarting guide: /m);
      assert.doesNotMatch(why, /worth the most|is ahead by|units table/);
      assert.match(why, GUIDE_NOTE);
    }
    const [report] = guided;
    assert.ok(report);
    const raise: CoachReport = {
      ...report,
      candidates: [23, 35].map((to) => ({ action: 'raise', to, cost: to, ev: to, derivation: '.' })),
      suggestion: { ...report.suggestion, action: 'raise', sizeRange: { min: 23, max: 35 } },
    };
    const text = (shown: CoachReport): string => coachWhy({ kind: 'report', at: 'x', report: shown });
    assert.match(text(raise), /^One reading: Raise to 23–35 units \(low confidence\)\.$/m);
    assert.doesNotMatch(text(raise), /worth the most/);
    const { basis: _dropped, ...older } = raise.suggestion;
    assert.match(text({ ...raise, suggestion: older }), /worth the most/, 'with no basis it reads as units');
    assert.doesNotMatch(text({ ...raise, suggestion: older }), GUIDE_NOTE);
  });

  test('a reading that is all in says so, as its button does', () => {
    const report = reports.find((entry) => entry.toCall > 0);
    assert.ok(report, 'a report with a price');
    const reading = (action: 'call' | 'raise', to: number): string =>
      coachWhy({
        kind: 'report',
        at: 'x',
        report: {
          ...report,
          toCall: 358,
          candidates: [{ action, to, cost: 358, ev: 9, derivation: '.', allIn: true }],
          suggestion: { ...report.suggestion, action, sizeRange: { min: to, max: to } },
        },
      });
    assert.match(reading('call', 358), /^One reading: Call all in, 358 units \(/m);
    assert.match(reading('raise', 400), /^One reading: Raise to 400 units, all in \(/m);
  });

  test('Why? names opponents as the table does, never by a seat number the table does not show', () => {
    assert.ok(whys.length >= 3, `scanned ${whys.length} Why? messages`);
    for (const why of whys) assert.doesNotMatch(why, /\bseat \d\b/i, why);
    const plates =
      /(?:SB|BB|UTG|HJ|CO|BTN) (?:Patient Technician \d|Calling Station|Reading Pressure|Disciplined Specialist)/;
    assert.ok(
      whys.some((why) => plates.test(why)),
      'at least one Why? names an opponent by position and plate',
    );
  });

  test('cards read as on the table, in the table’s notation', () => {
    // The Coach lists a holding high card first, the table in deal order, so compare the cards.
    const cards = (text: string | undefined): string => (text ?? '?').split(' ').sort().join(' ');
    let compared = 0;
    for (const [index, why] of whys.entries()) {
      assert.doesNotMatch(why, /(?<![A-Za-z0-9])(?:[2-9TJQKA][shdc]){2,}(?![A-Za-z0-9])/, why);
      const shown = /^Your cards: (.+)$/m.exec(tables[index] ?? '')?.[1];
      if (shown === undefined || !why.includes('One reading')) continue;
      const held = /^- You hold exactly (.+)\.$/m.exec(why)?.[1];
      assert.equal(cards(held), cards(shown), why);
      compared += 1;
    }
    assert.ok(compared >= 3, `compared ${compared} hands`);
  });

  test('the heading names the street as the table does', () => {
    for (const why of whys) {
      if (!why.includes('One reading')) continue;
      assert.match(why, /^Coach, (?:Preflop|Flop|Turn|River)\n/);
    }
  });

  test('no Why? speaks of chips or points at a Scenario Lab this client does not have', () => {
    for (const why of whys) {
      assert.doesNotMatch(why, /\bchips?\b/i, why);
      assert.doesNotMatch(why, /Scenario Lab/, why);
    }
    assert.ok(whys.some((why) => why.includes('units already in the pot are gone either way.')));
    assert.ok(whys.some((why) => why.includes('/learn has a lesson on fold equity')));
    assert.ok(lessonsInReadingOrder().some((lesson) => lesson.id === 'fold-equity'));
  });

  test('no assumption is dropped, and every opponent is named on a range line', () => {
    let multiway = 0;
    let verbatim = 0;
    for (const reading of readings) {
      if (reading.kind !== 'report') continue;
      const why = coachWhy(reading);
      // Counted against the engine's own list, so a line the Why? drops or merges is one short.
      const printed = why.split('\nAssumptions:\n')[1]?.split('\n\n')[0]?.split('\n');
      assert.equal(printed?.length, reading.report.assumptions.length, 'one line per engine assumption');
      // A line with no card or Lab pointer to rewrite must reach the reader exactly as the engine wrote it.
      for (const line of reading.report.assumptions) {
        if (/(?<![A-Za-z])[2-9TJQKA][shdc]|Scenario Lab/u.test(line)) continue;
        assert.ok(why.includes(`- ${line}`), line);
        verbatim += 1;
      }
      const lines = coachAssumptions(reading.report);
      for (const line of lines) assert.ok(why.includes(`- ${line}`), line);
      const named = lines.flatMap((line) => RANGE_LINE.exec(line)?.[1] ?? []).join(', ');
      const opponents = reading.report.equity.perPlayer.slice(1);
      if (opponents.length > 1) multiway += 1;
      for (const opponent of opponents) {
        assert.ok(named.toLowerCase().includes(opponent.label.toLowerCase()), `${opponent.label} is named`);
      }
    }
    assert.ok(multiway > 0, 'a multiway report');
    assert.ok(verbatim >= 20, `${verbatim} engine lines compared word for word`);
  });

  test('opponents with different ranges keep a line each', () => {
    const report = readings.flatMap((reading) => (reading.kind === 'report' ? [reading.report] : []))[0];
    assert.ok(report, 'a report');
    const assumptions = [
      ...report.assumptions.filter((line) => !RANGE_LINE.test(line)),
      'Ana holds one of 7 two-card combinations, each equally likely: AA, KK.',
      'Bo holds one of 9 two-card combinations, each equally likely: QQ, JJ.',
    ];
    const lines = coachAssumptions({ ...report, assumptions });
    assert.equal(lines.filter((line) => RANGE_LINE.test(line)).length, 2);
    assert.equal(lines.length, assumptions.length);
  });
});

/** Seat `buttonSeat` deals, and every seat before the reader calls, so all six are in. */
function everyoneIn(seed: number, buttonSeat: number): HandState {
  let { state } = startHand({
    handId: `worst-${seed}-${buttonSeat}`,
    roomId: 'worst',
    handNumber: 1,
    config: TABLE_CONFIG,
    buttonSeat,
    seats: [0, 1, 2, 3, 4, 5].map((seat) => ({ seat, playerId: `p${seat}`, stack: 1_000 })),
    random: createDeterministicRandomForTests(seed),
  });
  while (state.toAct !== 0) {
    const seat = state.toAct ?? -1;
    const legal = redactFor(state, { viewerSeat: seat }).legalActions;
    const passive =
      legal.find((entry) => entry.type === 'call') ?? legal.find((entry) => entry.type === 'check');
    assert.ok(passive, `seat ${seat} can call or check`);
    state = applyAction(state, seat, passive.type === 'call' ? { type: 'call' } : { type: 'check' }).state;
  }
  return state;
}

describe('the longest Why?', () => {
  test('six-handed preflop with every opponent in fits in one Telegram message', () => {
    // The longest of 48 such deals (seeds 1 to 8, every button) measured 4,617 characters before.
    const view = redactFor(everyoneIn(4, 3), { viewerSeat: 0 });
    const random = () => createDeterministicRandomForTests(1);
    const table = newTable('worst', { dealRandom: random, decisionRandom: random });
    assert.equal(view.seats.filter((seat) => !seat.isSelf && seat.status === 'active').length, 5);
    const why = coachWhy({ kind: 'report', at: 'x', report: coachReportFor(view, coachNamer(table, view)) });
    assert.equal(splitForChat(why).length, 1, `${why.length} characters`);
    assert.ok(why.length <= 4_096);
    assert.equal(why.match(/ two-card combinations/g)?.length, 1, 'the shared range is printed once');
    assert.match(
      why,
      /^- .*CO Patient Technician 2.* each hold one of [\d,]+ two-card combinations from the strongest 40%/m,
    );
  });
});

describe('the longest guide Why?', () => {
  test('a raise and a re-raise with five opponents still in fits in one Telegram message', () => {
    // The longest of 240 guide readings (four deals, every button, six betting shapes) was 2,509 characters.
    let { state } = startHand({
      handId: 'longest-guide',
      roomId: 'longest',
      handNumber: 1,
      config: TABLE_CONFIG,
      buttonSeat: 1,
      seats: [0, 1, 2, 3, 4, 5].map((seat) => ({
        seat,
        playerId: `p${seat}`,
        stack: seat === 4 ? 35 : 1_000,
      })),
      random: createDeterministicRandomForTests(2),
    });
    for (const to of [35, 105]) state = applyAction(state, state.toAct ?? -1, { type: 'raise', to }).state;
    assert.equal(state.toAct, READER_SEAT);
    const view = redactFor(state, { viewerSeat: READER_SEAT });
    const random = () => createDeterministicRandomForTests(1);
    const table = newTable('longest', { dealRandom: random, decisionRandom: random });
    const why = coachWhy({ kind: 'report', at: 'x', report: coachReportFor(view, coachNamer(table, view)) });
    assert.match(why, /each of the 2 players who raised or called a raise/);
    assert.match(why, /each of the 3 other players/);
    assert.equal(splitForChat(why).length, 1, `${why.length} characters`);
  });
});

describe('the Coach names a seat', () => {
  test('exactly as the table’s action lines do, and leaves the reader unnamed', () => {
    const view = redactFor(everyoneIn(4, 0), { viewerSeat: READER_SEAT });
    const random = () => createDeterministicRandomForTests(1);
    const table = newTable('names', { dealRandom: random, decisionRandom: random });
    const names = coachNamer(table, view);
    const text = tableText(table, view, null);
    const callers = [...new Set(view.actions.map((logged) => logged.seat))].filter((s) => s !== READER_SEAT);
    assert.ok(callers.length >= 3, `only ${callers.length} opponents acted`);
    for (const seat of callers) {
      const name = names(seat);
      assert.ok(name !== undefined, `seat ${seat} is named`);
      assert.ok(text.includes(`${name} calls`), `${name} calls\n${text}`);
    }
    assert.equal(names(READER_SEAT), undefined);
  });
});

/** Seat 0 deals and shoves its whole stack, every seat before the reader calls, and the reader is last. */
function shovedInto(stacks: readonly number[]): string {
  let { state } = startHand({
    handId: `short-${stacks.join('-')}`,
    roomId: 'short',
    handNumber: 1,
    config: { ...TABLE_CONFIG, maxSeats: stacks.length },
    buttonSeat: 0,
    seats: stacks.map((stack, seat) => ({ seat, playerId: `p${seat}`, stack })),
    random: createDeterministicRandomForTests(9),
  });
  const reader = stacks.length - 1;
  state = applyAction(state, 0, { type: 'raise', to: stacks[0] ?? 0 }).state;
  while (state.toAct !== reader) state = applyAction(state, state.toAct ?? -1, { type: 'call' }).state;
  return coachLine({
    kind: 'report',
    at: 'x',
    report: coachReportFor(redactFor(state, { viewerSeat: reader })),
  });
}

describe('the part of the pot the reader cannot reach', () => {
  test('heads-up is the part of the bet they cannot match, which goes back uncalled', () => {
    const line = shovedInto([310, 40]);
    assert.match(
      line,
      /into 50 units \(the other 270 units are the part of the bet you cannot match, which goes back to the bettor uncalled\)/,
    );
    assert.doesNotMatch(line, /side pot/);
  });

  test('is a side pot when a second opponent can still contest it', () => {
    assert.match(shovedInto([300, 1_000, 40]), /the other 520 units are a side pot you cannot win/);
  });

  test('is uncalled when the second opponent is all in below the reader', () => {
    const line = shovedInto([300, 20, 40]);
    assert.match(line, /the other 260 units are the part of the bet you cannot match/);
    assert.doesNotMatch(line, /side pot/);
  });
});
