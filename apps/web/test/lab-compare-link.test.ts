/**
 * The Lab offers "Compare this spot" on every live scenario, hero's chips in this street included, and
 * never on a bundled copy served during an outage. The lesson on the scenario's topic is handed over too.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { scenarios } from '@prl/content';
import type { Scenario, ScenarioResponse } from '@prl/contracts';
import type { ReactElement } from 'react';
import { parseCompareTarget } from '../src/lib/compare-scenario.ts';
import { COMPARE_SCENARIO_PARAM, labCompareHref } from '../src/lib/lab-compare-link.ts';
import { lessonForTopic } from '../src/lib/lab-next.ts';
import { importPage, json, outage, withStubbedFetch } from './page-render.ts';

const { LAB_SCENARIOS, scenarioFixture } = await import('../src/fixtures/scenarios.ts');

describe('which Lab scenarios offer a comparison', () => {
  it('offers every live scenario', () => {
    const all = scenarios();
    assert.ok(all.length >= 30, `only ${all.length} scenario(s) read; a sweep of nothing is not a pass`);
    const refused = all.filter((scenario) => labCompareHref(scenario, 'live') === undefined).map((s) => s.id);
    assert.deepEqual(refused, []);
  });

  it('links to a page that compares that scenario, and only where that page would', () => {
    let linked = 0;
    for (const scenario of scenarios()) {
      const href = labCompareHref(scenario, 'live');
      const target = parseCompareTarget(scenario.id);
      assert.equal(target.kind, 'scenario', scenario.id);
      assert.ok(href !== undefined, scenario.id);
      const url = new URL(href, 'http://lab.invalid');
      assert.equal(url.pathname, '/legends/compare');
      assert.equal(
        parseCompareTarget(url.searchParams.get(COMPARE_SCENARIO_PARAM) ?? undefined).kind,
        'scenario',
      );
      linked += 1;
    }
    assert.ok(linked >= 30, `only ${linked} linked scenario(s)`);
  });

  it('offers nothing on a bundled copy, whichever scenario it is', () => {
    const sampled: readonly Scenario[] = [...LAB_SCENARIOS, ...scenarios()];
    assert.ok(LAB_SCENARIOS.length >= 6, 'the bundled copies were not read');
    for (const scenario of sampled) assert.equal(labCompareHref(scenario, 'sampled'), undefined, scenario.id);
  });
});

type Page = { default: (props: { params: Promise<{ scenarioId: string }> }) => Promise<ReactElement> };
const lab = await importPage<Page>('../src/app/lab/[scenarioId]/page.tsx');
const { ScenarioStage } = await importPage<{ ScenarioStage: unknown }>('../src/components/ScenarioStage.tsx');

/** The props the page handed ScenarioStage, read from the element tree rather than its markup. */
function stageProps(element: unknown): Record<string, unknown> | null {
  if (Array.isArray(element)) {
    for (const child of element) {
      const found = stageProps(child);
      if (found !== null) return found;
    }
    return null;
  }
  if (typeof element !== 'object' || element === null || !('props' in element)) return null;
  const { type, props } = element as { type: unknown; props: Record<string, unknown> };
  if (type === ScenarioStage) return props;
  return stageProps(props['children']);
}

function labStage(id: string, live: Scenario | null): Promise<Record<string, unknown> | null> {
  const analysis = scenarioFixture('flop-flush-draw-price')?.analysis;
  assert.ok(analysis !== undefined, 'no bundled analysis to stand in for the live one');
  return withStubbedFetch(
    (call) => {
      if (live !== null && call.url.endsWith(`/content/scenarios/${id}`)) {
        return json(200, { scenario: live, analysis, glossary: [] } satisfies ScenarioResponse);
      }
      return outage();
    },
    async () => stageProps(await lab.default({ params: Promise.resolve({ scenarioId: id }) })),
  );
}

describe('the Lab page hands the compare link to the stage', () => {
  const byId = (id: string): Scenario => {
    const scenario = scenarios().find((candidate) => candidate.id === id);
    assert.ok(scenario !== undefined, id);
    return scenario;
  };

  it('passes a link for a live scenario the comparison can price', async () => {
    const props = await labStage('fl-same-cards-on-the-button', byId('fl-same-cards-on-the-button'));
    assert.ok(props !== null, 'the page rendered no ScenarioStage');
    assert.equal(props['compareHref'], '/legends/compare?scenario=fl-same-cards-on-the-button');
  });

  it('passes a link for a live scenario where hero already has chips in', async () => {
    const props = await labStage('rk-high-spr-same-top-pair', byId('rk-high-spr-same-top-pair'));
    assert.ok(props !== null, 'the page rendered no ScenarioStage');
    assert.equal(props['compareHref'], '/legends/compare?scenario=rk-high-spr-same-top-pair');
  });

  it('passes the lesson on the scenario’s topic, or null where no lesson teaches it', async () => {
    const taught = await labStage('fl-flush-draw-counting-outs', byId('fl-flush-draw-counting-outs'));
    assert.deepEqual(taught?.['lesson'], lessonForTopic('hand-reading-and-outs'));
    assert.ok(taught?.['lesson'] !== null, 'premise: counting outs has a lesson');
    const untaught = await labStage('rk-the-fold-that-feels-wrong', byId('rk-the-fold-that-feels-wrong'));
    assert.equal(untaught?.['lesson'], null);
  });

  it('passes none for the bundled copy it serves while the API is down', async () => {
    const props = await labStage('flop-flush-draw-price', null);
    assert.ok(props !== null, 'the page rendered no ScenarioStage, so the outage copy was not reached');
    assert.equal(props['compareHref'], undefined);
  });
});

describe('the stage draws the compare link only when it is given one', () => {
  // Structural, because the link sits in the reveal after a decision, which a server render never reaches.
  it('wraps the link in a check that the href was passed', () => {
    const stage = readFileSync(new URL('../src/components/ScenarioStage.tsx', import.meta.url), 'utf8');
    const links = stage.match(/<a className="prl-btn prl-btn--secondary" href=\{compareHref\}>/gu) ?? [];
    assert.equal(links.length, 1, 'the compare link has moved; this needs updating');
    assert.match(
      stage,
      /\{compareHref === undefined \? null : \(\s*<a className="prl-btn prl-btn--secondary" href=\{compareHref\}>/u,
      'the compare link is drawn whether or not the page passed one',
    );
    assert.match(
      stage,
      /\{lesson === undefined \|\| lesson === null \? null : \(\s*<a className="prl-btn prl-btn--secondary" href=\{lesson\.href\}>/u,
      'the lesson link is drawn whether or not the page found one',
    );
  });
});
