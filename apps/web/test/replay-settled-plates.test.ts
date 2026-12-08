/**
 * The replay's settled frame tells each plate its net. `HandReplay.tsx` imports `@prl/ui`, which this
 * runner cannot load, so its wiring is read from source; `seatResultsFromNets` is tested in packages/ui.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { replayTableOutcome } from '../src/lib/hand-ending.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';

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

describe('the settled frame the replay builds', () => {
  it('is complete, with the seats still in the hand as active or all in, so the plates take a net', () => {
    const replay = buildHandReplay(REVIEW_HAND_SHOWDOWN);
    const last = replay.steps.at(-1);
    assert.ok(last !== undefined && last.decision === null, 'the replay has no terminal frame');
    assert.equal(last.view.street, 'complete');
    assert.equal(last.view.result, null);
    assert.notEqual(replayTableOutcome(replay), 'interrupted');
    const showed = REVIEW_HAND_SHOWDOWN.seats.filter((seat) => seat.showedDown).map((seat) => seat.seat);
    assert.ok(showed.length >= 2, 'the fixture must reach a showdown');
    for (const seat of last.view.seats.filter((candidate) => showed.includes(candidate.seat))) {
      assert.ok(['active', 'allIn'].includes(seat.status), `seat ${seat.seat} is ${seat.status}`);
    }
  });
});
