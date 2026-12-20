/**
 * The replay's terminal frame of an interrupted hand says it was interrupted everywhere it names the
 * ending: the timeline, the counter, the announcement, the table title, the caption and the result
 * panel. Where each string lands is read from `HandReplay.tsx`; what the terminal frame shows for a
 * finished and an unfinished hand is checked by rendering it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { REVIEW_HAND_FOLDED, REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { ENDING_FRAME, IN_PROGRESS_FRAME, replayTableOutcome } from '../src/lib/hand-ending.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
import { endingFrame, markerShort, stepCounter } from '../src/lib/replay-steps.ts';
import { importPage, markup } from './page-render.ts';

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
    assert.match(source, /if \(actor === null\) return frame\.headline;/u);
    assert.match(source, /caption=\{step\.decision === null \? frame\.caption : null\}/u);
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
});

interface ReplayProps {
  readonly review: HandReviewResponse;
  readonly replay: ReturnType<typeof buildHandReplay>;
  readonly initialStepIndex?: number;
}

const { HandReplay } = await importPage<{ HandReplay: (props: ReplayProps) => ReactElement }>(
  '../src/components/HandReplay.tsx',
);

function renderAt(review: HandReviewResponse, pick: (replay: ReplayProps['replay']) => number): string {
  const replay = buildHandReplay(review);
  return markup(createElement(HandReplay, { review, replay, initialStepIndex: pick(replay) }));
}

const lastStep = (replay: ReplayProps['replay']): number => replay.steps.length - 1;
const netRows = (html: string): number => html.match(/class="prl-replay__result-row"/gu)?.length ?? 0;
const NO_NET_FIGURES =
  'This hand has not finished, so there are no final net figures. The table above is the latest\\s+' +
  'recorded state, not a settlement\\.';

describe('the rendered replay timeline and transport', () => {
  it('keeps a decision headline in the before-action frame', () => {
    const own = renderAt(REVIEW_HAND_SHOWDOWN, () => 0);
    assert.match(own, /class="prl-replay__headline">You to act — you raised to 60 units\.<\/p>/u);
    const opponent = renderAt(REVIEW_HAND_SHOWDOWN, () => 1);
    assert.match(opponent, /class="prl-replay__headline">[^<]+ to act — they [^<]+\.<\/p>/u);
  });

  it('uses phase numbers after a preflop runout and leaves other terminal states unnumbered', () => {
    const runout = {
      ...REVIEW_HAND_SHOWDOWN,
      decisions: REVIEW_HAND_SHOWDOWN.decisions.filter((decision) => decision.street === 'preflop'),
    };
    const streetHeads = (review: HandReviewResponse) =>
      [...renderAt(review, lastStep).matchAll(/class="prl-timeline__street-head">(.*?)<\/p>/gu)].map(
        ([, head]) => head?.replace(/<[^>]+>/gu, ''),
      );
    assert.deepEqual(streetHeads(runout), ['01PREFLOP', '05SHOWDOWN']);
    assert.deepEqual(streetHeads(REVIEW_HAND_FOLDED), ['01PREFLOP', 'FOLDED OUT']);
    assert.deepEqual(streetHeads(INTERRUPTED), ['01PREFLOP', 'INTERRUPTED']);
    const live = { ...REVIEW_HAND_FOLDED, hand: { ...REVIEW_HAND_FOLDED.hand, completedAt: null } };
    assert.deepEqual(streetHeads(live), ['01PREFLOP', 'IN PROGRESS']);
  });
});

describe('the rendered terminal frame', () => {
  it('prints no net rows for a hand still in progress, and says there is no result yet', () => {
    const live = { ...REVIEW_HAND_SHOWDOWN, hand: { ...REVIEW_HAND_SHOWDOWN.hand, completedAt: null } };
    const html = renderAt(live, lastStep);
    assert.equal(netRows(html), 0);
    assert.doesNotMatch(html, /class="prl-replay__result"/u);
    assert.match(html, new RegExp(NO_NET_FIGURES, 'u'));
    assert.match(html, />No result yet</u);
  });

  it('prints a net row per seat once the hand settled', () => {
    const html = renderAt(REVIEW_HAND_SHOWDOWN, lastStep);
    assert.ok(REVIEW_HAND_SHOWDOWN.seats.length > 0);
    assert.equal(netRows(html), REVIEW_HAND_SHOWDOWN.seats.length);
    assert.doesNotMatch(html, new RegExp(NO_NET_FIGURES, 'u'));
  });

  it('shows no equity tile, because nobody decided anything on it', () => {
    for (const review of [REVIEW_HAND_SHOWDOWN, INTERRUPTED]) {
      assert.doesNotMatch(renderAt(review, lastStep), /Your average share of the pot/u);
    }
  });

  it("NEGATIVE CONTROL: an opponent's decision shows the equity tile with its reason", () => {
    const html = renderAt(REVIEW_HAND_SHOWDOWN, (replay) => {
      const step = replay.steps.find(
        (candidate) => candidate.decision !== null && !candidate.isViewerDecision,
      );
      assert.ok(step !== undefined, 'the fixture has no opponent decision');
      return step.index;
    });
    assert.match(html, /Your average share of the pot/u);
    assert.match(html, /Computed for your own decisions only/u);
  });
});
