/**
 * The profile page's observed rows each describe the number measured, and none claims to be a trait on
 * the card: `OBSERVABLE_AXES` in `@prl/poker-ai` records that the fold rate is not the fold-under-pressure
 * trait, so a row saying it is reads as the model contradicting its own card.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const PAGE = new URL('../src/app/legends/[profileId]/page.tsx', import.meta.url);

test('no observed row on the profile page says it is a trait its card declares (examples, every row)', () => {
  const source = readFileSync(PAGE, 'utf8');
  const body = /function observedRows\([\s\S]*?\n\}\n/u.exec(source)?.[0];
  assert.ok(body !== undefined, 'observedRows was not found in the profile page');
  const rows = [...body.matchAll(/label: '([^']+)'[\s\S]*?note:\s*'([^']+)'/gu)].map((match) => ({
    label: match[1] ?? '',
    note: match[2] ?? '',
  }));
  assert.ok(rows.length >= 8, `observed rows read: ${rows.length}, floor 8`);
  for (const { label, note } of rows) {
    // Naming the card is allowed only to say the row is not that trait.
    const namesCard = /\b(?:its card|on its card|trait)\b/iu.test(note);
    if (namesCard) assert.match(note, /\bNot\b/u, `${label}: "${note}" names the card without denying it`);
    assert.doesNotMatch(note, /\bits card describes as\b/iu, `${label}: "${note}"`);
  }
  const fold = rows.find((row) => row.label === 'Folded to a bet');
  assert.ok(fold, 'the fold row is missing');
  assert.match(fold.note, /folded facing a bet/u, 'the fold row says what it counts');
});
