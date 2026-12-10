/**
 * The glance repeats the Coach panel's equity and break-even over the spot editor's inputs, so the two are
 * rendered from one report and compared as a reader sees them.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { content } from '@prl/content';
import type { CoachReport } from '@prl/contracts';
import { buildCoachReport } from '@prl/poker-math';
import { createElement, type ReactElement } from 'react';
import type { ReportState } from '../src/lib/use-spot-report.ts';
import { coachInputFor } from './lab-coach-input.ts';
import { importPage, markup } from './page-render.ts';

const { NumbersGlance } = await importPage<{
  NumbersGlance(props: { state: ReportState; waiting?: string }): ReactElement;
}>('../src/components/NumbersGlance.tsx');
const { AnalysisBody } = await importPage<{
  AnalysisBody(props: { state: ReportState; waiting: string | null }): ReactElement;
}>('../src/components/SpotEditor.tsx');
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
const EXACT = reportFor('fl-gutshot-facing-turn-bet');
assert.equal(PRICED.equity.method, 'monte-carlo', 'the priced spot is no longer sampled');
assert.equal(EXACT.equity.method, 'exact-enumeration', 'the exact spot is now sampled');
assert.notEqual(PRICED.potOdds.oddsRatio, null, 'the priced spot now has nothing to call');
assert.equal(FREE.potOdds.oddsRatio, null, 'the free spot now has a price');

interface Method {
  readonly glyph: string | null;
  readonly name: string | null;
  readonly interval: string | null;
}

interface Glance {
  readonly figures: readonly (readonly [string, string | null])[];
  readonly equity: Method;
  readonly state: string | null;
  readonly kind: string | null;
  readonly html: string;
}

function glance(state: ReportState): Glance {
  const html = markup(createElement(NumbersGlance, { state }));
  const chunks = html.split('<span class="prl-spot-editor__glance-figure">').slice(1);
  const inner = (chunk: string, name: string): string | null =>
    new RegExp(`<span class="prl-spot-editor__glance-${name}"[^>]*> ?([^<]*)</span>`, 'u').exec(chunk)?.[1] ??
    null;
  const figures = chunks.map(
    (chunk) => [(/^[^<]*/u.exec(chunk)?.[0] ?? '').trim(), inner(chunk, 'value')] as const,
  );
  const equity = chunks[0] ?? '';
  return {
    figures,
    equity: {
      glyph: inner(equity, 'method'),
      name: /<span class="prl-visually-hidden">, ([^<]*)<\/span>/u.exec(equity)?.[1] ?? null,
      interval:
        /<span class="prl-spot-editor__glance-interval"> ?<span>([^<]*)<\/span><\/span>/u.exec(equity)?.[1] ??
        null,
    },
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

/** The method chip and the interval the panel draws beside its equity. */
function panelMethod(report: CoachReport): Method {
  const html = markup(createElement(CoachPanel, { report, title: 'The analysis' }));
  const chip =
    /<span class="prl-chip prl-coach__method"[^>]*><span class="prl-chip__glyph" aria-hidden="true">([^<]*)<\/span>([^<]*)<\/span>/u.exec(
      html,
    );
  assert.ok(chip !== null, 'the panel has no method chip');
  const after = html.slice(html.indexOf('>Your share of the pot</span>'));
  const figure =
    /<span class="prl-metric__figure">(?:<span class="prl-metric__(?:value|unit|interval)[^>]*>[^<]*<\/span>)*/u.exec(
      after,
    )?.[0] ?? '';
  const interval = /<span class="prl-metric__interval[^>]*>([^<]*)<\/span>/u.exec(figure)?.[1] ?? null;
  return { glyph: chip[1] ?? null, name: chip[2] ?? null, interval };
}

describe('the glance as rendered', () => {
  for (const [name, report] of [
    ['a sampled', PRICED],
    ['an exact', EXACT],
  ] as const) {
    it(`names ${name} equity's method and interval as the panel does (REGRESSION)`, () => {
      const shown = glance({ kind: 'ready', report, ms: 1 });
      assert.deepEqual(shown.equity, panelMethod(report));
      assert.notEqual(shown.equity.glyph, null, 'a bare percentage with no method');
      assert.equal(shown.equity.interval === null, report.equity.method === 'exact-enumeration');
    });
  }

  for (const [kind, state] of [
    ['ready', { kind: 'ready', report: PRICED, ms: 1 }],
    ['working', { kind: 'working', previous: PRICED }],
  ] as const) {
    it(`shows the panel's own equity and break-even while ${kind}`, () => {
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
      [{ kind: 'idle', previous: null }, 'No numbers yet', 0],
      [{ kind: 'idle', previous: PRICED }, 'Out of date. Check the marked fields.', 0],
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

describe('the analysis while the spot is incomplete', () => {
  const FLOP = 'The flop needs all three cards, or none.';

  it('names the missing cards in the stale glance without repeating the old figures', () => {
    const html = markup(
      createElement(NumbersGlance, { state: { kind: 'idle', previous: PRICED }, waiting: FLOP }),
    );
    assert.match(html, /Out of date\. The flop needs all three cards, or none\./u);
    assert.doesNotMatch(html, /prl-spot-editor__glance-value/u);
  });

  it('keeps the last complete analysis up, marked as not this spot, instead of blanking (REGRESSION)', () => {
    const html = markup(
      createElement(AnalysisBody, { state: { kind: 'idle', previous: PRICED }, waiting: FLOP }),
    );
    assert.match(
      html,
      /These numbers are for the last complete spot, not this one\. The flop needs all three/u,
    );
    assert.match(html, /role="note"[\s\S]*?prl-callout__title">Out of date</u);
    assert.ok(html.includes('class="prl-coach'), 'the last analysis was dropped');
    const notice = html.indexOf('last complete spot');
    assert.ok(notice >= 0 && notice < html.indexOf('class="prl-coach'), 'the notice does not come first');
  });

  it('drops the kept report when a spot is refused, so it cannot come back for a later spot', async () => {
    const { afterReply } = await import('../src/lib/use-spot-report.ts');
    const priced = afterReply({ ok: true, report: PRICED }, 5);
    assert.equal(priced.last, PRICED);
    const refused = afterReply({ ok: false, message: 'These ranges cannot all be dealt at once.' }, 5);
    assert.equal(refused.last, null, 'a refusal kept the earlier spot’s figures');
    assert.equal(refused.state.kind, 'refused');
    const hook = readFileSync(new URL('../src/lib/use-spot-report.ts', import.meta.url), 'utf8');
    assert.match(hook, /const next = afterReply\(reply\.result, ms\);\s*run\.lastReport = next\.last/u);
  });

  it('keeps the report only if it priced the last complete spot', async () => {
    const hook = await import('../src/lib/use-spot-report.ts');
    assert.ok('reportForIdle' in hook, 'the idle branch needs a sequence check');
    const priced = { seq: 1, report: PRICED };
    assert.equal(hook.reportForIdle(1, priced), PRICED);
    assert.equal(hook.reportForIdle(2, priced), null, 'spot 2 was superseded before it could be priced');
    assert.equal(hook.reportForIdle(1, null), null);
    const source = readFileSync(new URL('../src/lib/use-spot-report.ts', import.meta.url), 'utf8');
    assert.match(
      source,
      /if \(current === null\) \{[^}]*previous: reportForIdle\(run\.lastCompleteSeq, run\.lastReport\)/u,
    );
    assert.match(source, /\n {4}run\.lastCompleteSeq = seq;\n {4}run\.latest = \{ seq, spot: current \};/u);
  });

  it('shows only what is missing when no spot was ever complete', () => {
    const html = markup(
      createElement(AnalysisBody, { state: { kind: 'idle', previous: null }, waiting: FLOP }),
    );
    assert.equal(html, `<p class="prl-note">${FLOP}</p>`);
  });
});
