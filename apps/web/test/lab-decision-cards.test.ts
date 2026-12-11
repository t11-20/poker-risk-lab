import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { CoachReport, Scenario } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { scenarioFixture } from '../src/fixtures/scenarios.ts';
import { type ScenarioTable, scenarioToPlayerView } from '../src/lib/scenario-view.ts';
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

it('labels each decision card group while keeping one accessible name for the hand and board', () => {
  const fixture = scenarioFixture('flop-flush-draw-price');
  assert.ok(fixture !== null);
  const table = scenarioToPlayerView(fixture.scenario);
  assert.ok(table !== null && table.view.board.length === 3, 'needs a flop spot');
  const html = markup(
    createElement(ScenarioStage, {
      ...table,
      ...fixture,
      bigBlind: fixture.scenario.bigBlind,
      seatNames: {},
      glossary: [],
      nextHref: null,
    }),
  );
  const glance = /class="prl-hand-glance"[\s\S]*?(?=<div class="prl-sizer)/u.exec(html)?.[0];
  assert.ok(glance, 'the decision has no hand and board');
  assert.match(glance, /role="img" aria-label="Your cards: [^"]+Board: [^"]+"/u);
  assert.match(glance, /class="prl-hand-glance__group" aria-hidden="true"><span[^>]*>Your cards<\/span>/u);
  assert.match(glance, /prl-hand-glance__board" aria-hidden="true"><span[^>]*>Community cards<\/span>/u);
});
