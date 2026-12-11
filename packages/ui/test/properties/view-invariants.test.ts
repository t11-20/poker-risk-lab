/**
 * Properties of the pure view logic: how a call is priced and named, the one SPR classifier, the
 * number formatters and the radar's clamp. Each oracle restates the rule a player or reader would
 * state, with its own arithmetic, so it cannot share a blind spot with the code it checks.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { sprBandFor } from '@prl/poker-math';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { type HandState, redactFor } from '../../../poker-engine/src/index.ts';
import { describeSpr, formatChips, formatPercent, formatSignedUnits, formatUnits } from '../../src/format.ts';
import { formatProbability, PROBABILITY_TOLERANCE } from '../../src/probability.ts';
import {
  RADAR_LABEL_GUTTER,
  RADAR_LABEL_RADIUS,
  RADAR_MARKER_WIDTH_EM,
  RADAR_RADIUS,
  RADAR_WORD_WIDTH_EM,
  radarLabelRoom,
} from '../../src/radar.ts';
import type { LegalAction, PlayerView, TableAction } from '../../src/view-types.ts';
import { argumentsOf, declarationsOf, evaluateCss } from '../support/css-math.ts';
import { findAll, hasClass, markupTree } from '../support/markup-tree.ts';
import { loadComponent } from '../support/render-component.ts';
import { type Decision, intBelow, mulberry32, nextDown, nextUp, playHand } from './view-generate.ts';

const SRC = new URL('../../src/', import.meta.url);

/** Thousands grouped by division, not by slicing a string, so it cannot copy `groupThousands`. */
function grouped(value: number): string {
  let rest = BigInt(Math.abs(value));
  const groups: string[] = [];
  do {
    groups.unshift(String(rest % 1000n));
    rest /= 1000n;
  } while (rest > 0n);
  const body = groups.map((group, index) => (index === 0 ? group : group.padStart(3, '0'))).join(',');
  return value < 0 ? `-${body}` : body;
}

/** Reads a grouped integer back, refusing any comma not three digits from the next. */
function parseGrouped(text: string): number | null {
  if (!/^-?\d{1,3}(?:,\d{3})*$/u.test(text) || /^-?0\d/u.test(text)) return null;
  return Number(text.replaceAll(',', ''));
}

function unitsWord(amount: number): string {
  return `${grouped(amount)} ${Math.abs(amount) === 1 ? 'unit' : 'units'}`;
}

describe('P10: one SPR classifier', () => {
  /** The rule as the coach teaches it: below 1, below 3, below 6, up to and including 13, above. */
  function bandByRule(spr: number): string {
    if (!Number.isFinite(spr) || spr < 0) return 'unknown';
    const edges: ReadonlyArray<readonly [number, boolean, string]> = [
      [1, false, 'committed'],
      [3, false, 'low'],
      [6, false, 'medium'],
      [13, true, 'high'],
    ];
    for (const [edge, inclusive, band] of edges) if (inclusive ? spr <= edge : spr < edge) return band;
    return 'deep';
  }

  const POKER_MATH_NAMES: Readonly<Record<string, string>> = {
    'very-low': 'committed',
    low: 'low',
    medium: 'medium',
    high: 'high',
    'very-high': 'deep',
  };

  /** k/100 for k = 0..2000, both sides of every edge to the last bit, then seeded reals. */
  function sprCases(): { readonly grid: number[]; readonly edges: number[]; readonly random: number[] } {
    const grid = Array.from({ length: 2001 }, (_, k) => k / 100);
    const edges = [0, 1, 3, 6, 13]
      .flatMap((edge) => [nextDown(edge), edge, nextUp(edge)])
      .filter((v) => v >= 0);
    const next = mulberry32(0x5b7);
    const random = Array.from({ length: 5000 }, () => (next() < 0.5 ? next() * 20 : next() * 1000));
    return { grid, edges, random };
  }

  it('proved (exhaustive over the 2,001 SPRs k/100, k = 0..2000) and property-tested (5,000 cases + 14 edge doubles, seed 0x5b7): the tile band is the rule and is sprBandFor', (t) => {
    const { grid, edges, random } = sprCases();
    const reached = new Map<string, number>();
    for (const spr of [...grid, ...edges, ...random]) {
      const band = describeSpr(spr).band;
      assert.equal(band, bandByRule(spr), `SPR ${spr}: the tile says ${band}`);
      assert.equal(band, POKER_MATH_NAMES[sprBandFor(spr)], `SPR ${spr}: the tile and sprBandFor disagree`);
      reached.set(band, (reached.get(band) ?? 0) + 1);
    }
    t.diagnostic(`reach ${JSON.stringify(Object.fromEntries(reached))}`);
    for (const band of ['committed', 'low', 'medium', 'high', 'deep']) {
      assert.ok(
        (reached.get(band) ?? 0) >= 150,
        `band ${band} reached ${reached.get(band) ?? 0} times, floor 150`,
      );
    }
  });

  /**
   * "12.3 — high", or "0.96 — committed" at an edge, read back as a figure and its places, refusing a
   * trailing zero, a stray comma or a band other than `band`.
   */
  function labelFigure(label: string, band: string): { value: number; places: number } | null {
    const match = /^(\d{1,3}(?:,\d{3})*)(?:\.(\d*[1-9]))? — (\w+)$/u.exec(label);
    if (match === null || match[3] !== band || /^0\d/u.test(match[1] ?? '')) return null;
    const fraction = match[2] ?? '';
    return { value: Number(`${(match[1] ?? '').replaceAll(',', '')}.${fraction}0`), places: fraction.length };
  }

  /** Whether a tenth a reader could round `spr` to (both, at an exact tie) reads in another band. */
  function aTenthLeavesTheBand(spr: number, tenthsTimesTen: readonly number[]): boolean {
    return tenthsTimesTen.some((tenths) => bandByRule(tenths / 10) !== bandByRule(spr));
  }

  it('proved (exhaustive over the same 2,001 SPRs) and property-tested (the same 5,000 seeded reals + 4 wide examples): the label shows the nearest tenth then its band, or more places only where a tenth would read in another band', (t) => {
    const { grid, random } = sprCases();
    const reach = { fractional: 0, grouped: 0, edge: 0 };
    grid.forEach((spr, k) => {
      const { label, band } = describeSpr(spr);
      const figure = labelFigure(label, band);
      assert.ok(figure !== null, `SPR ${spr}: "${label}"`);
      // spr = k/100, whose nearest tenths are k/10 rounded, both of them when k ends in 5.
      const nearest = k % 10 === 5 ? [(k - 5) / 10, (k + 5) / 10] : [Math.round(k / 10)];
      if (aTenthLeavesTheBand(spr, nearest)) {
        assert.equal(Math.round(figure.value * 100), k, `SPR ${spr} at an edge: "${label}"`);
        assert.equal(figure.places, 2, `SPR ${spr} at an edge: "${label}"`);
        reach.edge += 1;
      } else {
        assert.ok(figure.places <= 1, `SPR ${spr}: "${label}"`);
        assert.ok(nearest.includes(Math.round(figure.value * 10)), `SPR ${spr}: "${label}"`);
      }
      if (figure.value !== Math.trunc(figure.value)) reach.fractional += 1;
    });
    // Seeded reals stop below 1,000, so the grouped labels come from scripted wide ratios.
    const wide = [1000, 1234.56, 99_999.94, 123_456.75];
    for (const spr of [...random, ...wide]) {
      const { label, band } = describeSpr(spr);
      const figure = labelFigure(label, band);
      assert.ok(figure !== null, `SPR ${spr}: "${label}"`);
      const step = 10 ** -figure.places;
      assert.ok(Math.abs(figure.value - spr) <= step / 2 + 1e-9, `SPR ${spr}: "${label}"`);
      if (aTenthLeavesTheBand(spr, [Math.round(spr * 10)])) {
        assert.ok(figure.places >= 2, `SPR ${spr} at an edge: "${label}"`);
        reach.edge += 1;
      } else assert.ok(figure.places <= 1, `SPR ${spr}: "${label}"`);
      if (figure.value !== Math.trunc(figure.value)) reach.fractional += 1;
      if (label.includes(',')) reach.grouped += 1;
    }
    t.diagnostic(`reach ${JSON.stringify(reach)}`);
    assert.ok(reach.fractional >= 5000, `labels with a tenth reached ${reach.fractional}, floor 5000`);
    assert.equal(reach.grouped, wide.length, `labels of 1,000 or more reached ${reach.grouped}`);
    // k = 95..99, 295..299, 595..599 and 1301..1304 on the grid alone.
    assert.ok(reach.edge >= 19, `labels at a band edge reached ${reach.edge}, floor 19`);
  });

  it('proved (exhaustive over the same 2,001 SPRs): the sentence under the tile names a range that holds the ratio', (t) => {
    let checked = 0;
    for (const spr of sprCases().grid) {
      const { meaning, band } = describeSpr(spr);
      const below = /^Below (\d+) /u.exec(meaning);
      const between = /^Between (\d+) and (\d+) /u.exec(meaning);
      const above = /^Above (\d+) /u.exec(meaning);
      if (below !== null) assert.ok(spr < Number(below[1]), `SPR ${spr} (${band}): "${meaning}"`);
      else if (between !== null)
        assert.ok(spr >= Number(between[1]) && spr <= Number(between[2]), `SPR ${spr}: "${meaning}"`);
      else if (above !== null) assert.ok(spr > Number(above[1]), `SPR ${spr}: "${meaning}"`);
      else assert.fail(`SPR ${spr}: the ${band} sentence states no range: "${meaning}"`);
      checked += 1;
    }
    t.diagnostic(`reach ${checked}`);
    assert.ok(checked >= 2001, `checked ${checked}, floor 2001`);
  });
});

interface ActionBarProps {
  readonly legalActions: readonly LegalAction[];
  readonly onAct: (action: TableAction) => void;
  readonly pot: number;
  readonly toCall: number;
  readonly committedThisStreet: number;
}

interface PokerTableProps {
  readonly view: PlayerView;
  readonly showLastActions?: boolean;
}

interface RenderedButton {
  readonly spoken: string;
  readonly label: string;
  readonly cost: string | null;
}

function buttonsIn(markup: string): RenderedButton[] {
  const pattern =
    /<button[^>]*aria-label="([^"]*)"[^>]*><span class="prl-action-btn__label">([^<]*)<\/span>(?:<span class="prl-action-btn__cost">([^<]*)<\/span>)?<\/button>/gu;
  return [...markup.matchAll(pattern)].map(([, spoken = '', label = '', cost]) => ({
    spoken,
    label,
    cost: cost ?? null,
  }));
}

/** 300 hands, enough for every floor below; P04 renders about 5,700 tables from them in about 3 s. */
const HAND_SEEDS = Array.from({ length: 300 }, (_, index) => 7001 + index);

describe('P04: only the actor is offered actions, folded, all-in and finished seats are not priced, and an all-in call says so', async () => {
  const ActionBar = await loadComponent<ActionBarProps>('components/ActionBar', 'ActionBar');
  const PokerTable = await loadComponent<PokerTableProps>('components/PokerTable', 'PokerTable');
  const hands = HAND_SEEDS.map((seed) => playHand(seed));
  const decisions: Decision[] = hands.flatMap((hand) => hand.decisions);
  const seatOf = (state: HandState, seat: number) => {
    const found = state.seats.find((candidate) => candidate.seat === seat);
    assert.ok(found !== undefined, `seat ${seat} is missing`);
    return found;
  };
  const renderBar = (view: ReturnType<typeof redactFor>, committed: number, toCall = view.amountToCall) =>
    renderToStaticMarkup(
      createElement(ActionBar, {
        legalActions: view.legalActions as readonly LegalAction[],
        onAct: () => undefined,
        pot: view.pots.reduce((sum, pot) => sum + pot.amount, 0),
        toCall,
        committedThisStreet: committed,
      }),
    );

  it(`property-tested (${HAND_SEEDS.length} hands, seeds 7001-7300): the Call button names min(price, stack) and says all in exactly when the stack cannot cover the price`, (t) => {
    const reach = { short: 0, exact: 0, ordinary: 0, check: 0, sizedAllIn: 0 };
    for (const { seed, state, seat } of decisions) {
      const self = seatOf(state, seat);
      const price = state.betLevel - self.committedThisStreet;
      const view = redactFor(state, { viewerPlayerId: self.playerId });
      const buttons = buttonsIn(renderBar(view, self.committedThisStreet));
      const where = `seed ${seed}, seat ${seat}, stack ${self.stack}, price ${price}`;
      const call = buttons.find((button) => button.label.startsWith('Call'));
      if (price <= 0) {
        assert.equal(call, undefined, `${where}: a free spot offered a call`);
        assert.ok(
          buttons.some((button) => button.label === 'Check'),
          `${where}: no Check`,
        );
        reach.check += 1;
      } else {
        const amount = Math.min(price, self.stack);
        const allIn = self.stack <= price;
        assert.deepEqual(
          call,
          {
            label: `Call ${grouped(amount)}`,
            cost: allIn ? 'All in' : null,
            spoken: `call ${unitsWord(amount)}${allIn ? ', all in' : ''}`,
          },
          where,
        );
        if (self.stack < price) reach.short += 1;
        else if (self.stack === price) reach.exact += 1;
        else reach.ordinary += 1;
      }
      const wholeStack = self.stack + self.committedThisStreet;
      for (const sized of buttons.filter((button) => /^(Bet|Raise to) /u.test(button.label))) {
        const to = parseGrouped(sized.label.replace(/^(Bet|Raise to) /u, ''));
        assert.ok(to !== null && to > 0 && to <= wholeStack, `${where}: "${sized.label}" beyond the stack`);
        assert.equal(sized.cost === 'All in', to === wholeStack, `${where}: "${sized.label}" all-in mark`);
        assert.equal(/, all in\b/u.test(sized.spoken), to === wholeStack, `${where}: "${sized.spoken}"`);
        if (to === wholeStack) reach.sizedAllIn += 1;
      }
      for (const button of buttons)
        assert.ok(!/-\d/u.test(button.label + button.spoken), `${where}: negative chips`);
    }
    t.diagnostic(`reach ${JSON.stringify(reach)}`);
    assert.ok(reach.short >= 200, `short all-in calls reached ${reach.short}, floor 200`);
    assert.ok(reach.exact >= 14, `exact all-in calls reached ${reach.exact}, floor 14`);
    assert.ok(reach.ordinary >= 500, `ordinary calls reached ${reach.ordinary}, floor 500`);
    assert.ok(reach.check >= 500, `free spots reached ${reach.check}, floor 500`);
    assert.ok(reach.sizedAllIn >= 150, `all-in bets reached ${reach.sizedAllIn}, floor 150`);
  });

  it(`property-tested (${HAND_SEEDS.length} hands, seeds 7001-7300): folded and all-in seats and finished hands are not priced, and only the actor is offered actions`, (t) => {
    const reach = { folded: 0, allIn: 0, waiting: 0, finished: 0, barFacingBet: 0 };
    const frames = [
      ...decisions.map((decision) => ({ seed: decision.seed, state: decision.state, final: false })),
      ...hands.map((hand, index) => ({ seed: HAND_SEEDS[index] ?? 0, state: hand.final, final: true })),
    ];
    for (const { seed, state, final } of frames) {
      for (const self of state.seats) {
        if (!final && self.seat === state.toAct) continue;
        const view = redactFor(state, { viewerPlayerId: self.playerId });
        const where = `seed ${seed}, ${state.street}, seat ${self.seat} (${self.status})`;
        assert.deepEqual(view.legalActions, [], `${where}: offered an action out of turn`);
        // Handed the price the seat faces, the bar must still take its buttons from legalActions alone.
        const price = Math.max(0, state.betLevel - self.committedThisStreet);
        const bar = renderBar(view, self.committedThisStreet, price);
        assert.ok(
          !bar.includes('<button'),
          `${where}: the bar offers a button out of turn at price ${price}`,
        );
        assert.match(bar, /class="prl-action-bar__idle[^"]*"[^>]*role="status"/u, `${where}: no idle line`);
        if (price > 0) reach.barFacingBet += 1;
        if (final) {
          assert.equal(view.amountToCall, 0, `${where}: a finished hand still prices a call`);
          reach.finished += 1;
        } else if (self.status === 'folded' || self.status === 'allIn') {
          const table = renderToStaticMarkup(
            createElement(PokerTable, { view: view as unknown as PlayerView }),
          );
          assert.ok(!/ to call</u.test(table), `${where}: the table shows a price to call`);
          assert.equal(view.amountToCall, 0, `${where}: quoted ${view.amountToCall}`);
          if (self.status === 'folded') reach.folded += 1;
          else reach.allIn += 1;
        } else if (self.status === 'active') {
          // A waiting seat is held only to the no-action half; whether its badge may show a price is open.
          reach.waiting += 1;
        }
      }
    }
    t.diagnostic(`reach ${JSON.stringify(reach)}`);
    assert.ok(reach.folded >= 600, `folded viewers reached ${reach.folded}, floor 600`);
    assert.ok(reach.allIn >= 1000, `all-in viewers reached ${reach.allIn}, floor 1000`);
    assert.ok(reach.waiting >= 2500, `waiting viewers reached ${reach.waiting}, floor 2500`);
    assert.ok(reach.finished >= 600, `finished-hand viewers reached ${reach.finished}, floor 600`);
    assert.ok(reach.barFacingBet >= 1500, `idle bars facing a bet reached ${reach.barFacingBet}, floor 1500`);
  });

  /** The status line drawn on the seat whose disc shows `seat + 1`, wherever the ring puts it. */
  const plateOf = (view: PlayerView, seat: number): string | undefined => {
    const table = markupTree(
      renderToStaticMarkup(createElement(PokerTable, { view, showLastActions: true })),
    );
    const boxes = findAll(
      table,
      (element) =>
        hasClass(element, 'prl-seat') &&
        findAll(element, (inner) => hasClass(inner, 'prl-seat__avatar'))[0]?.inner === String(seat + 1),
    );
    assert.equal(boxes.length, 1, `seat ${seat} drawn ${boxes.length} times`);
    return findAll(boxes[0] ?? table, (element) => hasClass(element, 'prl-seat__status'))[0]?.inner;
  };

  it(`property-tested (${HAND_SEEDS.length} hands, seeds 7001-7300, three viewers each): a call's plate names what the seat matched, and all in when the stack ran out`, (t) => {
    const reach = { short: 0, covered: 0, ringMoved: 0 };
    for (const { seed, state, seat, action, after } of decisions) {
      if (action.type !== 'call' || after.street !== state.street) continue;
      const before = seatOf(state, seat);
      const price = state.betLevel - before.committedThisStreet;
      // Chip by chip: the seat puts in what it is asked for or what it has, whichever runs out first.
      const matched = before.committedThisStreet + Math.min(price, before.stack);
      const allIn = before.stack <= price;
      const order = after.seats.map((candidate) => candidate.seat);
      const nextSeat = order[(order.indexOf(seat) + 1) % order.length] ?? seat;
      // The caller and the seat after it each rotate the ring, so the plate's place differs from its seat.
      const viewers = ['nobody', before.playerId, seatOf(after, nextSeat).playerId];
      for (const viewerPlayerId of viewers) {
        const view = redactFor(after, { viewerPlayerId }) as unknown as PlayerView;
        assert.equal(
          plateOf(view, seat),
          `called ${grouped(matched)}${allIn ? ', all in' : ''}`,
          `seed ${seed}, seat ${seat}, viewed by ${viewerPlayerId}`,
        );
        if (view.viewerSeat !== null && view.viewerSeat !== order[0]) reach.ringMoved += 1;
      }
      if (allIn) reach.short += 1;
      else reach.covered += 1;
    }
    t.diagnostic(`reach ${JSON.stringify(reach)}`);
    assert.ok(reach.short >= 100, `all-in call plates reached ${reach.short}, floor 100`);
    assert.ok(reach.covered >= 300, `covered call plates reached ${reach.covered}, floor 300`);
    assert.ok(reach.ringMoved >= 1000, `renders with a rotated ring reached ${reach.ringMoved}, floor 1000`);
  });
});

describe('chip and unit labels', () => {
  it('proved (exhaustive over the integers -100,000..100,000): an amount reads back to itself, grouped by threes, with the right sign and noun', (t) => {
    let checked = 0;
    for (let n = -100_000; n <= 100_000; n += 1) {
      const chips = formatChips(n);
      assert.equal(chips, grouped(n), `formatChips(${n})`);
      assert.equal(parseGrouped(chips), n, `formatChips(${n}) reads back`);
      assert.equal(formatUnits(n), unitsWord(n), `formatUnits(${n})`);
      assert.equal(formatSignedUnits(n), `${n > 0 ? '+' : ''}${unitsWord(n)}`, `formatSignedUnits(${n})`);
      checked += 1;
    }
    t.diagnostic(`reach ${checked}`);
    assert.equal(checked, 200_001);
  });

  it('property-tested (20,000 cases, seed 0xc415): every safe integer amount reads back to itself', (t) => {
    const next = mulberry32(0xc415);
    let wide = 0;
    for (let index = 0; index < 20_000; index += 1) {
      const digits = 1 + intBelow(next, 16);
      const magnitude = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(next() * 10 ** digits));
      const n = next() < 0.5 && magnitude > 0 ? -magnitude : magnitude;
      assert.equal(parseGrouped(formatChips(n)), n, `formatChips(${n}) = ${formatChips(n)}`);
      if (Math.abs(n) >= 1e12) wide += 1;
    }
    t.diagnostic(`reach ${wide} wide`);
    assert.ok(wide >= 3000, `amounts of a trillion or more reached ${wide}, floor 3000`);
  });

  it('property-tested (20,000 cases, seed 0x2e70): a fraction of a chip never shows as a negative zero or a minus on nothing', (t) => {
    const next = mulberry32(0x2e70);
    let nearZero = 0;
    for (let index = 0; index < 20_000; index += 1) {
      const value = (next() - 0.5) * (next() < 0.5 ? 1.98 : 2000);
      const shown = formatChips(value);
      const read = parseGrouped(shown);
      assert.ok(read !== null, `formatChips(${value}) = ${shown}`);
      assert.ok(Math.abs(read - value) <= 0.5 + 1e-9, `formatChips(${value}) = ${shown}`);
      assert.ok(!(shown.startsWith('-') && read === 0), `formatChips(${value}) = ${shown}`);
      if (Math.abs(value) < 0.5) nearZero += 1;
    }
    t.diagnostic(`reach ${nearZero} near zero`);
    assert.ok(nearZero >= 2500, `values rounding to zero reached ${nearZero}, floor 2500`);
  });
});

/** A double in [0, 1] as an exact fraction mantissa / 2^shift. */
function exactFraction(value: number): { readonly mantissa: bigint; readonly shift: bigint } {
  if (value === 0) return { mantissa: 0n, shift: 0n };
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const exponent = Number((bits >> 52n) & 0x7ffn);
  const mantissa = (bits & 0xfffffffffffffn) | (exponent === 0 ? 0n : 1n << 52n);
  const power = (exponent === 0 ? 1 : exponent) - 1075;
  assert.ok(power <= 0, `${value} is not a fraction`);
  return { mantissa, shift: BigInt(-power) };
}

describe('percent labels', () => {
  /** Fractions across the range, plus both neighbours of every display tie at each precision. */
  function fractions(seed: number): number[] {
    const next = mulberry32(seed);
    const values = Array.from({ length: 20_000 }, () => (next() < 0.1 ? next() * 1e-3 : next()));
    for (let decimals = 0; decimals <= 3; decimals += 1) {
      const steps = 10 ** (decimals + 2);
      for (let k = 0; k < 400; k += 1) {
        const tie = (intBelow(next, steps) + 0.5) / steps;
        values.push(nextDown(tie), tie, nextUp(tie));
      }
    }
    for (let k = 0; k < 60; k += 1) values.push(1 - next() * 1e-6);
    values.push(0, 1, nextDown(1), Number.MIN_VALUE);
    return values;
  }

  it('property-tested (24,864 fractions, seed 0x9e1, at 0-3 decimals): the label is the exact value rounded, within 2^-30 of a step at a tie', (t) => {
    let ties = 0;
    for (const fraction of fractions(0x9e1)) {
      const { mantissa, shift } = exactFraction(fraction);
      for (let decimals = 0; decimals <= 3; decimals += 1) {
        const shown = formatPercent(fraction, { decimals });
        assert.match(shown, /^\d{1,3}(?:\.\d+)?%$/u, `formatPercent(${fraction}, ${decimals})`);
        const steps = BigInt(shown.slice(0, -1).replace('.', ''));
        // |steps - fraction * 100 * 10^decimals| <= 1/2 + 2^-30, scaled by 2^(shift + 31). The slack is
        // the float product's error, which at 3 decimals reaches about 1e-11 of a step.
        const exact = mantissa * 100n * 10n ** BigInt(decimals);
        const gap = steps * (1n << shift) - exact;
        const distance = gap < 0n ? -gap : gap;
        assert.ok(
          distance * (1n << 31n) <= (1n << shift) * ((1n << 30n) + 1n),
          `formatPercent(${fraction}, { decimals: ${decimals} }) = ${shown}`,
        );
        const offTie = distance * 2n - (1n << shift);
        if ((offTie < 0n ? -offTie : offTie) * (1n << 20n) <= 1n << shift) ties += 1;
      }
    }
    t.diagnostic(`reach ${ties} near ties`);
    assert.ok(ties >= 2400, `values within 2^-20 of a step from a tie reached ${ties}, floor 2400`);
  });

  it('property-tested (24,864 fractions, seed 0x9e1, at 0-3 decimals): a larger fraction never shows a smaller percent, and 100% needs the last half step', (t) => {
    const sorted = fractions(0x9e1).sort((a, b) => a - b);
    for (let decimals = 0; decimals <= 3; decimals += 1) {
      let previous = -1;
      let nearTop = 0;
      for (const fraction of sorted) {
        const shown = Number(formatPercent(fraction, { decimals }).slice(0, -1));
        assert.ok(shown >= previous, `formatPercent(${fraction}, ${decimals}) = ${shown} after ${previous}`);
        previous = shown;
        const halfStep = 0.5 * 10 ** -(decimals + 2);
        if (shown === 100) assert.ok(fraction >= 1 - halfStep - 1e-15, `${fraction} shows 100%`);
        if (fraction > 1 - 10 * halfStep) nearTop += 1;
      }
      const lastBelow = nextDown(1 - 0.5 * 10 ** -(decimals + 2));
      assert.notEqual(formatPercent(lastBelow, { decimals }), `${(100).toFixed(decimals)}%`, `${lastBelow}`);
      t.diagnostic(`reach ${nearTop} near 100% at ${decimals} decimals`);
      assert.ok(
        nearTop >= 50,
        `floor 50: fractions within ten half-steps of 1 at ${decimals} decimals: ${nearTop}`,
      );
    }
  });

  it('property-tested (20,000 cases, seed 0x51a): a probability label exists only inside [0, 1] give or take the tolerance, and never shows a minus', (t) => {
    const next = mulberry32(0x51a);
    const values = Array.from({ length: 20_000 }, () => next() * 3 - 1);
    for (const edge of [-PROBABILITY_TOLERANCE, 1 + PROBABILITY_TOLERANCE, 0, 1]) {
      values.push(nextDown(edge), edge, nextUp(edge));
    }
    const reach = { refused: 0, shown: 0, snapped: 0 };
    for (const value of values) {
      const shown = formatProbability(value);
      const inside = value >= -PROBABILITY_TOLERANCE && value <= 1 + PROBABILITY_TOLERANCE;
      assert.equal(shown !== null, inside, `formatProbability(${value}) = ${shown}`);
      if (shown === null) {
        reach.refused += 1;
        continue;
      }
      assert.match(shown, /^\d{1,3}\.\d%$/u, `formatProbability(${value})`);
      assert.ok(Number(shown.slice(0, -1)) <= 100, `formatProbability(${value}) = ${shown}`);
      if (value < 0 || value > 1) reach.snapped += 1;
      reach.shown += 1;
    }
    t.diagnostic(`reach ${JSON.stringify(reach)}`);
    assert.ok(reach.refused >= 5000 && reach.shown >= 5000, `refused ${reach.refused}, shown ${reach.shown}`);
    assert.ok(reach.snapped >= 4, `snapped values reached ${reach.snapped}, floor 4`);
  });
});

describe('P22: the radar clamp', () => {
  const sheet = readFileSync(new URL('styles/components.css', SRC), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const svg = declarationsOf(sheet, '.prl-radar__svg');
  const plot = declarationsOf(sheet, '.prl-radar__plot');
  const label = declarationsOf(sheet, '.prl-radar__label');
  const KINDS = [
    { name: 'markers', widthEm: RADAR_MARKER_WIDTH_EM, gutter: 0 },
    { name: 'words', widthEm: RADAR_WORD_WIDTH_EM, gutter: RADAR_LABEL_GUTTER },
    { name: 'no labels', widthEm: 0, gutter: 0 },
  ] as const;
  /** Every quarter pixel to Chrome's largest label, 54px. */
  const SIZES = Array.from({ length: 213 }, (_, index) => 1 + index / 4);

  it('proved (exhaustive over label sizes 1-54px in quarter pixels, three label kinds), of the TypeScript model of the clamp (radarLabelRoom is test-only; the stylesheet is checked below): it keeps the plot between half and full size and slides a drawn label out by under 0.5', (t) => {
    let cases = 0;
    for (const kind of KINDS) {
      for (const size of SIZES) {
        const { plotRadius, labelRadius } = radarLabelRoom(size, kind.widthEm, kind.gutter);
        const where = `${kind.name} at ${size}px`;
        assert.ok(
          plotRadius >= RADAR_RADIUS / 2 && plotRadius <= RADAR_RADIUS,
          `${where}: plot ${plotRadius}`,
        );
        assert.ok(
          labelRadius - plotRadius >= RADAR_LABEL_RADIUS - RADAR_RADIUS,
          `${where}: label inside ring`,
        );
        // `axisLabels: 'none'` draws no label, so only the two kinds that draw one are held to the slide.
        if (kind.widthEm > 0) {
          assert.ok(
            labelRadius - RADAR_LABEL_RADIUS < 0.5,
            `${where}: slides ${labelRadius - RADAR_LABEL_RADIUS}`,
          );
        }
        cases += 1;
      }
    }
    t.diagnostic(`reach ${cases}`);
    assert.equal(cases, 639);
  });

  it('property-tested (639 size-kind pairs x 64 shrinks, seed 0x4ad): a shrink computed wrong keeps the plot between half and full size and a label within 0.5 of its place', (t) => {
    assert.ok(svg.size > 0 && plot.size > 0 && label.size > 0, 'components.css has no radar rules');
    const [factor = ''] = argumentsOf(plot.get('transform') ?? '', 'scale');
    const [slide = ''] = argumentsOf(label.get('transform') ?? '', 'translate');
    const next = mulberry32(0x4ad);
    const shrinks = [-3, -1, -0.5, -0.4, 0, 0.25, 0.5, 0.9, 1, 2];
    while (shrinks.length < 64) shrinks.push(next() * 8 - 4);
    let outsideRange = 0;
    for (const kind of KINDS) {
      for (const size of SIZES) {
        for (const shrink of shrinks) {
          const vars = new Map<string, string>([
            ['--prl-type-label-sm', `${size}px`],
            ['--prl-radar-gutter', `${kind.gutter}px`],
            ['--prl-radar-label-width', String(kind.widthEm)],
          ]);
          for (const [name, value] of [...svg, ...plot, ...label])
            if (name.startsWith('--')) vars.set(name, value);
          vars.set('--prl-radar-plot-shrink', shrink.toFixed(6));
          vars.set('--prl-radar-dx', '1');
          const where = `${kind.name} at ${size}px, shrink ${shrink}`;
          const scale = evaluateCss(factor, vars);
          assert.ok(scale >= 0.5 && scale <= 1, `${where}: scale ${scale}`);
          assert.ok(evaluateCss(slide, vars) <= 0.5, `${where}: slides out ${evaluateCss(slide, vars)}`);
          if (shrink < 0 || shrink > 0.5) outsideRange += 1;
        }
      }
    }
    t.diagnostic(`reach ${outsideRange} outside [0, 0.5]`);
    assert.ok(outsideRange >= 30_000, `shrinks outside [0, 0.5] reached ${outsideRange}, floor 30,000`);
  });
});
