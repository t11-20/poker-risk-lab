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
import { ENDING_FRAME } from '../src/lib/hand-ending.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
import { endingFrame, stepCounter } from '../src/lib/replay-steps.ts';

/** How the API sends one: `endedByFold` false and the flag set. */
const INTERRUPTED: HandReviewResponse = {
  ...REVIEW_HAND_FOLDED,
  hand: { ...REVIEW_HAND_FOLDED.hand, endedByFold: false, interrupted: true },
};

function terminal(review: HandReviewResponse) {
  const replay = buildHandReplay(review);
  const last = replay.steps.at(-1);
  if (last === undefined || last.decision !== null) throw new Error('the replay has no terminal frame');
  return { replay, counter: stepCounter(last, replay), frame: endingFrame(replay) };
}

describe('the terminal frame of an interrupted hand', () => {
  const { replay, counter, frame } = terminal(INTERRUPTED);

  it('is decided from the summary the API sends', () => {
    assert.equal(replay.ending, 'interrupted');
    assert.equal(replay.streets.at(-1)?.label, 'INTERRUPTED');
    assert.deepEqual(counter, { label: 'Result', value: 'Interrupted' });
  });

  it('says interrupted in every string, and never that it settled, folded out or went to a showdown', () => {
    const strings = [frame.counter, frame.announcement, frame.tableWord, frame.caption, frame.resultTitle];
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

  it('leaves the frame of every hand that did settle exactly as it was', () => {
    for (const [review, streetLabel, caption] of [
      [REVIEW_HAND_FOLDED, 'FOLDED OUT', 'It ended with everybody folding, so no cards were shown.'],
      [
        REVIEW_HAND_SHOWDOWN,
        'SHOWDOWN',
        'It went to a showdown, so the hands that were shown are visible above.',
      ],
    ] as const) {
      const settled = terminal(review);
      assert.equal(settled.replay.streets.at(-1)?.label, streetLabel);
      assert.deepEqual(settled.counter, { label: 'Result', value: 'Settled' });
      assert.deepEqual(settled.frame, {
        streetLabel,
        counter: 'Settled',
        announcement: 'End of the hand: final stacks and the settled pot.',
        tableWord: 'settled',
        caption,
        resultTitle: 'How the hand settled',
      });
    }
  });

  it('keeps an unfinished hand IN PROGRESS on the timeline', () => {
    const live = { ...INTERRUPTED, hand: { ...INTERRUPTED.hand, completedAt: null } };
    assert.equal(buildHandReplay(live).streets.at(-1)?.label, 'IN PROGRESS');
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
    assert.match(source, /<p className="prl-replay__caption">\{frame\.caption\}<\/p>/u);
    assert.match(source, /<Panel title=\{frame\.resultTitle\} eyebrow="Result"/u);
    assert.equal(
      [...source.matchAll(/markerDescription\(step, replay\)/gu)].length,
      2,
      'marker and live region',
    );
    assert.doesNotMatch(source, /settled pot/u, 'no terminal string is written in the component itself');
  });
});
