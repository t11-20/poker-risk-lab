/**
 * Previous and Next stopped on every bot action, where the Coach slot was an essay, so they now move
 * between the reader's own decisions and the result. The components cannot load here, so wiring is
 * held to source.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';
import { REVIEW_HAND_FOLDED, REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay, type HandReplay } from '../src/lib/hand-replay.ts';
import {
  adjacentStop,
  nearestOwnDecision,
  ownDecisionCount,
  stepCounter,
  transportStops,
} from '../src/lib/replay-steps.ts';

const read = (path: string): string => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const code = (path: string): string => read(path).replace(/\{\/\*[\s\S]*?\*\/\}|\/\*[\s\S]*?\*\//gu, '');

// hand-0042 is Y...Y.Y.Y.T: the reader's own decisions (Y), bot actions (.) and the result frame (T).
const showdown = buildHandReplay(REVIEW_HAND_SHOWDOWN);
const pattern = (replay: HandReplay): string =>
  replay.steps.map((step) => (step.decision === null ? 'T' : step.isViewerDecision ? 'Y' : '.')).join('');
/** The same hand watched by somebody who made no decision in it. */
const spectated: HandReplay = {
  ...showdown,
  steps: showdown.steps.map((step) => ({ ...step, isViewerDecision: false })),
};

describe('the transport stops on the reader’s own decisions and the result', () => {
  it('reads the fixtures it expects, so this cannot pass over nothing', () => {
    assert.equal(pattern(showdown), 'Y...Y.Y.Y.T');
    assert.equal(pattern(buildHandReplay(REVIEW_HAND_FOLDED)), 'Y..T');
  });

  it('lists the own decisions and the result frame, in order', () => {
    assert.deepEqual(transportStops(showdown), [0, 4, 6, 8, 10]);
    assert.equal(ownDecisionCount(showdown), 4);
  });

  it('jumps over bot actions in both directions, and stops at each end', () => {
    assert.equal(adjacentStop(showdown, 0, 1), 4);
    assert.equal(adjacentStop(showdown, 4, -1), 0);
    assert.equal(adjacentStop(showdown, 8, 1), 10, 'the result stays reachable after the last decision');
    assert.equal(adjacentStop(showdown, 10, 1), null);
    assert.equal(adjacentStop(showdown, 0, -1), null);
  });

  it('moves to the nearest stop from a bot step reached on the timeline', () => {
    assert.equal(adjacentStop(showdown, 2, 1), 4);
    assert.equal(adjacentStop(showdown, 2, -1), 0);
    assert.equal(adjacentStop(showdown, 9, 1), 10);
  });

  it('stops on every step when the reader made no decision, so nothing is skipped', () => {
    assert.deepEqual(
      transportStops(spectated),
      showdown.steps.map((step) => step.index),
    );
    assert.equal(adjacentStop(spectated, 2, 1), 3);
    assert.equal(ownDecisionCount(spectated), 0);
  });

  it('leaves bot actions before the reader’s first decision to the timeline', () => {
    const botsFirst: HandReplay = {
      ...showdown,
      steps: showdown.steps.map((step) => (step.index === 0 ? { ...step, isViewerDecision: false } : step)),
    };
    assert.equal(pattern(botsFirst), '....Y.Y.Y.T');
    // Previous is disabled on the opening decision on purpose; Home on the timeline reaches step 1.
    assert.equal(adjacentStop(botsFirst, 4, -1), null);
    assert.equal(adjacentStop(botsFirst, 0, 1), 4);
  });

  it('finds the reader’s nearest own decision for a bot step, forwards first', () => {
    assert.deepEqual(nearestOwnDecision(showdown, 1), { index: 4, forward: true });
    assert.deepEqual(nearestOwnDecision(showdown, 9), { index: 8, forward: false });
    assert.equal(nearestOwnDecision(spectated, 3), null);
  });
});

describe('the counter names whose step it is', () => {
  it('counts the reader’s decisions among their own, and any other action among all of them', () => {
    assert.deepEqual(stepCounter(showdown.steps[0] as never, showdown), {
      label: 'Your decision',
      value: '1 / 4',
    });
    assert.deepEqual(stepCounter(showdown.steps[6] as never, showdown), {
      label: 'Your decision',
      value: '3 / 4',
    });
    assert.deepEqual(stepCounter(showdown.steps[1] as never, showdown), { label: 'Action', value: '2 / 10' });
  });
});

describe('the page and the replay', () => {
  const page = code('app/review/[handId]/page.tsx');
  const replay = code('components/HandReplay.tsx');

  it('summarises the reader’s decisions out of every action', () => {
    assert.match(page, /<span className="prl-label">Your decisions<\/span>/u);
    assert.match(page, /\{String\(ownDecisionCount\(replay\)\)\}/u);
    assert.match(page, /pluralise\(decisionCount\(replay\), 'action'\)/u);
    assert.doesNotMatch(page, /<span className="prl-label">Decisions<\/span>/u);
  });

  it('colours the summary’s result by its sign, as the hand list does', () => {
    assert.match(page, /<span className="prl-review-net__value">\{formatSignedUnits\(net\)\}<\/span>/u);
  });

  it('wires Previous and Next to the stops, with the names J6.5 finds', () => {
    assert.match(replay, /const previousStop = adjacentStop\(replay, step\.index, -1\);/u);
    assert.match(replay, /const nextStop = adjacentStop\(replay, step\.index, 1\);/u);
    assert.match(replay, /disabled=\{previousStop === null\}/u);
    assert.match(replay, /disabled=\{nextStop === null\}/u);
    assert.match(replay, /words="Previous decision"/u);
    assert.match(replay, /words="Next decision"/u);
    assert.match(replay, /setStepIndex\(previousStop\);/u);
    assert.match(replay, /setStepIndex\(nextStop\);/u);
  });

  it('gives a bot step one line and a button to the reader’s nearest decision', () => {
    const at = replay.indexOf('title="Analysis is only for your own decisions"');
    assert.ok(at >= 0, 'the not-analysed panel moved; point this test at it');
    const panel = replay.slice(at);
    assert.match(panel, /'Next of your decisions'/u);
    assert.match(panel, /'Previous of your decisions'/u);
    // The reasoning stays, behind a disclosure, rather than three paragraphs on 6 of 10 steps.
    assert.match(panel, /<details className="prl-disclose">/u);
    assert.match(replay, /pressed\.current = 'jump';/u);
  });

  it('describes Previous and Next as the stepper behaves when the reader made no decision', () => {
    assert.match(replay, /ownDecisionCount\(replay\) > 0\s*\?\s*'Previous and Next move between your own/u);
    assert.match(replay, /'The replay opens on the first action\.'/u);
  });

  it('keeps the key list in the description but hides it on a touch screen', () => {
    assert.match(replay, /<p className="prl-note prl-replay__instructions" id=\{instructionsId\}>/u);
    assert.match(replay, /<span className="prl-timeline__keys">\s*On the timeline, use the left and right/u);
    const touch = withMedia(
      read('styles/review.css').replace(/\/\*[\s\S]*?\*\//gu, ''),
      '(hover: none) and (pointer: coarse)',
    );
    const keys = declarationsOf(touch, '.prl-timeline__keys');
    assert.equal(keys.get('position'), 'absolute');
    assert.equal(keys.get('clip-path'), 'inset(50%)');
    assert.equal(keys.get('display'), undefined, 'display: none would drop it from aria-describedby');
  });

  it('lets the Ending chip keep its own width', () => {
    const css = withMedia(read('styles/review.css').replace(/\/\*[\s\S]*?\*\//gu, ''));
    assert.equal(declarationsOf(css, '.prl-review-summary > li').get('justify-items'), 'start');
  });
});
