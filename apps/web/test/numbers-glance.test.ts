/**
 * The glance repeats the Coach panel's equity and break-even over the spot editor's inputs, so the two are
 * rendered from one report and compared as a reader sees them.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { content } from '@prl/content';
import type { CoachReport } from '@prl/contracts';
import { buildCoachReport } from '@prl/poker-math';
import { createElement, type ReactElement } from 'react';
import type { ReportState } from '../src/lib/use-spot-report.ts';
import { coachInputFor } from './lab-coach-input.ts';
import { importPage, markup } from './page-render.ts';

const { NumbersGlance } = await importPage<{ NumbersGlance(props: { state: ReportState }): ReactElement }>(
  '../src/components/NumbersGlance.tsx',
);
const { CoachPanel } = await importPage<{
  CoachPanel(props: { report: CoachReport; title: string }): ReactElement;
}>('../../../packages/ui/src/index.ts');

function reportFor(id: string): CoachReport {
  const scenario = content().scenarios.find((one) => one.id === id);
  assert.ok(scenario !== undefined, `no scenario ${id}`);
  return buildCoachReport(coachInputFor(scenario));
}

const PRICED = reportFor('fl-same-cards-under-the-gun');
const FREE = reportFor('fl-big-blind-option-limped-pot');
assert.notEqual(PRICED.potOdds.oddsRatio, null, 'the priced spot now has nothing to call');
assert.equal(FREE.potOdds.oddsRatio, null, 'the free spot now has a price');

interface Glance {
  readonly figures: readonly (readonly [string, string | null])[];
  readonly state: string | null;
  readonly kind: string | null;
  readonly html: string;
}

function glance(state: ReportState): Glance {
  const html = markup(createElement(NumbersGlance, { state }));
  const figures = [
    ...html.matchAll(
      /<span class="prl-spot-editor__glance-figure">([^<]*)(?:<span class="prl-spot-editor__glance-value"> ([^<]*)<\/span>)?<\/span>/gu,
    ),
  ].map((match) => [match[1] ?? '', match[2] ?? null] as const);
  return {
    figures,
    state: /<span class="prl-spot-editor__glance-state">([^<]*)<\/span>/u.exec(html)?.[1] ?? null,
    kind: /data-state="([^"]*)"/u.exec(html)?.[1] ?? null,
    html,
  };
}

/** The figure and its unit as the panel draws them under a metric's label. */
function panelFigure(report: CoachReport, label: string): string {
  const html = markup(createElement(CoachPanel, { report, title: 'The analysis' }));
  const at = html.indexOf(`>${label}</span>`);
  assert.notEqual(at, -1, `the panel has no "${label}" metric`);
  const figure =
    /<span class="prl-metric__value[^"]*"[^>]*>([^<]*)<\/span><span class="prl-metric__unit[^"]*"[^>]*>([^<]*)</u.exec(
      html.slice(at),
    );
  assert.ok(figure !== null, `no figure under "${label}"`);
  return `${figure[1]}${figure[2]}`;
}

describe('the glance as rendered', () => {
  for (const [kind, state] of [
    ['ready', { kind: 'ready', report: PRICED, ms: 1 }],
    ['working', { kind: 'working', previous: PRICED }],
  ] as const) {
    it(`shows the panel's own equity and break-even while ${kind} (REGRESSION)`, () => {
      assert.deepEqual(glance(state).figures, [
        ['Equity', panelFigure(PRICED, 'Your share of the pot')],
        ['Break-even', panelFigure(PRICED, 'Break-even equity')],
      ]);
    });
  }

  it('words a free call as the panel does, and prices nothing', () => {
    const free = glance({ kind: 'ready', report: FREE, ms: 1 });
    assert.deepEqual(free.figures, [
      ['Equity', panelFigure(FREE, 'Your share of the pot')],
      ['Nothing to call', null],
    ]);
    assert.match(markup(createElement(CoachPanel, { report: FREE, title: 'x' })), /Nothing to call/u);
  });

  it('says in words which state its figures are in (REGRESSION)', () => {
    const cases: readonly (readonly [ReportState, string, number])[] = [
      [{ kind: 'ready', report: PRICED, ms: 1 }, 'Up to date', 2],
      [{ kind: 'working', previous: PRICED }, 'Updating', 2],
      [{ kind: 'working', previous: null }, 'Updating', 0],
      [{ kind: 'idle' }, 'No numbers yet', 0],
      [{ kind: 'refused', message: 'x' }, 'No numbers for this spot', 0],
    ];
    for (const [state, word, count] of cases) {
      const shown = glance(state);
      assert.equal(shown.state, word);
      assert.equal(shown.kind, state.kind, 'the stale-figure style keys on data-state');
      assert.equal(shown.figures.length, count);
    }
  });

  it('is not a live region, because it changes on every key (REGRESSION)', () => {
    for (const state of [
      { kind: 'ready', report: PRICED, ms: 1 },
      { kind: 'working', previous: PRICED },
    ] as const) {
      const { html } = glance(state);
      assert.doesNotMatch(html, /aria-live|aria-busy|role="(?:status|alert|log|marquee|timer)"/u);
    }
  });
});
