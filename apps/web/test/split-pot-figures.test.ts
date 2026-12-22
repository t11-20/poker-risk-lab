/**
 * An opponent all in for less splits the middle, and `potOdds.splitAcrossPots` says so. Every web
 * surface that prints the break-even share or a margin over it then prints neither; one pot, or a
 * report from an API older than the field, keeps both.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CoachReport, HandComparison } from '@prl/contracts';
import { SPLIT_POTS } from '@prl/ui/tips';
import { createElement, type ReactElement } from 'react';
import { HAND_COMPARISON_FIXTURE } from '../src/fixtures/legends.ts';
import { REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay, type HandReplay } from '../src/lib/hand-replay.ts';
import { spotGlance } from '../src/lib/spot-glance.ts';
import { importPage, markup } from './page-render.ts';

const { PostHandComparison } = await importPage<{
  PostHandComparison(props: { comparison: HandComparison; bigBlind?: number }): ReactElement;
}>('../src/components/PostHandComparison.tsx');
const { HandReplay: Replay } = await importPage<{
  HandReplay(props: {
    review: typeof REVIEW_HAND_SHOWDOWN;
    replay: HandReplay;
    initialStepIndex: number;
  }): ReactElement;
}>('../src/components/HandReplay.tsx');

/** A starting guide reading shows no margin at all, so the sweeps below read every report from units. */
const fromUnits = (report: CoachReport): CoachReport => {
  const { basis: _guide, ...suggestion } = report.suggestion;
  return { ...report, suggestion };
};

const split = (report: CoachReport): CoachReport => ({
  ...report,
  potOdds: { ...report.potOdds, splitAcrossPots: true },
});

const count = (html: string, text: string): number => html.split(text).length - 1;

const DELTA = /class="prl-metric__delta-label">(?:over|under|at) break-even</u;

describe('the spot editor glance', () => {
  const priced = HAND_COMPARISON_FIXTURE.decisions[0]?.analysis;
  assert.ok(priced !== undefined && priced !== null && priced.toCall > 0, 'a priced report');

  it('names no break-even share for separate pots', () => {
    const glance = spotGlance({ kind: 'ready', report: split(priced), ms: 1 });
    assert.deepEqual(glance.figures[1], { label: SPLIT_POTS.breakEven, value: '' });
  });

  it('keeps the share for one pot, which is also how a report without the field reads', () => {
    assert.equal('splitAcrossPots' in priced.potOdds, false, 'the fixture is an older report');
    const glance = spotGlance({ kind: 'ready', report: priced, ms: 1 });
    assert.deepEqual(glance.figures[1], { label: 'Break-even', value: '25.0%' });
  });
});

describe('the Legends post-hand maths', () => {
  const comparison = (first: (report: CoachReport) => CoachReport): HandComparison => ({
    ...HAND_COMPARISON_FIXTURE,
    decisions: HAND_COMPARISON_FIXTURE.decisions.map((decision, index) =>
      index === 0 && decision.analysis !== null
        ? { ...decision, analysis: first(fromUnits(decision.analysis)) }
        : decision,
    ),
  });
  const plain = markup(createElement(PostHandComparison, { comparison: comparison((r) => r), bigBlind: 2 }));
  const html = markup(createElement(PostHandComparison, { comparison: comparison(split), bigBlind: 2 }));

  it('reads a share and a margin on every priced decision of the fixture', () => {
    assert.ok(count(plain, 'this price needs') >= 2, 'the sweep reads at least two margins');
    assert.ok(count(plain, 'share a call needs = ') >= 2, 'the sweep reads at least two formulas');
    assert.equal(count(plain, SPLIT_POTS.breakEven), 0);
    assert.equal(count(plain, SPLIT_POTS.equity), 0);
  });

  it('drops the share, the margin and the formula on the split decision only', () => {
    assert.equal(count(html, 'this price needs'), count(plain, 'this price needs') - 1);
    assert.equal(count(html, 'share a call needs = '), count(plain, 'share a call needs = ') - 1);
    assert.equal(count(html, SPLIT_POTS.breakEven), 1);
    assert.equal(count(html, SPLIT_POTS.equity), 1);
  });
});

describe('the hand replay', () => {
  const built = buildHandReplay(REVIEW_HAND_SHOWDOWN);
  const replay: HandReplay = {
    ...built,
    steps: built.steps.map((step) =>
      step.analysis === null ? step : { ...step, analysis: fromUnits(step.analysis) },
    ),
  };
  const index = replay.steps.findIndex((step) => step.analysis !== null && step.analysis.toCall > 0);
  assert.ok(index >= 0, 'a priced decision to read');
  const render = (steps: HandReplay): string =>
    markup(createElement(Replay, { review: REVIEW_HAND_SHOWDOWN, replay: steps, initialStepIndex: index }));
  const withSplit: HandReplay = {
    ...replay,
    steps: replay.steps.map((step, at) =>
      at === index && step.analysis !== null ? { ...step, analysis: split(step.analysis) } : step,
    ),
  };

  it('says the equity is over every opponent at once, beside it and in the panel', () => {
    const html = render(withSplit);
    assert.equal(count(html, SPLIT_POTS.equity), 2, 'the step figure and the Coach panel');
    assert.equal(count(html, SPLIT_POTS.breakEven), 1);
    assert.doesNotMatch(html, DELTA);
  });

  it('leaves one pot as it was', () => {
    const html = render(replay);
    assert.equal(count(html, SPLIT_POTS.equity), 0);
    assert.match(html, DELTA);
  });
});
