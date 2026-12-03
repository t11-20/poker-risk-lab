/**
 * One concept, one glossary entry. Four concepts had two entries with different wording, and lessons and
 * Lab spots linked different copies. A merged entry keeps the retired id as an alias for old links.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RawContent } from '../src/index.ts';
import { collectContentProblems, glossary, readRawContent } from '../src/index.ts';

const MERGED: Readonly<Record<string, string>> = {
  'dirty-outs': 'dirty-out',
  'hand-rankings': 'hand-ranking',
  domination: 'dominated-hand',
  option: 'big-blind-option',
};

/** "Dirty outs" and "The option (big blind's)" name the same headword as "Dirty out" and "Option". */
function headword(term: string): string {
  const bare = (term.split(' (')[0] ?? term)
    .toLowerCase()
    .replace(/^the\s+/, '')
    .trim();
  return bare.endsWith('s') ? bare.slice(0, -1) : bare;
}

function duplicateHeadwords(terms: readonly { id: string; term: string }[]): string[] {
  const seen = new Map<string, string>();
  const problems: string[] = [];
  for (const { id, term } of terms) {
    const word = headword(term);
    const first = seen.get(word);
    if (first === undefined) seen.set(word, id);
    else problems.push(`${first} and ${id} are both "${word}"`);
  }
  return problems;
}

interface RawEntry {
  id: string;
  aliases?: string[];
}

function problemsWith(
  edit: (raw: { glossary: RawEntry[]; scenarios: { glossaryTerms: string[] }[] }) => void,
) {
  const raw = structuredClone(readRawContent()) as RawContent;
  edit(raw as unknown as { glossary: RawEntry[]; scenarios: { glossaryTerms: string[] }[] });
  return collectContentProblems(raw);
}

describe('the glossary', () => {
  it('keeps each merged id as an alias of the entry it was merged into, and not as an entry', () => {
    const entries = glossary();
    for (const [retired, survivor] of Object.entries(MERGED)) {
      assert.equal(
        entries.find((entry) => entry.id === retired),
        undefined,
        `${retired} is an entry again`,
      );
      const kept = entries.find((entry) => entry.id === survivor);
      assert.ok(kept?.aliases?.includes(retired), `${retired} no longer resolves to ${survivor}`);
    }
  });

  it('has no two entries whose headwords differ only by a plural, an article or a gloss', () => {
    assert.deepEqual(
      duplicateHeadwords([
        { id: 'a', term: 'Dirty out' },
        { id: 'b', term: 'Dirty outs' },
      ]),
      ['a and b are both "dirty out"'],
    );
    const entries = glossary();
    assert.ok(entries.length > 50, `only ${entries.length} entries read; a sweep of nothing is not a pass`);
    assert.deepEqual(duplicateHeadwords(entries), []);
  });

  it('refuses a link to a merged id, which must name the entry that replaced it', () => {
    const problems = problemsWith((raw) => {
      const scenario = raw.scenarios.find((one) => one.glossaryTerms.includes('dominated-hand'));
      assert.ok(scenario !== undefined, 'a scenario links dominated-hand');
      scenario.glossaryTerms = scenario.glossaryTerms.map((id) =>
        id === 'dominated-hand' ? 'domination' : id,
      );
    });
    assert.ok(
      problems.some((problem) => problem.includes('"domination", which was merged into "dominated-hand"')),
      problems.join('\n'),
    );
  });

  it('refuses an alias that is also a live id, which would send the old link to the wrong entry', () => {
    const problems = problemsWith((raw) => {
      const entry = raw.glossary.find((one) => one.id === 'dirty-out');
      assert.ok(entry !== undefined);
      entry.aliases = [...(entry.aliases ?? []), 'outs'];
    });
    assert.ok(
      problems.some((problem) => problem.includes('duplicate id "outs"')),
      problems.join('\n'),
    );
  });
});
