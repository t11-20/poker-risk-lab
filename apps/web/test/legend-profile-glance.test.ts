/**
 * The profile's radar, with a key to its 01-16 markers in sight of them, and the three short sections
 * after it set side by side where a column still holds a readable line.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { API_PATHS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import {
  directChildTags,
  type FetchCall,
  importPage,
  json,
  markup,
  outage,
  withRequest,
  withStubbedFetch,
} from './page-render.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const page = readFileSync(join(SRC, 'app', 'legends', '[profileId]', 'page.tsx'), 'utf8');
const { LEGEND_PROFILES_FIXTURE, learnFromFixture } = await import('../src/fixtures/legends.ts');
type ProfileProps = {
  readonly params: Promise<{ readonly profileId: string }>;
  readonly searchParams: Promise<Record<string, string>>;
};
const profilePage = await importPage<{ default(props: ProfileProps): Promise<ReactElement> }>(
  '../src/app/legends/[profileId]/page.tsx',
);
const css = readFileSync(join(SRC, 'styles', 'legends.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

/** Every block with this query, joined: legends.css keeps each beside the rules it extends. */
function media(query: string): string {
  const head = `@media (${query}) {`;
  const blocks = css.split(head).slice(1);
  assert.ok(blocks.length > 0, `legends.css has no @media (${query}) block`);
  return blocks.map((block) => block.slice(0, block.indexOf('\n}\n'))).join('\n');
}

describe('the profile glance', () => {
  it('puts a numbered key of every axis beside the radar (REGRESSION)', () => {
    const glance = /<div className="prl-legend-glance">([\s\S]*?)\n {8}<\/div>/u.exec(page)?.[1] ?? '';
    assert.match(glance, /<RadarChart[\s\S]*?axisLabels="index"/u, 'no radar in the glance');
    assert.match(glance, /<ol aria-hidden="true" className="prl-legend-key">/u, 'no key in the glance');
    // The markers the radar draws, from the same helper and the same order, so the two cannot disagree.
    assert.match(glance, /profile\.axes\.map\(\(axis, index\) =>/u);
    assert.match(glance, /<span className="prl-index">\{axisMarker\(index\)\}<\/span>/u);
    assert.match(glance, /\{axis\.label\}/u);
  });

  it('shows each axis in the key with the value the radar’s table gives it (REGRESSION)', async () => {
    const profile = LEGEND_PROFILES_FIXTURE.profiles[0];
    assert.ok(profile !== undefined, 'no bundled profile');
    const answer = (call: FetchCall): Response | Error => {
      const path = new URL(call.url).pathname;
      if (path === API_PATHS.legendProfiles()) return json(200, LEGEND_PROFILES_FIXTURE);
      if (path === API_PATHS.legendProfile(profile.id)) return json(200, learnFromFixture(profile.id));
      return outage();
    };
    const html = await withStubbedFetch(answer, () =>
      withRequest(async () =>
        markup(
          await profilePage.default({
            params: Promise.resolve({ profileId: profile.id }),
            searchParams: Promise.resolve({}),
          }),
        ),
      ),
    );
    const key = [
      ...html.matchAll(
        /<li class="prl-legend-key__row"><span class="prl-index">([^<]*)<\/span><span class="prl-legend-key__label">([^<]*)<\/span><span class="prl-legend-key__value">([^<]*)<\/span><\/li>/gu,
      ),
    ].map((match) => match.slice(1));
    const table =
      /<table class="prl-visually-hidden">[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/u.exec(html)?.[1] ?? '';
    const radar = [
      ...table.matchAll(/<tr><td>([^<]*)<\/td><th scope="row">([^<]*)<\/th><td>([^<]*)<\/td><\/tr>/gu),
    ].map((match) => match.slice(1));
    assert.ok(radar.length >= 8, `read ${radar.length} radar rows; a sweep of nothing is not a pass`);
    assert.deepEqual(key, radar);
  });

  it('sets the radar and its key side by side from 900px, the radar at its own width', () => {
    assert.match(
      media('min-width: 56.25em'),
      /\.prl-legend-glance \{\s*grid-template-columns: var\(--prl-legend-card-min\) minmax\(0, var\(--prl-legend-card-min\)\);/u,
    );
  });

  it('stacked, keys the markers without values, which the bars below repeat (REGRESSION)', () => {
    const stacked = media('width < 56.25em');
    assert.match(stacked, /\.prl-legend-key__value \{\s*display: none;/u);
    // `auto-fill` over a floor, not fixed halves: halves tore words at 200% text on a phone.
    assert.match(
      stacked,
      /\.prl-legend-key \{\s*grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, var\(--prl-space-16\)\), 1fr\)\);/u,
    );
  });

  it('sets the three short sections three-up from 1280px, and wraps exactly those three (REGRESSION)', () => {
    const trio = /<div className="prl-legend-trio">([\s\S]*?)\n {6}<\/div>/u.exec(page)?.[1] ?? '';
    const headings = [...trio.matchAll(/<h2>([^<]*)<\/h2>/gu)].map((match) => match[1]);
    assert.deepEqual(headings, [
      'What can I learn from this style?',
      'How the style shows up at the table',
      'How to play against it',
    ]);
    assert.match(
      media('min-width: 80em'),
      /\.prl-legend-trio \{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/u,
    );
  });

  it('three-up, the lists start on one shared row and the closing note stays in the body box (REGRESSION)', async () => {
    const wide = withMedia(css, '(min-width: 80em)');
    const section = declarationsOf(wide, '.prl-legend-trio > .prl-legend-section');
    assert.equal(section.get('grid-template-rows'), 'subgrid');
    const span = Number(/^span (\d+)$/u.exec(section.get('grid-row') ?? '')?.[1]);
    assert.equal(declarationsOf(wide, '.prl-legend-trio__body').get('display'), 'grid');

    const html = await withStubbedFetch(outage, async () =>
      markup(
        await profilePage.default({
          params: Promise.resolve({ profileId: 'adaptive-exploiter' }),
          searchParams: Promise.resolve({}),
        }),
      ),
    );
    const trio = /<div class="prl-legend-trio">([\s\S]*?<\/section>)<\/div>/u.exec(html)?.[1] ?? '';
    const sections = [...trio.matchAll(/<section class="prl-legend-section">([\s\S]*?)<\/section>/gu)];
    assert.equal(sections.length, 3, 'the profile trio must render all three sections');
    for (const [, body = ''] of sections) {
      const children = directChildTags(body);
      assert.equal(children.length, span, `a section has ${children.length} children and spans ${span} rows`);
      assert.match(body, /^<h2>[^<]+<\/h2>(?:<ul|<div class="prl-legend-trio__body"><ul)/u);
    }
    assert.match(html, /<div class="prl-legend-trio__body"><ul[^>]*>[\s\S]*?<\/ul><p[^>]*>/u);
  });
});
