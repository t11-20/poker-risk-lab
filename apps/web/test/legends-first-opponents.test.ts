/**
 * `/legends` leads with three opponents for a first match, and a card holds only what a choice needs.
 * The page is rendered with stubbed profiles, so a dropped or doubled profile shows up here.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LegendProfileCardDto } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import type { LegendCardProps } from '../src/components/LegendCard.tsx';
import { LEGEND_PROFILES_FIXTURE } from '../src/fixtures/legends.ts';
import {
  directChildTags,
  importPage,
  json,
  markup,
  withAnonymousRequest,
  withStubbedFetch,
} from './page-render.ts';

const { default: LegendsPage } = await importPage<{
  default(props: { searchParams: Promise<Record<string, string>> }): Promise<ReactElement>;
}>('../src/app/legends/page.tsx');
const { LegendCard } = await importPage<{ LegendCard(props: LegendCardProps): ReactElement }>(
  '../src/components/LegendCard.tsx',
);

const ALL = LEGEND_PROFILES_FIXTURE.profiles;
const FIRST = ['Passive Calling Station', 'Fundamentals-First Study Model', 'Patient Positional Technician'];
const nameOf = (profile: LegendProfileCardDto): string => profile.disclosure.archetypeName;
const without = (...names: readonly string[]) => ALL.filter((profile) => !names.includes(nameOf(profile)));

const text = (html: string): string => html.replace(/<[^>]*>/gu, '');

interface Shown {
  readonly html: string;
  /** Each profile section's heading, with the names on its cards in order. */
  readonly sections: readonly { readonly title: string; readonly names: readonly string[] }[];
  readonly options: readonly string[];
}

async function show(
  profiles: readonly LegendProfileCardDto[],
  query: Record<string, string> = {},
): Promise<Shown> {
  const html = await withStubbedFetch(
    () => json(200, { ...LEGEND_PROFILES_FIXTURE, profiles }),
    () =>
      withAnonymousRequest('/legends', async () =>
        markup(await LegendsPage({ searchParams: Promise.resolve(query) })),
      ),
  );
  const sections = html
    .split('<section class="prl-legend-section">')
    .slice(1)
    .map((section) => ({
      title: text(/<h2[^>]*>([\s\S]*?)<\/h2>/u.exec(section)?.[1] ?? ''),
      names: [...section.matchAll(/<h3 class="prl-legend-identity__archetype">([\s\S]*?)<\/h3>/gu)].map(
        ([, name]) => text(name ?? ''),
      ),
    }));
  const options = [...html.matchAll(/<option[^>]*>([^<]+)<\/option>/gu)].map(([, name]) => name ?? '');
  return { html, sections, options };
}

const preselected = (html: string): string | undefined =>
  /<option[^>]*selected=""[^>]*>([^<]+)<\/option>/u.exec(html)?.[1];

describe('/legends starts with three opponents', () => {
  it('puts the three first, then every other profile once', async () => {
    const { sections, options } = await show(ALL);
    assert.deepEqual(
      sections.map((section) => section.title),
      ['Good first opponents', 'More styles'],
    );
    assert.deepEqual(sections[0]?.names, FIRST);
    assert.deepEqual(sections[1]?.names, without(...FIRST).map(nameOf));
    const every = sections.flatMap((section) => section.names);
    assert.equal(every.length, ALL.length);
    assert.equal(new Set(every).size, ALL.length, 'a profile is on the page twice');
    assert.deepEqual(options, every, 'the select lists the opponents in another order than the cards');
  });

  it('starts a match against the first of them unless the URL names another', async () => {
    assert.equal(preselected((await show(ALL)).html), FIRST[0]);
    const asked = ALL[0];
    assert.ok(asked !== undefined);
    assert.equal(preselected((await show(ALL, { profile: asked.id })).html), nameOf(asked));
  });

  it('skips a first opponent that did not load', async () => {
    const { html, sections } = await show(without(FIRST[0] ?? ''));
    assert.deepEqual(sections[0], { title: 'Good first opponents', names: FIRST.slice(1) });
    assert.equal(preselected(html), FIRST[1]);
  });

  it('shows one list called "The profiles" when none of the three loaded', async () => {
    const rest = without(...FIRST);
    const { sections } = await show(rest);
    assert.deepEqual(sections, [{ title: 'The profiles', names: rest.map(nameOf) }]);
  });

  it('leaves out "More styles" when only the three loaded', async () => {
    const { sections } = await show(ALL.filter((profile) => FIRST.includes(nameOf(profile))));
    assert.deepEqual(sections, [{ title: 'Good first opponents', names: FIRST }]);
  });
});

describe('a Legends card', () => {
  it('shows a symbol, a name, a tagline, the disclaimers and two buttons, and no figures', () => {
    assert.ok(ALL.length > 0, 'no profiles to render');
    for (const profile of ALL) {
      const html = markup(createElement(LegendCard, { profile, difficulty: 'realistic' }));
      const inside = /^<article[^>]*>([\s\S]*)<\/article>$/u.exec(html)?.[1] ?? '';
      assert.deepEqual(directChildTags(inside), ['header', 'div', 'div'], profile.id);
      assert.match(html, /<svg[^>]*class="prl-legend-sigil/u);
      assert.ok(text(html).includes(profile.disclosure.tagline), `${profile.id}: no tagline`);
      assert.doesNotMatch(html, /prl-metric|prl-radar|prl-chip/u, profile.id);
      assert.equal(html.match(/<a class="prl-btn /gu)?.length, 2, profile.id);
    }
  });

  it('prints every disclaimer word for word when nothing was printed above it', () => {
    let printed = 0;
    for (const profile of ALL) {
      const html = markup(createElement(LegendCard, { profile, difficulty: 'realistic' }));
      const items = [...html.matchAll(/<li class="prl-legend-disclaimers__item">([\s\S]*?)<\/li>/gu)];
      const expected = profile.disclosure.disclaimers.map((entry) =>
        text(markup(createElement('p', null, entry))),
      );
      assert.deepEqual(
        items.map(([, item]) => item),
        expected,
        profile.id,
      );
      printed += items.length;
    }
    assert.ok(printed >= ALL.length, `only ${printed} disclaimers read`);
  });
});
