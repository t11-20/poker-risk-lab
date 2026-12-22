/**
 * On a short window the follow keeps the buttons and the felt's board went under the header (1366x650),
 * and at 844x390 the band showed neither cards nor board. Where that can happen the bar draws the glance,
 * and the turn's last 30 seconds are said once, with what the server will do.
 * `scripts/keyboard-audit.mjs --journey turn-in-view` measures the same rule in Chrome.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { atRuleBodies, ruleValue } from '../../../packages/ui/test/support/css-math.ts';
import { TURN_WARNING_MS, turnWarningDelay, turnWarningText } from '../src/lib/turn-warning.ts';

const css = readFileSync(new URL('../src/styles/play.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);
const SHORT = '@media (width < 56.25em), (height < 50em)';

describe('a window the felt can leave draws the cards in the bar', () => {
  it('shows the glance under 800px tall and under 900px wide', () => {
    assert.equal(ruleValue(atRuleBodies(css, SHORT), '.prl-play .prl-hand-glance', 'display'), 'flex');
  });

  it('draws the cards and the clock once in the band, so the plate drops its copies there', () => {
    const body = atRuleBodies(css, SHORT);
    assert.equal(ruleValue(body, '.prl-play__hud > .prl-card-row', 'display'), 'none');
    assert.equal(ruleValue(body, '.prl-play__hud-clock', 'display'), 'none');
  });

  it('NEGATIVE CONTROL: main hid the glance at every width from 46rem of column', () => {
    assert.throws(() => atRuleBodies('.prl-play .prl-hand-glance { display: none; }', SHORT));
  });
});

describe('the turn clock warns once, at 30 seconds', () => {
  const clock = (remainingMs: number) => ({
    deadlineMs: 1_000_000 + remainingMs,
    serverTimeMs: 1_000_000,
    budgetSeconds: 240,
  });

  it('waits until 30 seconds are left', () => {
    assert.equal(turnWarningDelay(clock(240_000)), 240_000 - TURN_WARNING_MS);
  });

  it('does not warn a turn that starts with 30 seconds or less, so the sentence is never wrong', () => {
    assert.equal(turnWarningDelay(clock(TURN_WARNING_MS)), null);
    assert.equal(turnWarningDelay(clock(12_000)), null);
    assert.equal(turnWarningDelay(null), null);
    assert.equal(turnWarningDelay(clock(Number.NaN)), null);
  });

  it('says what the server does: a check when it is free, else a fold', () => {
    assert.equal(turnWarningText(true), '30 seconds left. If time runs out, you check.');
    assert.equal(turnWarningText(false), '30 seconds left. If time runs out, you fold.');
  });

  it('matches the engine it describes', () => {
    const engine = readFileSync(
      new URL('../../../packages/poker-engine/src/machine.ts', import.meta.url),
      'utf8',
    );
    assert.match(engine, /return toCall === 0 \? \{ type: 'check' \} : \{ type: 'fold' \};/u);
  });
});
