/**
 * The replay's settled frame tells each plate its net. `HandReplay.tsx` imports `@prl/ui`, which this
 * runner cannot load, so its wiring is read from source; `seatResultsFromNets` is tested in packages/ui.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const SOURCE = readFileSync(new URL('../src/components/HandReplay.tsx', import.meta.url), 'utf8');

describe('the replay’s settled plates', () => {
  it('word the record’s nets as nets, because a replay has no awards to say "won" from', () => {
    assert.match(
      SOURCE,
      /seatResultsFromNets\(Object\.fromEntries\(review\.seats\.map\(\(seat\) => \[seat\.seat, seat\.net\]\)\)\)/u,
    );
    assert.doesNotMatch(SOURCE, /seatResultsFromPots/u);
  });

  it('give them only on the terminal frame of a hand that settled, never an interrupted one', () => {
    assert.match(
      SOURCE,
      /const seatResults =\s*tableOutcome === null \|\| tableOutcome === 'interrupted'\s*\? undefined/u,
    );
    assert.match(
      SOURCE,
      /const tableOutcome = step\.decision === null \? replayTableOutcome\(replay\) : null;/u,
    );
    assert.match(SOURCE, /\{\.\.\.\(seatResults === undefined \? \{\} : \{ seatResults \}\)\}/u);
  });
});
