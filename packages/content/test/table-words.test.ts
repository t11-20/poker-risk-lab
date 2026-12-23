/** Words /play prints with no other explanation. Its glossary link is only useful if each one is there. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { glossary } from '../src/index.ts';

const AT_THE_TABLE = ['Preflop', 'Blinds', 'Calling station'];

it('has an entry for each poker word at the table, and says what the D marker is', () => {
  const entries = glossary();
  assert.ok(entries.length >= 100, `only ${entries.length} entries read`);
  const missing = AT_THE_TABLE.filter((word) => !entries.some((entry) => entry.term === word));
  assert.deepEqual(missing, []);
  assert.match(entries.find((entry) => entry.id === 'button')?.definition ?? '', /\bmarked D\b/u);
});
