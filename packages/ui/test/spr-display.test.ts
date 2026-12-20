/**
 * The SPR tile classifies the raw ratio and prints it to one place, or more where one place would read in
 * the next band, so the figure reads back inside the band named beside it. Rendered through `CoachPanel`
 * from real `buildCoachReport` output, the tile, the Coach note and the working sentence print one figure
 * near an edge. The oracle is poker-math's `test/support/spr-figures.ts`, in exact arithmetic.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CoachReport } from '@prl/contracts';
import { buildCoachReport, exactRange, stackToPotRatio } from '@prl/poker-math';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  accepted,
  bandIndex,
  bandIndexByName,
  gapIn,
  isAccepted,
  nearEdgeRatios,
  placesOf,
  type Ratio,
  sprRatios,
} from '../../poker-math/test/support/spr-figures.ts';
import { parseCardText } from '../src/cards.ts';
import { describeSpr } from '../src/format.ts';
import { loadComponent, type Renderable } from './support/render-component.ts';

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

const EDGE_DOUBLES = [1, 3, 6, 13].flatMap((edge) => [nextDown(edge), edge, nextUp(edge)]);

/** One place, trailing zeros dropped: what the tile prints for an SPR off a band edge. */
function onePlaceTile(spr: number): string {
  return spr.toFixed(1).replace(/\.?0+$/u, '');
}

/** Two places, trailing zeros dropped: what the working sentence prints off a band edge. */
function twoPlaceSentence(spr: number): string {
  return spr.toFixed(2).replace(/0+$/u, '').replace(/\.$/u, '');
}

/** The label's figure and band, held to the band's range and the range the sentence under it states. */
function tileParts(spr: number, label: string, meaning: string): { figure: string; band: string } {
  const match = /^(\d+(?:\.\d+)?) — ([a-z]+)$/u.exec(label);
  assert.ok(match !== null, `SPR ${spr}: unexpected label "${label}"`);
  const figure = match[1] ?? '';
  const printed = Number(figure);
  const band = match[2] ?? '';
  const inside = BAND_HOLDS[band];
  assert.ok(inside !== undefined, `SPR ${spr}: unknown band "${band}"`);
  assert.ok(inside(spr), `SPR ${spr} is not ${band}`);
  assert.ok(inside(printed), `SPR ${spr} reads "${label}": ${printed} is not ${band}`);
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
  return { figure, band };
}

/** The working sentence's figure, which prints at two places. */
function sentenceFigure(text: string): string {
  const match = /= ([\d.]+)\. There are ([\d.]+) pots behind/u.exec(text);
  assert.ok(match !== null, text);
  assert.equal(match[1], match[2]);
  return match[1] ?? '';
}

/**
 * Near an edge every figure has gained places, and they are one string. Off it the tile is main's and the
 * sentence agrees with it to the tile's place: never "0.9" over "0.99".
 */
function assertOneFigure(where: string, tile: string, sentence: string, spr: number): boolean {
  const escalated = placesOf(tile, 1) > 1 || placesOf(sentence, 2) > 2;
  if (escalated) {
    assert.equal(tile, sentence, `${where}: the tile says ${tile}, the sentence ${sentence}`);
    return true;
  }
  assert.ok(gapIn(tile, sentence, 2) <= 5n, `${where}: tile ${tile} is not sentence ${sentence} to a place`);
  assert.equal(tile, onePlaceTile(spr), `${where}: the tile changed off an edge`);
  assert.equal(sentence, twoPlaceSentence(spr), `${where}: the sentence changed off an edge`);
  return false;
}

function cards(text: string): number[] {
  return text.split(' ').map((card) => {
    const value = parseCardText(card);
    assert.notEqual(value, null, card);
    return value ?? -1;
  });
}

function report(ratio: Ratio): CoachReport {
  return buildCoachReport({
    heroCards: cards('Qh Jc'),
    // The turn, because on the river no card is left for the deep-stack note's "keep improving".
    board: cards('6s 8s 7d 8d'),
    street: 'turn',
    opponents: [{ label: 'the caller', range: exactRange(cards('9c 9d')) }],
    pot: ratio.den,
    contestablePot: ratio.den,
    toCall: 0,
    heroCommittedThisStreet: 0,
    heroStack: 10_000_000,
    opponentStacks: [{ behind: ratio.num, committedThisStreet: 0 }],
    bigBlind: 10,
  });
}

type Panel = Renderable<{ readonly report: CoachReport }>;

function coachPanel(): Promise<Panel> {
  return loadComponent<{ readonly report: CoachReport }>('components/CoachPanel', 'CoachPanel');
}

/** The tile's label and sentence, the working sentence's figure and the Coach note's, as rendered. */
function rendered(CoachPanel: Panel, ratio: Ratio) {
  const built = report(ratio);
  const spr = built.stackContext.spr;
  const markup = renderToStaticMarkup(
    createElement(CoachPanel, { report: JSON.parse(JSON.stringify(built)) }),
  );
  const found =
    /Stack-to-pot ratio<.*?<dd class="prl-stat__value"><span>([^<]+)<\/span><\/dd><\/dl><p class="prl-stat__note">([^<]+)<\/p>/u.exec(
      markup,
    );
  assert.ok(found !== null, `SPR ${spr}: no stack-to-pot tile in the panel`);
  const tile = tileParts(spr, found[1] ?? '', found[2] ?? '');
  const note = /At an SPR of ([\d.]+) /u.exec(markup)?.[1] ?? null;
  return { spr, label: found[1] ?? '', tile: tile.figure, sentence: sentenceFigure(markup), note };
}

describe('the SPR tile reads back inside its own band', () => {
  it('examples: the figures the review named', () => {
    assert.equal(describeSpr(0.999).label, '0.999 — committed');
    assert.equal(describeSpr(24 / 25).label, '0.96 — committed');
    assert.equal(describeSpr(2.97).label, '2.97 — low');
    assert.equal(describeSpr(13.04).label, '13.04 — deep');
    assert.equal(describeSpr(12.96).label, '13 — high');
    assert.equal(describeSpr(2.47).label, '2.5 — low');
  });

  it('examples: a rendered panel prints one figure in its tile, its working sentence and its Coach note', async () => {
    const CoachPanel = await coachPanel();
    for (const [ratio, shown] of [
      [{ num: 999, den: 1000 }, '0.999'],
      [{ num: 24, den: 25 }, '0.96'],
      [{ num: 297, den: 100 }, '2.97'],
      [{ num: 1304, den: 100 }, '13.04'],
    ] as const) {
      const panel = rendered(CoachPanel, ratio);
      assertOneFigure(`SPR ${panel.spr}`, panel.tile, panel.sentence, panel.spr);
      assert.deepEqual([panel.tile, panel.sentence, panel.note], [shown, shown, shown], `SPR ${panel.spr}`);
    }
  });

  it('proved (exhaustive over stacks 0..600 into pots 1..300, 1e-4 steps within 0.1 of 1, 3, 6, 10, 13, k/100 to 20) plus 12 edge doubles: the tile figure is accepted, one string with the sentence near an edge', () => {
    let cases = 0;
    let escalated = 0;
    for (const ratio of sprRatios()) {
      const spr = ratio.num / ratio.den;
      const { label, meaning, band } = describeSpr(spr);
      const tile = tileParts(spr, label, meaning);
      assert.equal(label.endsWith(band), true, `SPR ${spr}: data-band ${band} under "${label}"`);
      assert.equal(bandIndexByName(tile.band), bandIndex(BigInt(ratio.num), BigInt(ratio.den)));
      const ok = accepted(ratio, 1);
      assert.ok(isAccepted(tile.figure, ok), `${ratio.num}/${ratio.den} reads "${label}"`);
      assert.equal(placesOf(tile.figure, 1) > 1, ok.nearEdge, `${ratio.num}/${ratio.den} reads "${label}"`);
      const sentence = sentenceFigure(stackToPotRatio(ratio.num, ratio.den).explanation);
      if (assertOneFigure(`${ratio.num}/${ratio.den}`, tile.figure, sentence, spr)) escalated += 1;
      cases += 1;
    }
    for (const spr of EDGE_DOUBLES) {
      const { label, meaning } = describeSpr(spr);
      tileParts(spr, label, meaning);
    }
    assert.equal(cases, 180_300 + 10_005 + 2001);
    // Ratios whose one-place rounding can read across 1, 3, 6 or 13.
    assert.ok(escalated >= 3000, `only ${escalated} ratios reached a band edge`);
  });

  it('proved (exhaustive over k/100 for k = 1..2000 and 1e-4 steps within 0.01 of 1, 3, 6, 10, 13): the rendered tile, Coach note and working sentence print one figure near an edge', async () => {
    const CoachPanel = await coachPanel();
    let notes = 0;
    let escalated = 0;
    // The full 0.1 reach is the test above, unrendered: a render each costs about 5 ms.
    const ratios = [
      ...Array.from({ length: 2000 }, (_, k) => ({ num: k + 1, den: 100 })),
      ...nearEdgeRatios(100),
    ];
    for (const ratio of ratios) {
      const { spr, label, tile, sentence, note } = rendered(CoachPanel, ratio);
      assert.ok(isAccepted(tile, accepted(ratio, 1)), `SPR ${spr}: the tile reads "${label}"`);
      if (assertOneFigure(`SPR ${spr}`, tile, sentence, spr)) escalated += 1;
      if (note === null) continue;
      notes += 1;
      if (placesOf(tile, 1) > 1) assert.equal(note, tile, `SPR ${spr}: tile ${tile}, note ${note}`);
      else assert.equal(note, spr.toFixed(1), `SPR ${spr}: the note changed off an edge`);
      assert.equal(Number(note), Number(tile), `SPR ${spr}: the tile says ${tile}, the note ${note}`);
    }
    // k = 1..299 and 1001..2000, and of the steps those under 3 or over 10.
    assert.equal(notes, 1299 + 201 + 100 + 100 + 201);
    assert.ok(escalated >= 200, `only ${escalated} panels reached a band edge`);
  });
});
