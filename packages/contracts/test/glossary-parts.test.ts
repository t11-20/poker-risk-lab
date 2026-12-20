import assert from 'node:assert/strict';
import { it } from 'node:test';
import { glossaryParts } from '../src/index.ts';

const definition = 'The first units put in on a street. A later increase is a raise.';

it('drops an opening sentence that is the short meaning, ignoring case and a full stop', () => {
  for (const short of ['the first units put in on a street', ' The first units put in on a street. ']) {
    assert.deepEqual(glossaryParts({ short, definition }), {
      lead: short.trim(),
      rest: 'A later increase is a raise.',
    });
  }
});

it('drops an opening clause that ends in a semicolon, and starts the rest as a sentence', () => {
  const short = 'going all-in, usually as a raise';
  assert.deepEqual(
    glossaryParts({ short, definition: 'Going all-in, usually as a raise; also a jam. Every unit.' }),
    {
      lead: short,
      rest: 'Also a jam. Every unit.',
    },
  );
});

it('keeps the whole definition when it does not open with the short meaning as a sentence', () => {
  const short = 'the opening bet on a street';
  assert.deepEqual(glossaryParts({ short, definition }), { lead: short, rest: definition });
  const carried = 'The first units put in on a street, before any raise.';
  const lead = 'the first units put in on a street';
  assert.deepEqual(glossaryParts({ short: lead, definition: carried }), { lead, rest: carried });
});

it('shows no rest when the short meaning is the whole definition', () => {
  const short = 'the first units put in on a street';
  assert.deepEqual(glossaryParts({ short, definition: 'The first units put in on a street.' }), {
    lead: short,
    rest: null,
  });
});

it('has no lead when the short meaning is missing or blank', () => {
  for (const short of [undefined, '', '   ']) {
    const padded = ` ${definition} `;
    const entry = short === undefined ? { definition: padded } : { short, definition: padded };
    assert.deepEqual(glossaryParts(entry), { lead: null, rest: definition });
  }
});
