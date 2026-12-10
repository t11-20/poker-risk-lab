import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay, type HandReplay } from '../src/lib/hand-replay.ts';
import { directChildTags, importPage, markup } from './page-render.ts';

const review = REVIEW_HAND_SHOWDOWN;
const replay = buildHandReplay(review);
const { HandReplay: Replay } = await importPage<{
  HandReplay(props: { review: typeof review; replay: HandReplay; initialStepIndex: number }): ReactElement;
}>('../src/components/HandReplay.tsx');

const render = (initialStepIndex: number, steps = replay): string =>
  markup(createElement(Replay, { review, replay: steps, initialStepIndex }));

it('renders a jump button on bot steps in each direction and omits it on own steps', () => {
  assert.match(render(1), /<button\b[^>]*>Next of your decisions<\/button>/u);
  assert.match(render(9), /<button\b[^>]*>Previous of your decisions<\/button>/u);
  assert.doesNotMatch(render(4), /of your decisions<\/button>/u);
  const noOwnSteps = replay.steps.map((step) => ({ ...step, isViewerDecision: false, analysis: null }));
  assert.doesNotMatch(render(1, { ...replay, steps: noOwnSteps }), /of your decisions<\/button>/u);
});

it('places the replay disclosures after the timeline and explains what the figures and cards mean', () => {
  const html = render(0, { ...replay, forcedBetsApproximate: true });
  const timeline = html.indexOf('</fieldset>');
  assert.ok(timeline >= 0);
  const notes = html.slice(timeline);
  assert.match(notes, /more than one winner/u);
  assert.match(notes, /does not list the blinds as separate actions/u);
  assert.match(notes, /cannot tell exactly which winner paid which blind/u);
  assert.match(notes, /accurate to within how the pot was split/u);
  assert.match(notes, /pot is the exact amount the server recorded/u);
  assert.match(notes, /showed their cards at the end of this hand/u);
  assert.match(notes, /visible from the first step/u);
  assert.match(notes, /analysis does not use them/u);
  assert.match(notes, /same stated range for each opponent/u);
});

it('labels the exceptional viewer step without unexplained symbols on ordinary markers', () => {
  const steps = replay.steps.map((step) => (step.index === 0 ? { ...step, analysis: null } : step));
  const html = render(0, { ...replay, steps });
  const timeline = /<fieldset\b[\s\S]*?<\/fieldset>/u.exec(html)?.[0] ?? '';
  assert.match(timeline, /data-viewer="true" data-analysis="false"[^>]*>[\s\S]*?No analysis</u);
  assert.equal(timeline.match(/>No analysis</gu)?.length, 1);
  assert.match(timeline, /No analysis is attached to this decision/u);
  assert.doesNotMatch(timeline, />[▸+]</u);
});

it('puts both chooser actions together in the empty state', async () => {
  const { default: Chooser } = await importPage<{
    default(props: { searchParams: Promise<object> }): Promise<ReactElement>;
  }>('../src/app/legends/hand-review/page.tsx');
  const html = markup(await Chooser({ searchParams: Promise.resolve({}) }));
  const actions = /<div class="prl-btn-row">([\s\S]*?)<\/div>/u.exec(html)?.[1] ?? '';
  assert.match(actions, /href="\/legends\/hand-review\/demo">See the worked example</u);
  assert.match(actions, /href="\/review">Open your hand history</u);
});

it('pairs the caveats within each Legends decision', async () => {
  const { default: Demo } = await importPage<{
    default(): ReactElement;
  }>('../src/app/legends/hand-review/demo/page.tsx');
  const demo = markup(Demo());
  const groups = [...demo.matchAll(/<div class="prl-legend-decision__caveats">([\s\S]*?)<\/div>/gu)];
  assert.equal(groups.length, 3);
  for (const [, group = ''] of groups) {
    assert.deepEqual(
      directChildTags(group),
      ['section', 'section'],
      'both caveats belong inside the wrapper',
    );
    assert.match(
      group,
      /^<section class="prl-assumptions"[\s\S]*?<\/section><section class="prl-uncertainty"/u,
    );
  }
});
