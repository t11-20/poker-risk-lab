/**
 * A reader who busts is told so in the decision band, not only in the card a screen above (at
 * 390x844 that card was at y -1,203 at the moment of a bust). Both components import `@prl/ui`, which
 * this runner cannot load, so the wiring is read from source and each predicate is run against the
 * text it replaced, where it must fail.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { showsBustNotice } from '../src/lib/deal-next.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');

const handed = (source: string): boolean =>
  /showsBustNotice\(\{\s*outOfUnits: live\.outOfUnits,\s*betweenHands: table\.betweenHands,/u.test(source) &&
  /const decisionNotice = \(\s*<UnitsReset\b[^>]*table=\{\{ outOfUnits: showBust \}\}/u.test(source) &&
  /decisionNotice=\{decisionNotice\}/u.test(source);

const rendered = (source: string): boolean => {
  const band = /function DecisionBand\([\s\S]*?\n\}\n/u.exec(source)?.[0] ?? '';
  return band.includes('className="prl-play__decision"') && band.includes('{props.notice}');
};

function bandNotice(source: string): string {
  return /<Callout[\s\S]*?You are out of units[\s\S]*?<\/Callout>/u.exec(source)?.[0] ?? '';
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

describe('the out-of-units notice is where the reader is looking', () => {
  it('is handed to the decision band when the reader is out of units', () => {
    assert.ok(handed(read('app', 'play', 'LiveTable.tsx')), 'LiveTable does not hand the band the notice');
  });

  it('is rendered by the band', () => {
    assert.ok(rendered(read('components', 'TableStage.tsx')), 'DecisionBand does not render its notice');
  });

  it('keeps the reset above the Deal button that a restack adds', () => {
    const stage = read('components', 'TableStage.tsx');
    assert.match(stage, /\{props\.notice\}\s*<DecisionControls\b/u);
  });

  it('reserves the hidden connection hint’s height for the restack frame', () => {
    const live = read('app', 'play', 'LiveTable.tsx');
    const css = read('styles', 'play.css');
    assert.match(live, /aria-hidden=\{hintHidden \|\| undefined\}>\s*\{hintHidden \? reservedHint : hint\}/u);
    assert.match(css, /\.prl-play__connection-hint\[aria-hidden="true"\] \{\s*visibility: hidden;/u);
  });

  it('says the reader is out and puts the shared reset button inside the warning', () => {
    const reset = read('app', 'record', 'UnitsReset.tsx');
    const words = bandNotice(reset);
    assert.ok(words, 'the out-of-units warning must be part of the shared reset');
    assert.match(words, /\{controls\}/u);
    assert.match(reset, /Reset my units to the starting amount/u);
  });

  it('is not a live region: the bust was narrated as it happened, and an alert would say it twice', () => {
    const words = bandNotice(read('app', 'record', 'UnitsReset.tsx'));
    assert.ok(words.length > 0, 'the band notice was not found; the sweep is over nothing');
    assert.doesNotMatch(words, /role=|aria-live/u);
  });

  it('lets the shared reset finish when a restack frame clears the bust', () => {
    const live = read('app', 'play', 'LiveTable.tsx');
    const reset = read('app', 'record', 'UnitsReset.tsx');
    assert.ok(handed(live), 'the decision band must keep the control mounted across the restack frame');
    assert.match(reset, /if \(table\?\.outOfUnits === false && reset\.state === 'idle'\) return null;/u);
  });

  it('NEGATIVE CONTROLS: the predicates fail the code before, which showed it in the card only', () => {
    const oldStage = `function DecisionBand(props: DecisionBandProps): ReactElement {
  return (
    <div className="prl-play__decision">
      {autoActed === null ? null : <Callout tone="warning" title="The clock ran out">{autoActed}</Callout>}
    </div>
  );
}
`;
    assert.equal(rendered(oldStage), false);
    const oldLive = `        decisionRef={decisionRef}
        idleMessage={IDLE_TABLE_MESSAGE}`;
    assert.equal(handed(oldLive), false);
    assert.equal(bandNotice(oldLive), '');
  });
});
