import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { glossary } from '@prl/content';
import type { GlossaryEntry } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const component = '../src/components/GlossaryBrowser.tsx';
const componentUrl = new URL(component, import.meta.url).href;
const reactUrl = JSON.stringify(import.meta.resolve('react'));
// Seed the search field for server-rendered assertions, which have no DOM input events.
const renderReactUrl = `data:text/javascript,${encodeURIComponent(`
  import { useState as reactUseState } from ${reactUrl};
  export * from ${reactUrl};
  let seed;
  export function seedSearch(query) { seed = query; }
  export function useState(initial) {
    const value = seed ?? initial;
    seed = undefined;
    return reactUseState(value);
  }
`)}`;
const { seedSearch } = (await import(renderReactUrl)) as { seedSearch(query: string): void };
const reactHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react' && context.parentURL === componentUrl) {
      return { url: renderReactUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { GlossaryBrowser, searchGlossary } = await importPage<{
  GlossaryBrowser(props: { entries: readonly GlossaryEntry[] }): ReactElement;
  searchGlossary(
    entries: readonly GlossaryEntry[],
    query: string,
  ): { named: readonly GlossaryEntry[]; mentioned: readonly GlossaryEntry[] };
}>(component).finally(() => reactHook.deregister());

const PLAIN = 'a plain five word meaning';

const entry = (
  id: string,
  term: string,
  definition = '',
  aliases: readonly string[] = [],
): GlossaryEntry => ({ id, term, short: PLAIN, definition, aliases, topics: [] });

describe('glossary search', () => {
  it('ranks exact terms and aliases, then prefixes, then other name matches and finally definitions', () => {
    const result = searchGlossary(
      [
        entry('bluff', 'Bluff', 'A bet can deny equity.'),
        entry('fold-equity', 'Fold equity'),
        entry('equity-realisation', 'Equity realisation'),
        entry('equity', 'Equity', 'Your share of the pot.'),
        entry('break-even', 'Break-even equity'),
        entry('chance', 'Chance', '', ['equity']),
      ],
      ' Equity ',
    );
    assert.deepEqual(
      result.named.map(({ id }) => id),
      ['chance', 'equity', 'equity-realisation', 'break-even', 'fold-equity'],
    );
    assert.deepEqual(
      result.mentioned.map(({ id }) => id),
      ['bluff'],
    );
  });

  it('matches plural and partial words at the start of words in definitions', () => {
    const entries = glossary();
    const cards = searchGlossary(entries, 'card').mentioned.map(({ id }) => id);
    assert.ok(cards.includes('outs'));
    assert.ok(cards.includes('flop'));
    assert.ok(cards.includes('board'));
    assert.ok(searchGlossary(entries, 'equit').mentioned.some(({ id }) => id === 'bluff'));
  });

  it('matches names and definitions at word starts and searches old aliases', () => {
    const entries = [
      entry('icm', 'Independent chip model', 'Uses tournament payouts.', ['payouts']),
      entry('combo', 'Combo draw', 'Potential OUTS.'),
      entry('outs', 'Outs', '', ['winning-cards']),
    ];
    assert.deepEqual(
      searchGlossary(entries, 'OuTS').named.map(({ id }) => id),
      ['outs'],
    );
    assert.deepEqual(
      searchGlossary(entries, 'outs').mentioned.map(({ id }) => id),
      ['combo'],
    );
    assert.deepEqual(
      searchGlossary(entries, 'winning ca').named.map(({ id }) => id),
      ['outs'],
    );
  });

  it('takes search punctuation literally', () => {
    const entries = [entry('literal', 'Literal', '(a.b)'), entry('similar', 'Similar', 'axb')];
    for (const query of ['(', 'a.b']) {
      assert.deepEqual(
        searchGlossary(entries, query).mentioned.map(({ id }) => id),
        ['literal'],
      );
    }
  });

  it('recognises accented letters and combining accents inside a word', () => {
    const entries = [
      entry('accented', 'Naïve', 'Naïve Café play.'),
      entry('combining', 'Combining', 'nai\u0308ve play.'),
    ];
    assert.deepEqual(searchGlossary(entries, 've'), { named: [], mentioned: [] });
    assert.deepEqual(
      searchGlossary(entries, 'CAFÉ').mentioned.map(({ id }) => id),
      ['accented'],
    );
  });

  it('keeps every entry for an empty query and returns no entries without a match', () => {
    const entries = [entry('outs', 'Outs', 'Cards that help.')];
    assert.deepEqual(searchGlossary(entries, ''), { named: [], mentioned: entries });
    assert.deepEqual(searchGlossary(entries, 'nowhere'), { named: [], mentioned: [] });
  });
});

describe('the rendered glossary', () => {
  const entries = [
    entry('equity', 'Equity', 'Your share of the pot.'),
    { ...entry('outs', 'Outs', 'Cards that help equity.'), formula: 'first line\nsecond line' },
    entry('bluff', 'Bluff', 'A bet can deny equity.'),
    entry('price', 'Price', 'What a call costs.'),
  ];
  const render = (query?: string): string => {
    if (query !== undefined) seedSearch(query);
    return markup(createElement(GlossaryBrowser, { entries }));
  };

  it('shows the short meaning before the full definition', () => {
    const html = render();
    assert.match(
      html,
      /<p class="prl-learn-glossary__definition"><strong>a plain five word meaning<\/strong> Your share of the pot\.<\/p>/u,
    );
  });

  it('falls back to the definition when an older payload omits the short meaning', () => {
    const legacy = {
      id: 'old',
      term: 'Old term',
      definition: 'The full old definition here.',
      topics: [],
    } as unknown as GlossaryEntry;
    const html = markup(createElement(GlossaryBrowser, { entries: [legacy] }));
    assert.match(
      html,
      /<p class="prl-learn-glossary__definition"><strong>The full old definition here\.<\/strong><\/p>/u,
    );
    assert.equal(html.split('The full old definition here.').length - 1, 1);
  });

  it('wraps the visible value of the labelled topic filter', () => {
    const html = render();
    assert.match(html, /<label[^>]* for="glossary-topic">Filter by topic<\/label>/u);
    assert.match(html, /<span class="prl-select-wrap"><select[^>]* id="glossary-topic"/u);
  });

  it('initially shows every term under its letter and announces the full count', () => {
    const html = render();
    assert.match(html, /aria-live="polite">4 terms, 0 topics\.<\/p>/u);
    const termIds = [...html.matchAll(/<article[^>]* id="([^"]+)"/gu)].map(([, id]) => id);
    assert.deepEqual(termIds, ['bluff', 'equity', 'outs', 'price']);
    assert.match(html, /aria-label="Jump to a letter"/u);
    assert.doesNotMatch(html, /id="glossary-matches"/u);
  });

  it('puts name matches before prose matches and announces both in the live count', () => {
    const html = render(' Equity ');
    assert.match(html, /aria-live="polite">3 terms of 4 shown\.<\/p>/u);
    assert.match(
      html,
      /id="glossary-matches">Terms matching “Equity”<\/h2>[\s\S]*?<article[^>]* id="equity"/u,
    );
    assert.match(html, /id="glossary-mentioned">Also mentioned in these definitions<\/h2>/u);
    assert.deepEqual(
      [...html.matchAll(/<article[^>]* id="([^"]+)"/gu)].map(([, id]) => id),
      ['equity', 'bluff', 'outs'],
    );
  });

  it('hides the jump links with only a name match and announces an empty result', () => {
    const named = render('OUTS');
    assert.match(named, /id="glossary-matches">Terms matching “OUTS”/u);
    assert.doesNotMatch(named, /aria-label="Jump to a letter"/u);
    assert.doesNotMatch(named, /href="#glossary-index"/u);
    const empty = render('missing');
    assert.match(empty, /aria-live="polite">0 terms of 4 shown\.<\/p>/u);
    assert.match(empty, /Nothing matches that/u);
  });

  it('returns from each letter to the A–Z index and omits the index during a query', () => {
    const full = render();
    assert.equal(full.match(/id="glossary-index"/gu)?.length, 1);
    assert.equal(full.match(/href="#glossary-index"/gu)?.length, 4);
    for (const filtered of [render('equity'), render('help')]) {
      assert.doesNotMatch(filtered, /(?:id|href)="#?glossary-(?:index|letter-)/u);
      assert.match(filtered, /id="glossary-mentioned">Also mentioned in these definitions<\/h2>/u);
    }
  });

  it('renders glossary formulas with the lesson’s per-line markup and exact text', () => {
    const html = render('outs');
    const expression =
      /<pre class="prl-formula__expression prl-learn-glossary__formula">([\s\S]*?)<\/pre>/u.exec(html)?.[1];
    assert.equal(
      expression,
      '<span class="prl-formula__line"><code>first line\n</code></span>' +
        '<span class="prl-formula__line"><code>second line</code></span>',
    );
  });
});
