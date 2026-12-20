/**
 * An SPR is classified on its raw value and printed rounded, so every printed SPR must read back inside
 * the band printed beside it. Near an edge the figure gains a place rather than moving, so a sentence and
 * a note printing one SPR print one figure. The oracle is `support/spr-figures.ts`, in exact arithmetic.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCards } from '@prl/poker-engine';
import { buildCoachReport } from '../src/coach.ts';
import { exactRange } from '../src/ranges.ts';
import { sprPlaces } from '../src/spr-band.ts';
import { commitmentThreshold, stackToPotRatio } from '../src/stacks.ts';
import {
  accepted,
  bandIndex,
  bandIndexByName,
  gapIn,
  isAccepted,
  nearEdgeRatios,
  placesOf,
  type Ratio,
  sprRatios,
} from './support/spr-figures.ts';

/** The working sentence's figure off a band edge: `ratio`, two places with trailing zeros dropped. */
function twoPlaces(value: number): string {
  return value.toFixed(2).replace(/0+$/u, '').replace(/\.$/u, '');
}

function workingFigure(explanation: string): { figure: string; band: string } {
  const match = /= ([\d.]+)\. There are ([\d.]+) pots behind, which is the "([a-z-]+)" band\./u.exec(
    explanation,
  );
  assert.ok(match !== null, explanation);
  assert.equal(match[1], match[2], 'one figure, printed twice');
  return { figure: match[1] ?? '', band: match[3] ?? '' };
}

function coachReport(ratio: Ratio) {
  return buildCoachReport({
    heroCards: parseCards('Qh Jc'),
    // The turn, because on the river no card is left for the deep-stack note's "keep improving".
    board: parseCards('6s 8s 7d 8d'),
    street: 'turn',
    opponents: [{ label: 'the caller', range: exactRange(parseCards('9c 9d')) }],
    pot: ratio.den,
    contestablePot: ratio.den,
    toCall: 0,
    heroCommittedThisStreet: 0,
    heroStack: 10_000_000,
    opponentStacks: [{ behind: ratio.num, committedThisStreet: 0 }],
    bigBlind: 10,
  });
}

describe('the printed SPR reads back inside its own band', () => {
  it('examples: one place away from an edge, more only where one place would read in the next band', () => {
    assert.equal(sprPlaces(0.999, 1), 3);
    assert.equal(sprPlaces(24 / 25, 1), 2);
    assert.equal(sprPlaces(2.97, 1), 2);
    assert.equal(sprPlaces(13.04, 1), 2);
    assert.equal(sprPlaces(12.96, 1), 1, '13 itself is high, so 12.96 keeps its plain rounding');
    assert.equal(sprPlaces(2.47, 1), 1);
    assert.equal(sprPlaces(0.999, 2), 3);
    assert.equal(sprPlaces(2.47, 2), 2);
    assert.equal(workingFigure(stackToPotRatio(24, 25).explanation).figure, '0.96');
    assert.equal(workingFigure(stackToPotRatio(999, 1000).explanation).figure, '0.999');
    assert.equal(workingFigure(stackToPotRatio(1304, 100).explanation).figure, '13.04');
    assert.equal(workingFigure(stackToPotRatio(247, 100).explanation).figure, '2.47');
  });

  it('proved (exhaustive over stacks 0..600 into pots 1..300, 1e-4 steps within 0.1 of 1, 3, 6, 10, 13, and k/100 to 20): the working sentence prints an accepted figure, unchanged off the edges', () => {
    let cases = 0;
    let nearEdge = 0;
    for (const ratio of sprRatios()) {
      const result = stackToPotRatio(ratio.num, ratio.den);
      const { figure, band } = workingFigure(result.explanation);
      assert.equal(
        bandIndexByName(band),
        bandIndex(BigInt(ratio.num), BigInt(ratio.den)),
        `${ratio.num}/${ratio.den}`,
      );
      const ok = accepted(ratio, 2);
      assert.ok(isAccepted(figure, ok), `${ratio.num}/${ratio.den} prints as ${figure} in "${band}"`);
      if (ok.nearEdge) nearEdge += 1;
      else assert.equal(figure, twoPlaces(result.spr), `${ratio.num}/${ratio.den} changed off an edge`);
      cases += 1;
    }
    assert.equal(cases, 180_300 + 10_005 + 2001);
    // Ratios whose two-place rounding can read across 1, 3, 6 or 13: 302 here.
    assert.ok(nearEdge >= 300, `only ${nearEdge} ratios reached a band edge`);
  });

  it('proved (exhaustive over effective stacks 0..5000 into pots of 100 and 1000): the landmark after a pot-sized bet agrees with its figure', () => {
    let below = 0;
    let above = 0;
    let reached = 0;
    const atMostOne = (n: bigint, d: bigint) => (n <= d ? 0 : 1);
    for (const pot of [100, 1000]) {
      for (let stack = 0; stack <= 5000; stack += 1) {
        const { note } = commitmentThreshold({ effectiveStack: stack, pot });
        if (stack <= pot) {
          assert.match(note, /the SPR behind is 0\./u);
          continue;
        }
        const match = /an SPR of ([\d.]+)\. That is (1 or below|above 1),/u.exec(note);
        assert.ok(match !== null, note);
        const ratio = { num: stack - pot, den: 3 * pot };
        const claim = match[2] === 'above 1' ? 1 : 0;
        assert.equal(
          atMostOne(BigInt(ratio.num), BigInt(ratio.den)),
          claim,
          `${stack} into ${pot}: "${match[2]}"`,
        );
        const ok = accepted(ratio, 2, atMostOne);
        assert.ok(isAccepted(match[1] ?? '', ok), `${stack} into ${pot} prints ${match[1]}, "${match[2]}"`);
        if (ok.nearEdge) reached += 1;
        else assert.equal(match[1], twoPlaces(ratio.num / ratio.den), `${stack} into ${pot} changed`);
        if (claim === 1) above += 1;
        else below += 1;
      }
    }
    assert.ok(below >= 1000 && above >= 1000, `${below} at or below 1, ${above} above`);
    // 401 into 100 leaves 1.0033 behind, which two places print as 1 beside "above 1": 16 such stacks.
    assert.ok(reached >= 16, `only ${reached} stacks reached the landmark edge`);
  });

  it('proved (exhaustive over k/100 for k = 1..2000 and 1e-4 steps within 0.1 of 1, 3, 6, 10, 13): the Coach note and the working sentence print one figure near an edge, and agree to a place off it', () => {
    const counts = { shallow: 0, deep: 0, nearEdge: 0, identical: 0 };
    const ratios = [
      ...Array.from({ length: 2000 }, (_, k) => ({ num: k + 1, den: 100 })),
      ...nearEdgeRatios(),
    ];
    for (const ratio of ratios) {
      const report = coachReport(ratio);
      const raw = report.stackContext.spr;
      assert.equal(raw, ratio.num / ratio.den);
      const notes = report.teachingNotes
        .map((note) => /^At an SPR of ([\d.]+) (the stacks are shallow|there is a lot of money)/u.exec(note))
        .filter((match) => match !== null);
      assert.equal(
        notes.length,
        raw < 3 || raw > 10 ? 1 : 0,
        `SPR ${raw}: ${report.teachingNotes.join(' | ')}`,
      );
      const note = notes[0];
      if (note === undefined) continue;
      const printed = note[1] ?? '';
      if (note[2] === 'the stacks are shallow') {
        assert.ok(raw < 3, `SPR ${raw} is called shallow`);
        counts.shallow += 1;
      } else {
        assert.ok(raw > 10, `SPR ${raw} is called deep`);
        counts.deep += 1;
      }
      const ok = accepted(ratio, 1);
      assert.ok(isAccepted(printed, ok), `SPR ${raw}: the note prints ${printed}`);
      const sentence = workingFigure(report.stackContext.explanation).figure;
      if (ok.nearEdge || placesOf(sentence, 2) > 2) {
        counts.nearEdge += 1;
        assert.equal(printed, sentence, `SPR ${raw}: the note says ${printed}, the sentence ${sentence}`);
        counts.identical += 1;
      } else {
        assert.equal(printed, raw.toFixed(1), `SPR ${raw}: the note changed off an edge`);
        assert.ok(
          gapIn(printed, sentence, 2) <= 5n,
          `SPR ${raw}: note ${printed} is not ${sentence} to a place`,
        );
      }
    }
    assert.deepEqual(
      { shallow: counts.shallow, deep: counts.deep },
      { shallow: 299 + 2001 + 1000, deep: 1000 + 1000 + 2001 },
      'under 3: k = 1..299, every step about 1, the lower half about 3; over 10: k = 1001..2000 and the steps above 10',
    );
    assert.ok(counts.nearEdge >= 300, `only ${counts.nearEdge} notes reached a band edge`);
  });
});

it('on the river the deep-stack note does not promise a card that can improve a hand', () => {
  const deep = (street: 'turn' | 'river', board: string) =>
    buildCoachReport({
      heroCards: parseCards('Qh Jc'),
      board: parseCards(board),
      street,
      opponents: [{ label: 'the caller', range: exactRange(parseCards('9c 9d')) }],
      pot: 100,
      contestablePot: 100,
      toCall: 0,
      heroCommittedThisStreet: 0,
      heroStack: 10_000_000,
      opponentStacks: [{ behind: 2_000, committedThisStreet: 0 }],
      bigBlind: 10,
    }).teachingNotes.join(' ');
  assert.match(deep('turn', '6s 8s 7d 8d'), /keep improving/u, 'the control: the note is there on the turn');
  assert.doesNotMatch(deep('river', '6s 8s 7d 8d 5h'), /keep improving/u);
});
