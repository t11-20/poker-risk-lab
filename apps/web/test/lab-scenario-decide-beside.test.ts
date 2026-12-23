/**
 * The Lab scenario as a place to decide: the table and the controls on screen together, Play's
 * action styling, panels that size to their content, a 429 that serves the bundle or says when to
 * come back, and the spot editor's opponent help printed once.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import type { Scenario, ScenarioResponse } from '@prl/contracts';
import { type Context, createElement, type ReactElement } from 'react';
import {
  conditionalBlocks,
  declarationsOf,
  evaluateCss,
  withMedia,
} from '../../../packages/ui/test/support/css-math.ts';
import type { SpotEditorProps } from '../src/components/SpotEditor.tsx';
import { scenarioFixture } from '../src/fixtures/scenarios.ts';
import { builtInOriginals } from '../src/lib/spot-originals.ts';
import { importPage, json, markup, outage, withAnonymousRequest, withStubbedFetch } from './page-render.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = (path: string): string => read(path).replace(/\/\*[\s\S]*?\*\//gu, '');
const lab = css('../src/styles/lab.css');
const play = css('../src/styles/play.css');
const review = css('../src/styles/review.css');
const components = css('../../../packages/ui/src/styles/components.css');
const tokens = css('../../../packages/ui/src/styles/tokens.css');
const stageSource = read('../src/components/ScenarioStage.tsx');

/** Every `--prl-space-*` token in rem, so the stage arithmetic is read off the real scale. */
const SPACE = new Map(
  [...tokens.matchAll(/(--prl-space-\d+):\s*([\d.]+)(?:rem)?;/gu)].map(([, name = '', value = '']) => [
    name,
    value,
  ]),
);

/** The `@container prl-stage` block that styles `selector`, and its width in rem. */
function stageQuery(selector: string): { readonly condition: string; readonly rem: number } {
  const found = conditionalBlocks(lab).filter(
    (block) => block.condition.startsWith('@container prl-stage') && block.body.includes(`${selector} {`),
  );
  assert.equal(found.length, 1, `one container query should style ${selector}`);
  const condition = found[0]?.condition ?? '';
  const rem = /\(min-width: ([\d.]+)rem\)$/u.exec(condition)?.[1];
  assert.ok(rem, condition);
  return { condition, rem: Number(rem) };
}

const BUSY = { error: { code: 'rate_limited', message: 'slow down', requestId: 'req_busy' } };
const busy = (): Response => json(429, BUSY);

type ScenarioPage = {
  default(props: { params: Promise<{ scenarioId: string }> }): Promise<ReactElement>;
};
type LabIndex = {
  default(props: { searchParams: Promise<Record<string, string>> }): Promise<ReactElement>;
};
const scenarioPage = await importPage<ScenarioPage>('../src/app/lab/[scenarioId]/page.tsx');
const labIndex = await importPage<LabIndex>('../src/app/lab/page.tsx');
const { SpotEditor } = await importPage<{ SpotEditor(props: SpotEditorProps): ReactElement }>(
  '../src/components/SpotEditor.tsx',
);
const { SearchParamsContext } = createRequire(import.meta.url)(
  'next/dist/shared/lib/hooks-client-context.shared-runtime',
) as { SearchParamsContext: Context<URLSearchParams | null> };

function contentScenario(id: string): Scenario {
  const found = scenarios().find((scenario) => scenario.id === id);
  assert.ok(found !== undefined, id);
  return found;
}

function renderScenario(id: string, answer: (url: string) => Response | Error): Promise<string> {
  return withStubbedFetch(
    (call) => answer(call.url),
    async () => markup(await scenarioPage.default({ params: Promise.resolve({ scenarioId: id }) })),
  );
}

function liveAnswer(id: string): (url: string) => Response | Error {
  const analysis = scenarioFixture('flop-flush-draw-price')?.analysis;
  assert.ok(analysis !== undefined, 'no bundled analysis to stand in for the live one');
  const response: ScenarioResponse = { scenario: contentScenario(id), analysis, glossary: [] };
  return (url) => (url.endsWith(`/content/scenarios/${id}`) ? json(200, response) : outage());
}

describe('the table and the decision on screen together', () => {
  it('restates the hand and board inside the decision controls', async () => {
    const id = 'eq-flush-draw-turn-small-bet';
    const html = await renderScenario(id, liveAnswer(id));
    const bar =
      /<div class="prl-action-bar"[^>]*>[\s\S]*?<fieldset [^>]*class="prl-action-bar__actions"/u.exec(
        html,
      )?.[0];
    assert.ok(bar, 'no action bar in the scenario page');
    const glance = /<span class="prl-hand-glance__hand" role="img" aria-label="([^"]+)"/u.exec(bar);
    assert.ok(glance, 'the decision controls do not restate the hand and board');
    assert.match(glance[1] ?? '', /^Your cards: .+\. Board: .+\.$/u);
    assert.doesNotMatch(glance[1] ?? '', /none dealt yet/u, 'a turn scenario restates its board');
  });

  it('puts the situation and the decision in one block, with the assumptions open after it', async () => {
    const id = 'fl-same-cards-on-the-button';
    const html = await renderScenario(id, liveAnswer(id));
    const stage = html.slice(html.indexOf('<div class="prl-stage">'));
    const headings = [...stage.matchAll(/<h2 class="prl-panel__title">([^<]+)<\/h2>/gu)].map(
      ([, text]) => text,
    );
    assert.deepEqual(headings, ['The situation', 'Your decision', 'What this analysis assumes']);
    assert.ok(stage.startsWith('<div class="prl-stage"><div class="prl-stage__spot">'), 'no shared block');
    const assumptions = stage.slice(stage.indexOf('What this analysis assumes'));
    const panel = assumptions.slice(0, assumptions.indexOf('</section>'));
    assert.match(panel, /<li/u, 'the assumptions panel lists nothing');
    assert.doesNotMatch(panel, /<details/u, 'the assumptions are behind no control');
  });

  it('sets the decision beside the table only where the table keeps its landscape oval', () => {
    assert.equal(declarationsOf(lab, '.prl-stage').get('container-type'), 'inline-size');
    assert.equal(declarationsOf(lab, '.prl-stage').get('container-name'), 'prl-stage');
    const { condition, rem: threshold } = stageQuery('.prl-stage__spot');
    const wide = withMedia(lab, condition);
    const spot = declarationsOf(wide, '.prl-stage__spot');
    assert.equal(spot.get('grid-template-columns'), 'minmax(0, 1fr) var(--prl-stage-decision)');
    const vars = new Map(SPACE);
    const decision = evaluateCss(declarationsOf(lab, '.prl-stage').get('--prl-stage-decision') ?? '', vars);
    const gap = evaluateCss(spot.get('column-gap') ?? '', vars);
    const panelPad = evaluateCss(declarationsOf(components, '.prl-panel').get('padding') ?? '', vars);
    // PokerTable turns its oval upright under a 42rem container; the panel's border is 1px each side.
    const tableColumn = threshold - decision - gap - panelPad * 2 - 2 / 16;
    assert.ok(tableColumn >= 42, `the table column is ${tableColumn}rem at the threshold, under 42rem`);
    assert.ok(threshold * 16 <= 1200, 'a 1280px window, whose stage is 1200px, keeps the decision below');
  });

  it("keeps the hand beside the buttons at every width, and Play's button sizing", () => {
    for (const condition of ['', ...conditionalBlocks(lab).map((block) => block.condition)]) {
      const sheet = condition === '' ? withMedia(lab) : withMedia(lab, condition);
      for (const selector of [
        '.prl-hand-glance',
        '.prl-stage__spot .prl-hand-glance',
        '.prl-stage .prl-hand-glance',
      ]) {
        assert.notEqual(declarationsOf(sheet, selector).get('display'), 'none', `${condition} ${selector}`);
      }
    }
    assert.equal(declarationsOf(withMedia(lab), '.prl-stage .prl-action-btn').get('flex'), '1 1 max-content');
    // At 300% text five board cards were 371px in a 360px window, so the page scrolled sideways.
    assert.equal(
      declarationsOf(withMedia(lab), '.prl-stage .prl-hand-glance__cards').get('flex-wrap'),
      'wrap',
    );
  });
});

describe("the Lab's action controls are Play's", () => {
  const base = withMedia(components);
  it('styles the shared buttons, sizer and slider knob in the component sheet', () => {
    const button = declarationsOf(base, '.prl-action-btn');
    assert.equal(button.get('border-radius'), 'var(--prl-radius-3)');
    assert.equal(button.get('background-color'), 'var(--prl-surface-inset)');
    assert.equal(button.get('min-height'), 'calc(var(--prl-space-12) + var(--prl-space-4))');
    assert.equal(declarationsOf(base, '.prl-action-btn:disabled').get('background-color'), 'transparent');
    assert.equal(declarationsOf(base, '.prl-sizer').get('background-color'), 'var(--prl-surface-inset)');
    assert.equal(
      declarationsOf(base, '.prl-preset[aria-pressed="true"]').get('background-color'),
      'var(--prl-surface-hover)',
    );
    // A held decision disables the sizer's fieldset; base.css's `button:disabled` would fill the page colour.
    assert.equal(
      declarationsOf(base, '.prl-preset:disabled').get('background-color'),
      'var(--prl-surface-inset)',
    );
    for (const thumb of ['.prl-range::-webkit-slider-thumb', '.prl-range::-moz-range-thumb']) {
      assert.equal(declarationsOf(base, thumb).get('border'), '2px solid var(--prl-accent-edge)', thumb);
      assert.equal(declarationsOf(base, thumb).get('background-color'), 'var(--prl-surface-panel)', thumb);
    }
  });

  it('keeps no second copy in play.css to drift from it', () => {
    for (const selector of [
      '.prl-play .prl-action-btn',
      '.prl-play .prl-action-btn:disabled',
      '.prl-play .prl-sizer',
      '.prl-play .prl-preset',
      '.prl-play .prl-range::-webkit-slider-thumb',
      '.prl-play .prl-range::-moz-range-thumb',
    ]) {
      const declared = declarationsOf(withMedia(play), selector);
      for (const property of ['border-radius', 'background-color', 'border', 'min-height']) {
        assert.equal(declared.get(property), undefined, `${selector} still sets ${property} in play.css`);
      }
    }
  });
});

describe('panels that size to their content', () => {
  it('lets a short Coach section keep its own height everywhere, not only in the replay', () => {
    assert.equal(declarationsOf(withMedia(components), '.prl-coach__grid').get('align-items'), 'start');
    assert.equal(declarationsOf(review, '.prl-replay .prl-coach__grid').get('align-items'), undefined);
  });

  it('pairs the reasoning and the mistakes where the stage has room for two measures', () => {
    const wide = withMedia(lab, stageQuery('.prl-stage__reveal').condition);
    assert.equal(
      declarationsOf(wide, '.prl-stage__reveal').get('grid-template-columns'),
      'repeat(2, minmax(0, 1fr))',
    );
    assert.equal(declarationsOf(wide, '.prl-stage__reveal > *').get('grid-column'), '1 / -1');
    assert.equal(declarationsOf(wide, '.prl-stage__reveal > .prl-stage__half').get('grid-column'), 'auto');
    const halves = [...stageSource.matchAll(/<Panel[^>]*className="prl-stage__half"[^>]*>/gu)].map(
      ([tag]) => tag,
    );
    assert.equal(halves.length, 2, 'exactly the two adjacent prose panels share a row');
    assert.match(halves[0] ?? '', /title="The reasoning"/u);
    assert.match(halves[1] ?? '', /title="Ways this spot is commonly misread"/u);
  });
});

describe('a scenario page while the service says wait', () => {
  it('serves the bundled copy of a bundled scenario, and says when to try live again', async () => {
    const html = await renderScenario('flop-flush-draw-price', () => busy());
    assert.match(html, /class="prl-stage"/u, 'the bundled scenario was not staged');
    const note = /<p class="prl-source-note prl-note">([\s\S]*?)<\/p>/u.exec(html)?.[1] ?? '';
    assert.match(note, /Bundled copy/u);
    assert.match(note, /about a minute/u);
  });

  it('shows a busy screen for a scenario with no bundled copy, not the error page', async () => {
    const id = 'fl-same-cards-on-the-button';
    const html = await renderScenario(id, () => busy());
    assert.match(html, new RegExp(`<h1[^>]*>${contentScenario(id).title}</h1>`, 'u'));
    const standfirst = /<p class="prl-page-head__standfirst">([\s\S]*?)<\/p>/u.exec(html)?.[1] ?? '';
    assert.match(standfirst, /asked for a moment before the next request/u);
    assert.match(standfirst, /about a minute/u);
    assert.doesNotMatch(standfirst, /not one of the six/u, 'a busy service is not an outage');
  });

  it('keeps the outage wording, without a minute, when the service could not be reached', async () => {
    const html = await renderScenario('fl-same-cards-on-the-button', () => outage());
    assert.doesNotMatch(html, /about a minute/u);
    const bundled = await renderScenario('flop-flush-draw-price', () => outage());
    assert.match(bundled, /Bundled copy/u);
    assert.doesNotMatch(bundled, /about a minute/u);
  });
});

describe('the Lab index while the service says wait', () => {
  const render = (answer: () => Response | Error): Promise<string> =>
    withStubbedFetch(answer, () =>
      withAnonymousRequest('/lab', async () =>
        markup(await labIndex.default({ searchParams: Promise.resolve({}) })),
      ),
    );

  it('says when to try again on a 429, and only then', async () => {
    const busyNote =
      /<p class="prl-source-note prl-note">([\s\S]*?)<\/p>/u.exec(await render(busy))?.[1] ?? '';
    assert.match(busyNote, /Bundled copy/u);
    assert.match(busyNote, /about a minute/u);
    const downNote =
      /<p class="prl-source-note prl-note">([\s\S]*?)<\/p>/u.exec(await render(outage))?.[1] ?? '';
    assert.match(downNote, /Bundled copy/u);
    assert.doesNotMatch(downNote, /about a minute/u);
  });
});

describe('the spot editor says what a copy adds', () => {
  it('says it counts raising, only for a copy of a scenario that leaves raising out', () => {
    let leftOut = 0;
    let counted = 0;
    for (const { id, actionsSetAside } of scenarios()) {
      const html = markup(
        createElement(
          SearchParamsContext,
          { value: new URLSearchParams({ from: id }) },
          createElement(SpotEditor, { originals: builtInOriginals() }),
        ),
      );
      const leavesOut = actionsSetAside?.includes('raise') === true;
      assert.equal(
        /The scenario leaves raising out\. This page counts a raise wherever one is possible/u.test(html),
        leavesOut,
        id,
      );
      if (leavesOut) leftOut += 1;
      else counted += 1;
    }
    assert.ok(leftOut >= 1 && counted >= 1, `left out ${leftOut}, counted ${counted}: both must be reached`);
  });
});

describe('the spot editor says the opponent help once', () => {
  it('prints each sentence once for five opponents, and every field still points at it', () => {
    const from = 'fl-same-cards-under-the-gun';
    const html = markup(
      createElement(
        SearchParamsContext,
        { value: new URLSearchParams({ from }) },
        createElement(SpotEditor, { originals: builtInOriginals() }),
      ),
    );
    const opponents = [...html.matchAll(/<fieldset class="prl-spot-editor__opponent">/gu)].length;
    assert.equal(opponents, 5, `the ${from} copy should open with five opponents`);
    const count = (text: string): number => html.split(text).length - 1;
    assert.equal(count('What they had when this street&#x27;s betting began.'), 1);
    assert.equal(count('Their chips in on this street. The largest bet is the one you face.'), 1);
    assert.equal(count('Still in the hand, but the analysis does not model their cards'), 1);
    for (const [field, hint] of [
      ['stack', /id="([^"]+)"[^>]*>What they had/u],
      ['bet', /id="([^"]+)"[^>]*>Their chips in/u],
    ] as const) {
      const hintId = hint.exec(html)?.[1];
      assert.ok(hintId, `the ${field} hint has no id to point at`);
      const inputs = [
        ...html.matchAll(new RegExp(`<input[^>]*data-field="opponent\\.[^"]*\\.${field}"[^>]*>`, 'gu')),
      ];
      assert.equal(inputs.length, 5, `${field} inputs`);
      for (const [input] of inputs) {
        assert.match(input, new RegExp(`aria-describedby="[^"]*\\b${hintId}\\b`, 'u'), `${field}: ${input}`);
      }
    }
    const noneId = /id="([^"]+)"[^>]*>Still in the hand/u.exec(html)?.[1];
    assert.ok(noneId, 'the not-modelled sentence has no id to point at');
    const nones = [...html.matchAll(/<input[^>]*type="radio"[^>]*value="none"[^>]*>/gu)];
    assert.equal(nones.length, 5, 'not-modelled radios');
    for (const [radio] of nones) {
      assert.match(radio, new RegExp(`aria-describedby="[^"]*\\b${noneId}\\b`, 'u'), `none: ${radio}`);
    }
  });
});
