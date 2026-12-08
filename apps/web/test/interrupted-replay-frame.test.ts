/**
 * The replay's terminal frame of an interrupted hand says it was interrupted everywhere it names the
 * ending: the timeline, the counter, the announcement, the table title, the caption and the result
 * panel. `HandReplay.tsx` imports `@prl/ui`, which this runner cannot load, so its wiring is read from
 * source; the strings it takes come from `endingFrame(replay)`, tested here by behaviour.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { REVIEW_HAND_FOLDED, REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { ENDING_FRAME, IN_PROGRESS_FRAME, replayTableOutcome } from '../src/lib/hand-ending.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
import { endingFrame, markerShort, stepCounter } from '../src/lib/replay-steps.ts';

/** How the API sends one: `endedByFold` false and the flag set. */
const INTERRUPTED: HandReviewResponse = {
  ...REVIEW_HAND_FOLDED,
  hand: { ...REVIEW_HAND_FOLDED.hand, endedByFold: false, interrupted: true },
};

function terminal(review: HandReviewResponse) {
  const replay = buildHandReplay(review);
  const last = replay.steps.at(-1);
  if (last === undefined || last.decision !== null) throw new Error('the replay has no terminal frame');
  return { replay, last, counter: stepCounter(last, replay), frame: endingFrame(replay) };
}

describe('the terminal frame of an interrupted hand', () => {
  const { replay, last, counter, frame } = terminal(INTERRUPTED);

  it('is decided from the summary the API sends', () => {
    assert.equal(replay.ending, 'interrupted');
    assert.equal(replay.streets.at(-1)?.label, 'INTERRUPTED');
    assert.deepEqual(counter, { label: 'Result', value: 'Interrupted' });
    assert.equal(markerShort(last, replay), 'END');
    assert.equal(replayTableOutcome(replay), 'interrupted');
  });

  it('says interrupted in every string, and never that it settled, folded out or went to a showdown', () => {
    const strings = [
      frame.counter,
      frame.headline,
      frame.announcement,
      frame.tableWord,
      frame.caption,
      frame.resultTitle,
    ];
    assert.equal(strings.length, Object.keys(ENDING_FRAME.interrupted).length - 1, 'a string was not read');
    for (const text of strings) {
      assert.match(text, /interrupted/iu, text);
      assert.doesNotMatch(
        text,
        /^settled$|settled pot|hand settled|everybody fold|went to a showdown/iu,
        text,
      );
    }
    assert.equal(
      frame.announcement,
      'End of the hand: it was interrupted before it settled, so nobody won the pot.',
    );
    assert.doesNotMatch(frame.announcement, /settled pot|final stacks/u);
  });

  it('gives each settled ending its own outcome in the transport and to the shared table', () => {
    for (const [review, streetLabel, counter, headline, caption, outcome] of [
      [
        REVIEW_HAND_FOLDED,
        'FOLDED OUT',
        'No showdown',
        'No showdown — pot paid out.',
        'It ended with everybody folding, so no cards were shown.',
        'uncontested',
      ],
      [
        REVIEW_HAND_SHOWDOWN,
        'SHOWDOWN',
        'Showdown',
        'Showdown — pot paid out.',
        'It went to a showdown, so the hands that were shown are visible above.',
        'showdown',
      ],
    ] as const) {
      const settled = terminal(review);
      assert.equal(settled.replay.streets.at(-1)?.label, streetLabel);
      assert.deepEqual(settled.counter, { label: 'Result', value: counter });
      assert.equal(replayTableOutcome(settled.replay), outcome);
      assert.deepEqual(settled.frame, {
        streetLabel,
        counter,
        headline,
        announcement: 'End of the hand: final stacks and the settled pot.',
        tableWord: 'settled',
        caption,
        resultTitle: 'How the hand settled',
      });
    }
  });

  it('keeps an unfinished hand in progress everywhere, and gives the table no terminal outcome', () => {
    const live = { ...REVIEW_HAND_SHOWDOWN, hand: { ...REVIEW_HAND_SHOWDOWN.hand, completedAt: null } };
    const replay = buildHandReplay(live);
    const last = replay.steps.at(-1);
    assert.equal(replay.streets.at(-1)?.label, 'IN PROGRESS');
    assert.equal(replay.finished, false);
    assert.equal(replayTableOutcome(replay), null);
    assert.deepEqual(endingFrame(replay), IN_PROGRESS_FRAME);
    assert.ok(last !== undefined);
    assert.notEqual(last.view.street, 'complete');
    assert.equal(markerShort(last, replay), 'LATEST');
    assert.deepEqual(stepCounter(last, replay), { label: 'State', value: 'In progress' });
  });

  it('says in progress or no result in every string, and never that it settled or is over', () => {
    const frame = IN_PROGRESS_FRAME;
    const strings = [
      frame.streetLabel,
      frame.counter,
      frame.headline,
      frame.announcement,
      frame.tableWord,
      frame.caption,
      frame.resultTitle,
    ];
    assert.equal(strings.length, Object.keys(IN_PROGRESS_FRAME).length, 'a string was not read');
    for (const text of strings) {
      assert.match(text, /in progress|no result/iu, text);
      assert.doesNotMatch(text, /settled|paid out|showdown|is over/iu, text);
    }
  });

  it('keeps the last recorded bet on the current street of an unfinished hand', () => {
    const live = {
      ...REVIEW_HAND_SHOWDOWN,
      hand: { ...REVIEW_HAND_SHOWDOWN.hand, completedAt: null, board: ['Ah', '5h', '2c'], potTotal: 195 },
      decisions: REVIEW_HAND_SHOWDOWN.decisions.slice(0, 4),
    };
    const { last } = terminal(live);
    assert.equal(last.view.street, 'flop');
    assert.equal(last.view.betLevel, 65);
    assert.equal(last.view.seats.find((seat) => seat.seat === 2)?.committedThisStreet, 65);
  });

  it('shows a new board card before that street has a recorded decision', () => {
    const live = {
      ...REVIEW_HAND_SHOWDOWN,
      hand: {
        ...REVIEW_HAND_SHOWDOWN.hand,
        completedAt: null,
        board: ['Ah', '5h', '2c', '7d'],
        potTotal: 260,
      },
      decisions: REVIEW_HAND_SHOWDOWN.decisions.slice(0, 5),
    };
    const { last } = terminal(live);
    assert.equal(last.view.street, 'turn');
    assert.equal(last.view.board.length, 4);
    assert.equal(last.view.betLevel, 0);
    assert.ok(last.view.seats.every((seat) => seat.committedThisStreet === 0));
  });
});

describe('HandReplay takes every terminal string from that frame', () => {
  const source = readFileSync(new URL('../src/components/HandReplay.tsx', import.meta.url), 'utf8');

  it('asks endingFrame of the replay, and nothing else about the ending', () => {
    const calls = [...source.matchAll(/endingFrame\(([^)]*)\)/gu)].map((match) => match[1]);
    assert.deepEqual(calls, ['replay', 'replay']);
    assert.match(source, /const frame = endingFrame\(replay\);/u);
    assert.match(source, /if \(decision === null\) return endingFrame\(replay\)\.announcement;/u);
    for (const banned of [/handEnding\(/u, /ENDING_/u, /\.endedByFold\b/u, /\.interrupted\b/u]) {
      assert.doesNotMatch(source, banned, `HandReplay decides the ending itself: ${banned}`);
    }
  });

  it('puts each string where the frame says', () => {
    assert.match(source, /step\.decision === null \? frame\.tableWord : step\.decision\.street/u);
    assert.match(source, /if \(step\.decision === null\) return frame\.headline;/u);
    assert.match(source, /<p className="prl-replay__caption">\{frame\.caption\}<\/p>/u);
    assert.match(source, /<Panel title=\{frame\.resultTitle\} eyebrow="Result"/u);
    assert.equal(
      [...source.matchAll(/markerDescription\(step, replay\)/gu)].length,
      2,
      'marker and live region',
    );
    assert.doesNotMatch(source, /settled pot/u, 'no terminal string is written in the component itself');
  });

  it('passes the replay state to the timeline and the known ending to the shared table', () => {
    assert.match(source, /short: markerShort\(step, replay\)/u);
    assert.match(
      source,
      /const tableOutcome = step\.decision === null \? replayTableOutcome\(replay\) : null;/u,
    );
    assert.match(
      source,
      /\{\.\.\.\(tableOutcome === null \? \{\} : \{ terminalOutcome: tableOutcome \}\)\}/u,
    );
  });

  it('does not print placeholder net rows for a hand still in progress', () => {
    assert.match(source, /function TerminalPanel\(/u);
    assert.match(source, /if \(!replay\.finished\) \{/u);
    assert.match(source, /The table above is the latest\s+recorded state, not a settlement\./u);
  });
});
