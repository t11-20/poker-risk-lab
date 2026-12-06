/**
 * A hand closed by a server restart reaches the web with `interrupted: true` and `endedByFold: false`.
 * Every place that names how a hand ended must say it was interrupted, never that everybody folded and
 * never that it went to a showdown. The wiring of the chips and the caption is read as text.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ENDING_CHIP, handEnding } from '../src/lib/hand-ending.ts';

describe('the ending of an interrupted hand', () => {
  it('wins over a stored fold flag', () => {
    assert.equal(handEnding({ endedByFold: true, interrupted: true }), 'interrupted');
    assert.equal(handEnding({ endedByFold: false, interrupted: true }), 'interrupted');
    assert.equal(handEnding({ endedByFold: true }), 'no-showdown');
    assert.equal(handEnding({ endedByFold: false }), 'showdown');
  });

  it('says interrupted, and claims neither a fold nor a showdown', () => {
    assert.equal(ENDING_CHIP.interrupted.label, 'interrupted');
  });

  it('keeps the wording of every other ending', () => {
    assert.deepEqual(
      [ENDING_CHIP['no-showdown'].label, ENDING_CHIP.showdown.label],
      ['no showdown', 'showdown'],
    );
  });
});

const SITES = [
  'src/app/review/page.tsx',
  'src/app/review/[handId]/page.tsx',
  'src/lib/hand-replay.ts',
] as const;

describe('every place that names an ending', () => {
  for (const site of SITES) {
    it(`${site} asks handEnding rather than reading endedByFold`, () => {
      const source = readFileSync(new URL(`../${site}`, import.meta.url), 'utf8');
      assert.match(source, /handEnding\(/u, `${site} does not call handEnding`);
      assert.doesNotMatch(source, /\.endedByFold\b/u, `${site} still branches on endedByFold`);
    });
  }
});
