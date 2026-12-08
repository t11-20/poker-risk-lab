import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GlossaryEntry } from '@prl/contracts';
import { importPage } from './page-render.ts';

const browser = await importPage<{
  searchGlossary(
    entries: readonly GlossaryEntry[],
    query: string,
  ): { named: readonly GlossaryEntry[]; mentioned: readonly GlossaryEntry[] };
}>('../src/components/GlossaryBrowser.tsx');

describe('glossary search', () => {
  const entry = (
    id: string,
    term: string,
    definition = '',
    aliases: readonly string[] = [],
  ): GlossaryEntry => ({ id, term, definition, aliases, topics: [] });

  it('ranks exact terms and aliases, then prefixes, then other name matches and finally definitions', () => {
    const result = browser.searchGlossary(
      [
        entry('bluff', 'Bluff', 'A bet can deny equity.'),
        entry('fold-equity', 'Fold equity'),
        entry('equity-realisation', 'Equity realisation'),
        entry('equity', 'Equity', 'Your share of the pot.'),
        entry('break-even', 'Break-even equity'),
        entry('chance', 'Chance', '', ['equity']),
      ],
      'equity',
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

  it('matches whole words in prose, starts of words in names, and takes punctuation literally', () => {
    const entries = [
      entry('icm', 'Independent chip model', 'Uses tournament payouts.', ['payouts']),
      entry('combo', 'Combo draw', 'Potential outs.'),
      entry('outs', 'Outs', '', ['winning-cards']),
      entry('range', 'Range', 'Includes QQ+ against this player.'),
    ];
    assert.deepEqual(
      browser.searchGlossary(entries, 'outs').named.map(({ id }) => id),
      ['outs'],
    );
    assert.deepEqual(
      browser.searchGlossary(entries, 'outs').mentioned.map(({ id }) => id),
      ['combo'],
    );
    assert.deepEqual(
      browser.searchGlossary(entries, 'winning ca').named.map(({ id }) => id),
      ['outs'],
    );
    assert.deepEqual(
      browser.searchGlossary(entries, 'qq+').mentioned.map(({ id }) => id),
      ['range'],
    );
  });
});
