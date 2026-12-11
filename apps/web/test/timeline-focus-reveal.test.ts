/**
 * The replay timeline scrolls a keyboard-selected marker into view itself. In Safari 27 at 390px a bare
 * `focus()` left the marker hidden after four of five key presses (top -105px, or under the sticky step
 * bar), because scroll anchoring moved the page when the stage above the stacked timeline changed height.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { pageRevealDelta } from '../src/lib/replay-navigation.ts';

const source = readFileSync(
  new URL('../src/components/DecisionTimeline.tsx', import.meta.url),
  'utf8',
).replace(/\/\/.*|\/\*[\s\S]*?\*\//gu, '');

describe('a keyboard-selected timeline marker', () => {
  // Source text only: the scroll itself is held by test:keyboard's replay-timeline journey in real Chrome.
  it('is focused with preventScroll, so its own measured scroll decides where it lands (REGRESSION)', () => {
    const calls = [...source.matchAll(/\.focus\(([^)]*)\)/gu)].map((match) => match[1] ?? '');
    // A sweep of nothing is not a pass.
    assert.ok(calls.length > 0, 'DecisionTimeline no longer calls focus()');
    assert.deepEqual(
      calls.filter((args) => !/preventScroll:\s*true/u.test(args)),
      [],
      'every focus() in DecisionTimeline passes preventScroll and scrolls by pageRevealDelta instead',
    );
    assert.match(source, /pageRevealDelta\(/u);
  });

  it('scrolls up to clear the sticky band, down to the viewport foot, and not at all when visible', () => {
    // Safari 27, 390x844: the marker settled at 97-141 under a band ending at 147, and at -105 above it.
    assert.equal(pageRevealDelta({ top: 97, bottom: 141 }, 159, 844), -62);
    assert.equal(pageRevealDelta({ top: -105, bottom: -61 }, 159, 844), -264);
    assert.equal(pageRevealDelta({ top: 900, bottom: 944 }, 159, 844), 100);
    assert.equal(pageRevealDelta({ top: 446, bottom: 490 }, 159, 844), 0);
  });
});
