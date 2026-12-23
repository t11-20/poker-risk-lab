/**
 * The control that chooses which styles `/legends/compare` puts side by side can be found from the
 * top of the page. The columns also need a jump link when a comparison is available.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { ReactElement } from 'react';
import { ruleValue } from '../../../packages/ui/test/support/css-math.ts';
import {
  directChildTags,
  importPage,
  json,
  markup,
  outage,
  sessionAnswer,
  withStubbedFetch,
} from './page-render.ts';

const PAGE = readFileSync(new URL('../src/app/legends/compare/page.tsx', import.meta.url), 'utf8');

describe('the compare picker is linked from the top of the page', () => {
  const id = /const PICKER_HEADING_ID = '([a-z-]+)';/u.exec(PAGE)?.[1];

  it('names one id for the link and its target', () => {
    assert.ok(id !== undefined && id.length > 0, 'PICKER_HEADING_ID has moved; this needs updating');
  });

  it('links to the picker from the page head, before any section (REGRESSION)', () => {
    // Biome's `noTemplateCurlyInString` refuses those two characters in a plain string, hence the helper.
    const hole = (expression: string): string => `\${${expression}}`;
    const link = PAGE.indexOf(`<a href={\`#${hole('PICKER_HEADING_ID')}\`}>Change the styles</a>`);
    const nav = PAGE.indexOf('<nav aria-label="Legends navigation"');
    const firstSection = PAGE.indexOf('<section');
    assert.ok(nav >= 0 && firstSection > nav, 'the page head has moved; this assertion needs updating');
    assert.ok(link > nav && link < firstSection, 'no "Change the styles" link in the page head');
  });

  it('lands on the picker’s heading, which takes focus, ahead of the form', () => {
    const heading = PAGE.indexOf('<h2 id={PICKER_HEADING_ID} tabIndex={-1}>');
    const form = PAGE.indexOf('aria-label="Choose which styles to compare"');
    assert.ok(heading >= 0, 'the target heading is not focusable, or has lost its id');
    assert.ok(form > heading, 'the target is not the heading of the picker');
    assert.equal(PAGE.match(/id=\{PICKER_HEADING_ID\}/gu)?.length, 1, 'one target, not two');
  });
});

const { default: comparePage } = await importPage<{
  default(props: { searchParams: Promise<Record<string, string>> }): Promise<ReactElement>;
}>('../src/app/legends/compare/page.tsx');
const { COMPARE_FIXTURE } = await import('../src/fixtures/legends.ts');

function renderCompare(searchParams: Record<string, string>, comparison: () => Response | Error) {
  return withStubbedFetch(
    (call) => {
      if (call.url.endsWith('/auth/session')) return sessionAnswer();
      if (call.method === 'POST' && call.url.endsWith('/legends/compare')) return comparison();
      return outage();
    },
    async () => markup(await comparePage({ searchParams: Promise.resolve(searchParams) })),
  );
}

describe('the style columns', () => {
  it('keeps the hole cards and board together in their own wrapping row', async () => {
    const html = await renderCompare({}, outage);
    const row = /<div class="prl-legend-situation">([\s\S]*?)<\/div>/u.exec(html)?.[1] ?? '';
    assert.match(row, /Your cards[\s\S]*Community cards/u);
    const css = readFileSync(new URL('../src/styles/legends.css', import.meta.url), 'utf8');
    assert.equal(ruleValue(css, '.prl-legend-situation', 'display'), 'flex');
    assert.equal(ruleValue(css, '.prl-legend-situation', 'flex-wrap'), 'wrap');
    assert.equal(ruleValue(css, '.prl-legend-situation', 'gap'), 'var(--prl-space-6) var(--prl-space-11)');
  });

  for (const [source, comparison] of [
    ['bundled', outage],
    [
      'live',
      () => json(200, { ...COMPARE_FIXTURE, takeaway: 'The maths above is identical for all of them.' }),
    ],
  ] as const) {
    it(`puts the ${source} columns and shared maths above the takeaway and picker`, async () => {
      const html = await renderCompare({}, comparison);
      const columns = html.indexOf('<div class="prl-legend-columns">');
      const maths = html.indexOf('The maths for this spot, computed once');
      const takeaway = html.indexOf('What the disagreement is telling you');
      const picker = html.indexOf('id="change-comparison"');
      assert.ok(columns >= 0 && columns < maths && maths < takeaway && takeaway < picker);
    });
  }

  it('links from the head to one focusable columns heading when the comparison is present (REGRESSION)', async () => {
    const html = await renderCompare({}, outage);
    const nav = /<nav aria-label="Legends navigation"[^>]*>([\s\S]*?)<\/nav>/u.exec(html);
    assert.ok(nav && nav.index < html.indexOf('<section'), 'no Legends navigation in the page head');
    const href = /<a href="#([a-z-]+)">What each style does<\/a>/u.exec(nav[1] ?? '')?.[1];
    assert.ok(href, 'no jump link to the columns');
    const targets = [...html.matchAll(new RegExp(`<h2\\b[^>]* id="${href}"[^>]*>`, 'gu'))];
    assert.equal(targets.length, 1, 'the jump link needs one target heading');
    const [target] = targets;
    assert.match(target?.[0] ?? '', /\btabindex="-1"/u);
    const columns = html.indexOf('<div class="prl-legend-columns">');
    const headingAt = target?.index ?? html.length;
    assert.ok(
      columns > headingAt && columns < html.indexOf('</section>', headingAt),
      'the target must head the section that contains the style columns',
    );
  });

  it('omits both the jump link and target when a named scenario is unavailable (REGRESSION)', async () => {
    const html = await renderCompare({ scenario: 'fl-same-cards-on-the-button' }, outage);
    assert.match(html, /This scenario could not be compared now/u);
    assert.doesNotMatch(html, /<a[^>]*>What each style does<\/a>|id="what-each-style-does"/u);
  });

  it('shares one subgrid row for each rendered child, including conditional children (REGRESSION)', async () => {
    const css = readFileSync(new URL('../src/styles/legends.css', import.meta.url), 'utf8').replace(
      /\/\*[\s\S]*?\*\//gu,
      '',
    );
    const column = '.prl-legend-columns > .prl-legend-column';
    assert.equal(ruleValue(css, column, 'grid-template-rows'), 'subgrid');
    assert.equal(ruleValue(css, `${column} > .prl-legend-column__framing`, 'align-self'), 'start');
    const span = Number(/^span (\d+)$/u.exec(ruleValue(css, column, 'grid-row') ?? '')?.[1]);

    const entries = COMPARE_FIXTURE.entries.map((entry, index) => ({
      ...entry,
      disclosure: { ...entry.disclosure, attributed: index === 0 },
    }));
    const html = await renderCompare({}, () => json(200, { ...COMPARE_FIXTURE, entries }));
    const columns = [...html.matchAll(/<article class="prl-legend-column">([\s\S]*?)<\/article>/gu)];
    assert.ok(columns.length > 1, 'the rendered comparison needs multiple columns');
    assert.equal(columns.length, entries.length);
    assert.match(html, /prl-legend-identity__attributed/u, 'the attributed branch must render');
    for (const [, body = ''] of columns) {
      const children = directChildTags(body);
      assert.equal(children.length, span, `a column has ${children.length} children and spans ${span} rows`);
    }
  });
});
