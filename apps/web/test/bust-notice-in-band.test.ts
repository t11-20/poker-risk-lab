/**
 * A reader who busts is told so in the decision band, not only in the card a screen above (at
 * 390x844 that card was at y -1,203 at the moment of a bust), and can reset there. The band's reset is
 * rendered as a server render would; the band's own ordering is read from `TableStage.tsx`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactElement } from 'react';
import { ruleValue } from '../../../packages/ui/test/support/css-math.ts';
import type { ResetState, TableReset } from '../src/components/UnitsReset.tsx';
import { type BustEpisode, nextBustEpisode, showsBustNotice } from '../src/lib/deal-next.ts';
import { importPage, markup } from './page-render.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');

const { UnitsReset, UnitsResetView } = await importPage<{
  UnitsReset: (props: { table?: TableReset }) => ReactElement | null;
  UnitsResetView: (props: {
    table: TableReset | undefined;
    reset: ResetState;
    onReset: () => void;
  }) => ReactElement | null;
}>('../src/components/UnitsReset.tsx');

const OUT = 'You are out of units';
const AFTER = 'Practice units';
const BUTTON = /<button[^>]*>Reset my units to the starting amount<\/button>/u;

const atTable = (outOfUnits: boolean): string => markup(createElement(UnitsReset, { table: { outOfUnits } }));
const viewAtTable = (outOfUnits: boolean, reset: ResetState): string =>
  markup(createElement(UnitsResetView, { table: { outOfUnits }, reset, onReset: () => undefined }));

/** The title cell: what is shown, and what is laid out hidden beside it. */
function titles(html: string): { readonly shown: string[]; readonly hidden: string[] } {
  const cell = /<p class="prl-callout__title"><span class="prl-play__steady">([\s\S]*?)<\/span><\/p>/u.exec(
    html,
  );
  assert.ok(cell, 'the callout title must be one steady cell');
  const spans = [...(cell[1] ?? '').matchAll(/<span( aria-hidden="true")?>([^<]*)<\/span>/gu)];
  return {
    shown: spans.filter((m) => m[1] === undefined).map((m) => m[2] ?? ''),
    hidden: spans.filter((m) => m[1] !== undefined).map((m) => m[2] ?? ''),
  };
}

describe('who is told they are out of units', () => {
  it('a reader between hands, and one dealt out of a hand another member dealt', () => {
    assert.equal(showsBustNotice({ outOfUnits: true, betweenHands: true, viewerSeat: 0 }), true);
    assert.equal(showsBustNotice({ outOfUnits: true, betweenHands: false, viewerSeat: null }), true);
  });

  it('never an all-in reader still in the hand, nor one with units', () => {
    assert.equal(showsBustNotice({ outOfUnits: true, betweenHands: false, viewerSeat: 2 }), false);
    assert.equal(showsBustNotice({ outOfUnits: false, betweenHands: true, viewerSeat: null }), false);
  });
});

describe('the band’s reset callout, rendered', () => {
  it('warns a busted reader and puts the shared reset button inside the warning', () => {
    const html = atTable(true);
    assert.match(html, /^<div class="prl-callout prl-callout--warning" role="note">/u);
    assert.deepEqual(titles(html), { shown: [OUT], hidden: [AFTER] });
    assert.match(html, BUTTON);
  });

  it('draws nothing for a reader with units who has not reset', () => {
    assert.equal(atTable(false), '');
  });

  it('after a reset the restack clears, says so as a note with the table’s own receipt', () => {
    const html = viewAtTable(false, { state: 'done', units: 1000 });
    assert.match(html, /^<div class="prl-callout prl-callout--note" role="note">/u);
    assert.deepEqual(titles(html), { shown: [AFTER], hidden: [OUT] });
    assert.match(html, /<p class="prl-note" role="status">Done\. You are back to 1,000 units\.<\/p>/u);
    assert.doesNotMatch(html, /every figure on this page|Back to your table/u);
    assert.match(html, BUTTON, 'the focused button stays where it was');
  });

  it('keeps the busy button mounted when the restack lands before the receipt', () => {
    const html = viewAtTable(false, { state: 'working' });
    assert.match(html, /<button[^>]*aria-disabled="true"[^>]*>Resetting…<\/button>/u);
  });

  it('keeps /record’s own receipt and its way back to the table', () => {
    const html = markup(
      createElement(UnitsResetView, {
        table: undefined,
        reset: { state: 'done', units: 1000 },
        onReset: () => undefined,
      }),
    );
    assert.doesNotMatch(html, /prl-callout/u);
    assert.match(html, /Done\. You are back to 1,000 units\. Your hand history and counts are unchanged\./u);
    assert.match(html, />Back to your table<\/a>/u);
  });
});

describe('the band’s reset is not a new live region', () => {
  const roles = (html: string): string[] =>
    [...html.matchAll(/\s(role|aria-live)="([^"]+)"/gu)].map(([, name, value]) => `${name}=${value}`);

  it('holds only the note and /record’s own polite status line, empty at mount', () => {
    const table = atTable(true);
    assert.deepEqual(roles(table), ['role=note', 'role=status']);
    assert.match(table, /<p class="prl-note" role="status"><\/p>/u);
    // The status line is the one /record has always mounted; the table adds no other.
    assert.deepEqual(roles(markup(createElement(UnitsReset, {}))), ['role=status']);
  });
});

describe('nothing above the focused reset button changes height when the reset lands', () => {
  it('lays both titles out in one cell, the inactive one hidden', () => {
    for (const html of [atTable(true), viewAtTable(false, { state: 'done', units: 1000 })]) {
      const { shown, hidden } = titles(html);
      assert.deepEqual([...shown, ...hidden].sort(), [OUT, AFTER].sort());
    }
    const css = read('styles', 'play.css').replace(/\/\*[\s\S]*?\*\//gu, '');
    assert.equal(ruleValue(css, '.prl-play__steady', 'display'), 'grid');
    assert.equal(ruleValue(css, '.prl-play__steady > *', 'grid-area'), '1 / 1');
    assert.equal(ruleValue(css, '.prl-play__steady > [aria-hidden="true"]', 'visibility'), 'hidden');
  });

  it('keeps the reset above the Deal button that a restack adds', () => {
    const stage = read('components', 'TableStage.tsx');
    const band = /function DecisionBand\([\s\S]*?\n\}\n/u.exec(stage)?.[0] ?? '';
    assert.ok(band.includes('className="prl-play__decision"'), 'DecisionBand was not found');
    assert.match(band, /\{props\.notice\}\s*<DecisionControls\b/u);
  });
});

describe('one bust episode is one mounted reset', () => {
  const step = (
    prev: BustEpisode | null,
    handId: string | null,
    busted: boolean,
    roomId = 'room',
  ): BustEpisode => nextBustEpisode(prev, { roomId, handId, busted });

  it('survives a hand another member deals while the reader is out, and the restack that clears it', () => {
    const busted = step(null, 'h1', true);
    const dealtOut = step(busted, 'h2', true);
    assert.equal(dealtOut.serial, busted.serial, 'a deal by another member must not remount the reset');
    const restacked = step(dealtOut, 'h2', false);
    assert.equal(restacked.serial, busted.serial, 'the restack must not drop the receipt or the focus');
    assert.equal(restacked.bustSeen, true);
  });

  it('ends at the first hand after the bust has cleared, so the receipt does not carry into it', () => {
    const restacked = step(step(null, null, true), null, false);
    const next = step(restacked, 'h3', false);
    assert.notEqual(next.serial, restacked.serial);
    assert.equal(next.bustSeen, false);
  });

  it('starts afresh at a later bust and at another room', () => {
    const playing = step(step(null, 'h1', true), 'h4', false);
    assert.notEqual(step(playing, 'h4', true).serial, playing.serial);
    assert.notEqual(step(playing, 'h4', false, 'other').serial, playing.serial);
  });

  it('is what keys the band’s reset; nothing without a DOM can observe a key, so it is read from source', () => {
    const live = read('app', 'play', 'LiveTable.tsx');
    assert.match(
      live,
      /const bandNotice = \(\s*<>\s*<UnitsReset key=\{episode\.serial\} table=\{\{ outOfUnits: showBust, \.\.\.lostMatch \}\} \/>/u,
    );
    assert.match(live, /decisionNotice=\{bandNotice\}/u);
    assert.match(
      live,
      /const episode = useBustEpisode\(\{\s*roomId: table\.room\?\.id \?\? null,\s*handId: table\.view\?\.handId \?\? null,\s*busted: showBust,\s*\}\);/u,
    );
    // Without storing the step, each render steps from the first episode and the key stops moving.
    const hook = /function useBustEpisode\([^)]*\)[^{]*\{([\s\S]*?)\n\}/u.exec(live)?.[1] ?? '';
    assert.match(hook, /const \[episode, setEpisode\] = useState<BustEpisode>/u);
    assert.match(hook, /const next = nextBustEpisode\(episode, now\);/u);
    assert.match(hook, /if \(next !== episode\) setEpisode\(next\);/u);
  });

  it('returns the same episode when nothing changed, so the render-time update settles', () => {
    const episode = step(null, 'h1', false);
    assert.equal(step(episode, 'h1', false), episode);
  });
});

describe('a lost Legends match says so, beside the reset', () => {
  const lost = (ready: boolean, outOfUnits = true): string =>
    markup(
      createElement(UnitsResetView, {
        table: { outOfUnits, match: { ready, onStartNew: () => undefined } },
        reset: { state: 'idle' },
        onReset: () => undefined,
      }),
    );

  it('names the loss calmly and offers a new match no louder than the reset', () => {
    const html = lost(true);
    assert.deepEqual(titles(html).shown, ['You lost the match']);
    assert.doesNotMatch(html, /prl-callout--warning/u, 'a lost match is a note, not a warning');
    assert.match(html, BUTTON);
    const newMatch = /<button[^>]*class="([^"]*)"[^>]*>Start a new match<\/button>/u.exec(html);
    assert.ok(newMatch, 'a new match is offered beside the reset');
    assert.match(newMatch[1] ?? '', /prl-btn--secondary/u, 'starting again is never the primary action');
    assert.ok(html.indexOf('Reset my units') < html.indexOf('Start a new match'), 'the reset stays first');
  });

  it('offers no second press while the new match is set up, and nothing once back in units', () => {
    assert.doesNotMatch(lost(false), /Start a new match/u);
    assert.equal(lost(true, false), '');
  });

  it('keeps the plain out-of-units notice at the bot table', () => {
    assert.deepEqual(titles(atTable(true)).shown, [OUT]);
    assert.doesNotMatch(atTable(true), /Start a new match|lost the match/u);
  });

  it('is wired to the same press as the won notice, on a Legends page only', () => {
    const live = read('app', 'play', 'LiveTable.tsx');
    assert.match(
      live,
      /const lostMatch =\s*legendMatch === undefined \? \{\} : \{ match: \{ ready: live\.phase !== 'preparing', onStartNew: startFresh \} \};/u,
    );
  });
});
