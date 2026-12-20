/**
 * A scenario that gives the opponent an exact hand says so to the reader ("You can see the opponent's
 * cards here"), and the puzzle is solved from those cards, so the table must draw them face up.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import type { CoachReport, Scenario } from '@prl/contracts';
import { parseCards } from '@prl/poker-engine';
import { createElement, type ReactElement } from 'react';
import { LAB_SCENARIOS, scenarioFixture } from '../src/fixtures/scenarios.ts';
import { type ScenarioTable, scenarioSeatName, scenarioToPlayerView } from '../src/lib/scenario-view.ts';
import { importPage, markup } from './page-render.ts';

const { ScenarioStage } = await importPage<{
  ScenarioStage(
    props: Pick<ScenarioTable, 'view' | 'legalActions'> & {
      scenario: Scenario;
      analysis: CoachReport;
      bigBlind: number;
      seatNames: Readonly<Record<number, string>>;
      glossary: readonly [];
      nextHref: null;
    },
  ): ReactElement;
}>('../src/components/ScenarioStage.tsx');
// After `page-render`, whose hooks are what let Node load the package's `.tsx`.
const { describeCard } = await import('@prl/ui');

/** The phrasings the bundled scenarios use to tell the reader the opponent's hand. */
const SAYS_VISIBLE = [
  /\bcan see (?:the|their|your) opponent'?s? (?:hole )?cards\b/iu,
  /\b(?:cards|aces|kings|queens|hand) (?:is|are) (?:face up|shown|visible)\b/iu,
  /\bthey are shown so you can\b/iu,
  /\bholds exactly the\b/iu,
];

function saysOpponentVisible(scenario: Scenario): boolean {
  const text = [scenario.question, scenario.facingAction, ...scenario.assumptions];
  return text.some((line) => SAYS_VISIBLE.some((phrase) => phrase.test(line)));
}

function disagreements(list: readonly Scenario[]): string[] {
  const wrong: string[] = [];
  for (const scenario of list) {
    const table = scenarioToPlayerView(scenario);
    assert.ok(table !== null, `${scenario.id} did not stage`);
    const drawn = table.view.seats.filter((seat) => !seat.isSelf && seat.holeCards !== null).length;
    const says = saysOpponentVisible(scenario);
    if (says !== drawn > 0) wrong.push(`${scenario.id}: says ${String(says)}, draws ${String(drawn)}`);
  }
  return wrong;
}

function byId(id: string): Scenario {
  const scenario = scenarios().find((each) => each.id === id);
  assert.ok(scenario !== undefined, `no bundled scenario ${id}`);
  return scenario;
}

describe('Lab opponent cards', () => {
  const all = [...scenarios(), ...LAB_SCENARIOS];

  it('draws an opponent whose exact hand is given face up, with those cards', () => {
    const table = scenarioToPlayerView(byId('fl-small-straight-beats-trips'));
    assert.ok(table !== null);
    const opponent = table.view.seats.find((seat) => seat.seat === 0);
    assert.ok(opponent !== undefined && !opponent.isSelf);
    assert.deepEqual(opponent.holeCards, parseCards('AsAd'));
  });

  it('names a face-up opponent card to a screen reader, as it names the reader’s', () => {
    const scenario = byId('fl-small-straight-beats-trips');
    const table = scenarioToPlayerView(scenario);
    assert.ok(table !== null);
    const seatNames: Record<number, string> = {};
    for (const seat of scenario.seats) seatNames[seat.seat] = scenarioSeatName(seat);
    // Any report renders the table; the analysis is not under test.
    const analysis = scenarioFixture('flop-flush-draw-price')?.analysis;
    assert.ok(analysis !== undefined);
    const html = markup(
      createElement(ScenarioStage, {
        ...table,
        scenario,
        analysis,
        bigBlind: scenario.bigBlind,
        seatNames,
        glossary: [],
        nextHref: null,
      }),
    );
    // Both opponents are named "Opponent": the button holds the aces, and the small blind has folded.
    const rows = [...html.matchAll(/>Opponent hole cards<\/figcaption>[\s\S]*?<\/figure>/gu)].map(
      (m) => m[0],
    );
    assert.equal(rows.length, 2, 'expected one card row per opponent');
    const names = parseCards('AsAd').map((card) => describeCard(card)?.accessibleName);
    const named = rows.filter((row) => names.every((name) => row.includes(`aria-label="${String(name)}"`)));
    assert.equal(named.length, 1, 'no opponent row names the ace of spades and the ace of diamonds');
    assert.ok(!named[0]?.includes('face-down card'), 'the known hand still draws a card back');
    const folded = rows.find((row) => row !== named[0]);
    assert.ok(folded !== undefined && !folded.includes('role="img"'), 'the folded seat was dealt cards');
  });

  it('draws opponent cards face up exactly when the scenario tells the reader them', () => {
    const promised = all.filter(saysOpponentVisible).length;
    assert.ok(
      all.length >= 42,
      `only ${String(all.length)} scenario(s) were read; a sweep of nothing passes`,
    );
    assert.ok(
      promised >= 12,
      `only ${String(promised)} scenario(s) name the hand; a phrase stopped matching`,
    );
    assert.deepEqual(disagreements(all), [], 'a scenario’s words and its table disagree about the cards');
  });

  it('reports a disagreement in either direction', () => {
    const known = byId('fl-small-straight-beats-trips');
    const backs = {
      ...known,
      seats: known.seats.map((seat) => {
        if (seat.isHero === true) return seat;
        const { holeCards: _cards, ...faceDown } = seat;
        return faceDown;
      }),
    };
    const ranged = byId('eq-flush-draw-turn-small-bet');
    const shown = {
      ...ranged,
      seats: ranged.seats.map((seat) => (seat.isHero === true ? seat : { ...seat, holeCards: '2c 2d' })),
    };
    assert.deepEqual(disagreements([backs, shown]), [
      'fl-small-straight-beats-trips: says true, draws 0',
      'eq-flush-draw-turn-small-bet: says false, draws 1',
    ]);
  });

  it('draws the exact hand an exact opponent range names', () => {
    const wrong: string[] = [];
    for (const scenario of all) {
      const range = scenario.opponentRange;
      if (range.kind !== 'exact') continue;
      const table = scenarioToPlayerView(scenario);
      assert.ok(table !== null);
      const shown = table.view.seats.filter((seat) => !seat.isSelf && seat.holeCards !== null);
      const expected = JSON.stringify(parseCards(range.cards));
      if (shown.length !== 1 || JSON.stringify(shown[0]?.holeCards) !== expected) wrong.push(scenario.id);
    }
    assert.deepEqual(wrong, [], 'an exact range was not the hand on the table');
  });
});
