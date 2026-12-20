/**
 * A parenthetical the lessons write out has to light up, or the button never appears.
 * Possessives, and glosses that are ordinary words ("chips", "chop"), stay unmatched.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GlossaryEntry } from '@prl/contracts';
import { LEARN_GLOSSARY } from '../src/fixtures/learn-glossary.ts';
import { buildTermMatchers, splitProse } from '../src/lib/learn-glossary-links.ts';

function marked(text: string): string[] {
  const matchers = buildTermMatchers(LEARN_GLOSSARY);
  return splitProse(text, matchers, new Set())
    .filter((segment) => segment.kind === 'term')
    .map((segment) => segment.entryId);
}

function entry(id: string, term: string): GlossaryEntry {
  return {
    id,
    term,
    short: 'a plain five word meaning',
    definition: 'A definition long enough to pass.',
    topics: [],
  };
}

describe('glossary buttons for a written-out name', () => {
  it('matches a phrase gloss and a short acronym, and not an ordinary word', () => {
    assert.deepEqual(marked('Your stack-to-pot ratio is four.'), ['spr']);
    assert.deepEqual(marked('EV is the average result.'), ['expected-value']);
    assert.deepEqual(marked('MDF says how often you continue.'), ['minimum-defence-frequency']);
    assert.deepEqual(marked('A c-bet here.'), ['continuation-bet']);
    assert.deepEqual(marked('These chips are counters.'), []);
    assert.ok(!marked('A better price.').includes('bet'));
  });

  it('still prefers the longer name when two terms could claim one span', () => {
    const matchers = buildTermMatchers([entry('pot', 'Pot'), entry('pot-odds', 'Pot odds')]);
    const ids = splitProse('The pot odds are three to one.', matchers, new Set())
      .filter((segment) => segment.kind === 'term')
      .map((segment) => segment.entryId);
    assert.deepEqual(ids, ['pot-odds']);
  });
});
