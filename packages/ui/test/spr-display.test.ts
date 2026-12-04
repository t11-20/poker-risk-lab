/**
 * The SPR tile classifies the raw ratio and prints it to one decimal, so the printed number must read
 * back inside the band named beside it and the range the sentence under it states. Rendered through
 * `CoachPanel` from real `buildCoachReport` output, the tile and the Coach note must also agree.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CoachReport } from '@prl/contracts';
import { buildCoachReport, exactRange } from '@prl/poker-math';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseCardText } from '../src/cards.ts';
import { describeSpr } from '../src/format.ts';
import { loadComponent } from './support/render-component.ts';

/** The tile's bands as the lesson states them: below 1, 1 to under 3, 3 to under 6, 6 to 13, above 13. */
const BAND_HOLDS: Readonly<Record<string, (x: number) => boolean>> = {
  committed: (x) => x >= 0 && x < 1,
  low: (x) => x >= 1 && x < 3,
  medium: (x) => x >= 3 && x < 6,
  high: (x) => x >= 6 && x <= 13,
  deep: (x) => x > 13,
};

function nextUp(x: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) + 1n);
  return view.getFloat64(0);
}

function nextDown(x: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) - 1n);
  return view.getFloat64(0);
}

const GRID = Array.from({ length: 2001 }, (_, k) => k / 100);
const EDGE_DOUBLES = [1, 3, 6, 13].flatMap((edge) => [nextDown(edge), edge, nextUp(edge)]);

/** The label's figure and band, held to the band's range, the sentence's range and one step of the raw. */
function assertTileReadsInside(spr: number, label: string, meaning: string): number {
  const match = /^(\d+(?:\.\d)?) — ([a-z]+)$/u.exec(label);
  assert.ok(match !== null, `SPR ${spr}: unexpected label "${label}"`);
  const printed = Number(match[1]);
  const band = match[2] ?? '';
  const inside = BAND_HOLDS[band];
  assert.ok(inside !== undefined, `SPR ${spr}: unknown band "${band}"`);
  assert.ok(inside(spr), `SPR ${spr} is not ${band}`);
  assert.ok(inside(printed), `SPR ${spr} reads "${label}": ${printed} is not ${band}`);
  assert.ok(Math.abs(printed - spr) <= 0.1 + 1e-9, `SPR ${spr} reads "${label}"`);
  const plain = Number(spr.toFixed(1));
  if (inside(plain)) assert.equal(printed, plain, `SPR ${spr} moved off its plain rounding: "${label}"`);
  const below = /^Below (\d+)/u.exec(meaning);
  const between = /^Between (\d+) and (\d+)/u.exec(meaning);
  const above = /^Above (\d+)/u.exec(meaning);
  if (below !== null) assert.ok(printed < Number(below[1]), `"${label}" under "${meaning}"`);
  else if (between !== null) {
    assert.ok(
      printed >= Number(between[1]) && printed <= Number(between[2]),
      `"${label}" under "${meaning}"`,
    );
  } else if (above !== null) assert.ok(printed > Number(above[1]), `"${label}" under "${meaning}"`);
  else assert.fail(`SPR ${spr}: the sentence states no range: "${meaning}"`);
  return printed;
}

function cards(text: string): number[] {
  return text.split(' ').map((card) => {
    const value = parseCardText(card);
    assert.notEqual(value, null, card);
    return value ?? -1;
  });
}

describe('the SPR tile reads back inside its own band', () => {
  it('proved (exhaustive over k/100, k=0..2000) plus 12 edge doubles: the label figure is in the band it names', () => {
    let reached = 0;
    for (const spr of [...GRID, ...EDGE_DOUBLES]) {
      const { label, meaning, band } = describeSpr(spr);
      const printed = assertTileReadsInside(spr, label, meaning);
      if (printed !== Number(spr.toFixed(1))) reached += 1;
      assert.equal(label.endsWith(band), true, `SPR ${spr}: data-band ${band} under "${label}"`);
    }
    // Ratios `toFixed(1)` rounds across 1, 3, 6 or 13, on the grid and among the edge doubles: 22.
    assert.ok(reached >= 22, `only ${reached} ratios reached a band edge`);
  });

  it('proved (exhaustive over k/100, k=1..2000): the rendered tile and the Coach note print one figure, inside the band', async () => {
    const CoachPanel = await loadComponent<{ readonly report: CoachReport }>(
      'components/CoachPanel',
      'CoachPanel',
    );
    let notes = 0;
    let reached = 0;
    for (let k = 1; k <= 2000; k += 1) {
      const report = buildCoachReport({
        heroCards: cards('Qh Jc'),
        board: cards('6s 8s 7d 8d 5h'),
        street: 'river',
        opponents: [{ label: 'the caller', range: exactRange(cards('9c 9d')) }],
        pot: 100,
        contestablePot: 100,
        toCall: 0,
        heroCommittedThisStreet: 0,
        heroStack: 100_000,
        opponentStacks: [{ behind: k, committedThisStreet: 0 }],
        bigBlind: 10,
      });
      const spr = report.stackContext.spr;
      const markup = renderToStaticMarkup(
        createElement(CoachPanel, { report: JSON.parse(JSON.stringify(report)) }),
      );
      const tile =
        /Stack-to-pot ratio<.*?<dd class="prl-stat__value"><span>([^<]+)<\/span><\/dd><\/dl><p class="prl-stat__note">([^<]+)<\/p>/u.exec(
          markup,
        );
      assert.ok(tile !== null, `SPR ${spr}: no stack-to-pot tile in the panel`);
      const printed = assertTileReadsInside(spr, tile[1] ?? '', tile[2] ?? '');
      if (printed !== Number(spr.toFixed(1))) reached += 1;
      const note = /At an SPR of ([\d.]+) /u.exec(markup);
      if (note === null) continue;
      notes += 1;
      assert.equal(Number(note[1]), printed, `SPR ${spr}: the tile says ${tile[1]}, the note ${note[1]}`);
    }
    assert.equal(notes, 1299, 'k = 1..299 and 1001..2000 carry a depth note');
    assert.ok(reached >= 18, `only ${reached} panels reached a band edge`);
  });
});
