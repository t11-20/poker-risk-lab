import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCards } from '@prl/poker-engine';
import { buildCoachReport } from '../src/coach.ts';
import { exactRange } from '../src/ranges.ts';
import { sprBandFor } from '../src/spr-band.ts';

function shallowNote(stack: number, pot: number): string | undefined {
  const report = buildCoachReport({
    heroCards: parseCards('Qh Jc'),
    board: parseCards('6s 8s 7d 8d 5h'),
    street: 'river',
    opponents: [{ label: 'the caller', range: exactRange(parseCards('9c 9d')) }],
    pot,
    contestablePot: pot,
    toCall: 0,
    heroCommittedThisStreet: 0,
    heroStack: 10_000_000,
    opponentStacks: [{ behind: stack, committedThisStreet: 0 }],
    bigBlind: 10,
  });
  assert.equal(report.stackContext.spr, stack / pot);
  return report.teachingNotes.find((note) => /^At an SPR of [\d.]+ the stacks are shallow/u.test(note));
}

const COMMITS_NOW = 'one more bet commits them';
const LESS_BEHIND = 'a called pot-sized bet leaves less behind than the pot will then hold';

describe('the Coach low-SPR note agrees with the arithmetic of its own band', () => {
  it('example: 250 into 100 leaves 150 behind a pot of 300 after a called pot-sized bet', () => {
    const note = shallowNote(250, 100) ?? '';
    assert.ok(note.includes(LESS_BEHIND), note);
    assert.ok(!note.includes(COMMITS_NOW), note);
  });

  it('proved (exhaustive over every whole stack below three pots, into pots of 100 and 37): each band names a claim its numbers make true', () => {
    const seen = { 'very-low': 0, low: 0 };
    for (const pot of [100, 37]) {
      for (let stack = 1; stack < 3 * pot; stack += 1) {
        const band = sprBandFor(stack / pot);
        if (band !== 'very-low' && band !== 'low') continue;
        const note = shallowNote(stack, pot) ?? '';
        if (band === 'very-low') {
          assert.ok(stack < pot, `${stack} into ${pot}: a pot-sized bet does not cover the stack`);
          assert.ok(note.includes(COMMITS_NOW), `${stack} into ${pot}: ${note}`);
        } else {
          assert.ok(stack - pot < 3 * pot, `${stack} into ${pot}: more behind than the pot then holds`);
          assert.ok(
            note.includes(LESS_BEHIND) && !note.includes(COMMITS_NOW),
            `${stack} into ${pot}: ${note}`,
          );
        }
        seen[band] += 1;
      }
    }
    assert.deepEqual(seen, { 'very-low': 99 + 36, low: 200 + 74 });
  });
});
