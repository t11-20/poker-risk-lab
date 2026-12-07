/**
 * Where the spot editor sends the caret after Remove and after a refused Save or Duplicate, and what
 * the refusal says. The real-Chrome half is SE1 to SE4 in `scripts/ax-assertions.mjs`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCardText } from '@prl/ui/cards';
import { blankDraft, blankOpponent, type OpponentDraft, type SpotDraft } from '../src/lib/spot.ts';
import { caretAfterRemove, handSeatFor, refusedSentence } from '../src/lib/spot-editing.ts';
import { validateDraft } from '../src/lib/spot-validate.ts';

function c(text: string): number {
  const card = parseCardText(text);
  assert.ok(card !== null, text);
  return card;
}

/** A flop spot that passes, with one seat per hand kind given. */
function table(kinds: readonly OpponentDraft['handKind'][]): SpotDraft {
  return {
    ...blankDraft(),
    name: 'Test spot',
    cards: {
      hole1: c('Ah'),
      hole2: c('Kh'),
      flop1: c('Qh'),
      flop2: c('7h'),
      flop3: c('2c'),
      turn: null,
      river: null,
    },
    potBefore: '100',
    heroBet: '0',
    opponents: kinds.map((handKind, index) => ({ ...blankOpponent(`k${index}`, index), handKind })),
  };
}

function errorsOf(draft: SpotDraft) {
  const checked = validateDraft(draft);
  assert.equal(checked.ok, false, 'the draft was meant to be refused');
  return checked.ok ? new Map() : checked.errors;
}

const NO_HAND = 'At least one opponent needs a range or cards, so there is a hand to compare against.';

describe('a refused Save or Duplicate', () => {
  it('names a table-level error outright when it is the only one', () => {
    const errors = errorsOf(table(['none', 'none']));
    assert.deepEqual([...errors.keys()], ['opponents']);
    assert.equal(refusedSentence(errors, 'save'), `Not saved. ${NO_HAND}`);
    assert.equal(refusedSentence(errors, 'copy'), `Not copied. ${NO_HAND}`);
  });

  it('points at the marked fields when the table-level error is not alone', () => {
    const errors = errorsOf({ ...table(['none', 'none']), potBefore: '' });
    assert.ok(errors.has('opponents') && errors.size === 2, [...errors.keys()].join(', '));
    assert.equal(refusedSentence(errors, 'save'), 'Not saved. Fix the 2 marked fields first.');
    assert.equal(refusedSentence(errors, 'copy'), 'Fix the marked fields before making a copy.');
  });

  it('points at the one marked field when the only error is a field', () => {
    const errors = errorsOf({ ...table(['range']), potBefore: '' });
    assert.equal(errors.has('opponents'), false);
    assert.equal(refusedSentence(errors, 'save'), 'Not saved. Fix the marked field first.');
    assert.equal(refusedSentence(errors, 'copy'), 'Fix the marked fields before making a copy.');
  });
});

describe('the hand choice a table-level error focuses', () => {
  it('is the first seat with no hand, which is neither the first seat nor the last', () => {
    assert.equal(handSeatFor(table(['range', 'none', 'none'])), 'k1');
    assert.equal(handSeatFor(table(['cards', 'range', 'none', 'range'])), 'k2');
  });

  it("is the first seat's when every seat has a hand, and none without seats", () => {
    assert.equal(handSeatFor(table(['range', 'cards'])), 'k0');
    assert.equal(handSeatFor({ ...table([]), opponents: [] }), null);
  });
});

describe('the caret after Remove', () => {
  const five = table(['range', 'range', 'range', 'range', 'range']);

  it("lands on the previous seat's Remove", () => {
    assert.equal(caretAfterRemove(five, 'k4'), 'k3');
    assert.equal(caretAfterRemove(five, 'k2'), 'k1');
  });

  it('lands on Add opponent when no seat comes before, or the one left loses its Remove', () => {
    assert.equal(caretAfterRemove(five, 'k0'), null);
    assert.equal(caretAfterRemove(table(['range', 'range']), 'k1'), null);
    assert.equal(caretAfterRemove(five, 'gone'), null);
  });
});
