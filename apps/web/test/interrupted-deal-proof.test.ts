/**
 * An interrupted hand's reveal is empty because its deck was never revealed, not because nothing
 * became public, so the verifier must not give it the tick and "nothing to prove" of a fold-out.
 * `CommitmentVerifier.tsx` imports `@prl/ui`, which this runner cannot load, so its wiring is read
 * from source; the decision it forwards to is tested here by behaviour.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { Card } from '@prl/poker-engine';
import { COMMITMENT_VERSION, commitToDeckOrder, revealPositions, SALT_BYTES } from '@prl/poker-engine';
import { checkDeckProof, OUTCOME_CHIP, outcomeOf, type PublicDeal } from '../src/lib/deck-proof.ts';

const CONTEXT = 'room-lab-01:43:hand-0043';
const ORDER: readonly Card[] = Array.from({ length: 52 }, (_unused, index) => index as Card);
const SALTS = Uint8Array.from({ length: 52 * SALT_BYTES }, (_unused, index) => (index * 13) % 251);
const DEAL = commitToDeckOrder(CONTEXT, ORDER, SALTS);
const ROOT = DEAL.commitment.root;

/** The reveal `abandonInterruptedHands` stores: the hand's own commitment and no cards. */
const ABANDONED_REVEAL: unknown = {
  commitment: { algorithm: 'sha256', version: COMMITMENT_VERSION, root: ROOT, context: CONTEXT },
  cards: [],
  complete: false,
};

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

/** Heads-up, closed on the flop: the page shows the flop dealt from positions 4-6. */
const FLOP: PublicDeal = {
  dealtSeats: [0, 1],
  board: [4, 5, 6] as Card[],
  shown: [],
  interrupted: true,
  buttonSeat: 0,
};

describe('the deal verifier on an interrupted hand', () => {
  it('reads the stored empty reveal as interrupted, and as nothing to prove only for a fold-out', () => {
    const check = checkDeckProof(ABANDONED_REVEAL, ROOT, CONTEXT, FLOP);
    assert.equal(check.state, 'checked', 'the abandon reveal must parse and bind, or this tests nothing');
    assert.equal(outcomeOf(check, true), 'interrupted');
    assert.equal(outcomeOf(check, false), 'nothing-to-prove');
  });

  it('gives it a chip that is neither favourable nor a tick, and is told apart from no reveal', () => {
    const chip = OUTCOME_CHIP.interrupted;
    assert.notEqual(chip.tone, 'favourable');
    assert.notEqual(chip.glyph, '✓');
    assert.equal(chip.label, 'cannot be proved');
    const others = Object.entries(OUTCOME_CHIP).filter(([outcome]) => outcome !== 'interrupted');
    for (const [outcome, other] of others) {
      assert.ok(other.glyph !== chip.glyph || other.tone !== chip.tone, `shares its chip with ${outcome}`);
    }
    assert.deepEqual(OUTCOME_CHIP['nothing-to-prove'], {
      tone: 'favourable',
      glyph: '✓',
      label: 'nothing to prove',
    });
  });

  it('never hides a proof, a failure or a foreign reveal behind the interrupted outcome', () => {
    const proved = revealPositions(DEAL.commitment, DEAL.secret, [4, 5, 6]);
    assert.equal(outcomeOf(checkDeckProof(wire(proved), ROOT, CONTEXT, FLOP), true), 'proved');

    const broken = wire(proved) as { cards: { card: number }[] };
    const first = broken.cards[0];
    if (first === undefined) throw new Error('the proved reveal has no cards');
    first.card = (first.card + 1) % 52;
    assert.equal(outcomeOf(checkDeckProof(broken, ROOT, CONTEXT, FLOP), true), 'mismatch');

    assert.equal(
      outcomeOf(checkDeckProof(ABANDONED_REVEAL, ROOT, 'room-lab-01:44:hand-0044', FLOP), true),
      'other-hand',
    );
    assert.equal(outcomeOf(checkDeckProof(null, ROOT, CONTEXT, FLOP), true), 'unreadable');
    assert.equal(outcomeOf({ state: 'pending' }, true), 'pending');
  });
});

describe('CommitmentVerifier forwards the flag to that decision', () => {
  const source = readFileSync(new URL('../src/components/CommitmentVerifier.tsx', import.meta.url), 'utf8');
  const replay = readFileSync(new URL('../src/components/HandReplay.tsx', import.meta.url), 'utf8');

  it('requires the prop, so a caller cannot leave it out', () => {
    assert.match(source, /^ {2}readonly interrupted: boolean;$/mu);
    assert.doesNotMatch(source, /interrupted\s*=\s*false/u, 'a default would make the prop optional');
  });

  it('decides the outcome from its own prop, and draws the chip and the callout from that outcome', () => {
    const calls = [...source.matchAll(/outcomeOf\(([^)]*)\)/gu)].map((match) => match[1]);
    assert.deepEqual(calls, ['check, interrupted']);
    assert.match(
      source,
      /\{ commitmentRoot, commitmentContext, reveal, serverVerification, interrupted, className \} = props;/u,
    );
    // The prop, its destructuring and the call above, and nothing that could rebind or rename it between.
    const code = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/.*$/gmu, '');
    assert.equal([...code.matchAll(/(?<!['"])\binterrupted\b(?!['"])/gu)].length, 3);
    assert.match(source, /const chip = OUTCOME_CHIP\[outcome\];/u);
    assert.match(source, /<Chip tone=\{chip\.tone\} glyph=\{chip\.glyph\}>\s*\{chip\.label\}/u);
    assert.equal([...source.matchAll(/<EmptyReveal outcome=\{outcome\} \/>/gu)].length, 1);
    assert.match(
      source,
      /if \(outcome === 'interrupted'\) \{\s*return \(\s*<Callout tone="note" title="Interrupted before/u,
    );
    // The fold-out branch takes its own outcome only, so an interrupted hand cannot reach its sentence.
    assert.deepEqual(
      [...source.matchAll(/if \(outcome === ([^)]*)\) \{/gu)].map((match) => match[1]),
      ["'nothing-to-prove'", "'interrupted'"],
    );
  });

  it('is told by the replay whether the hand was interrupted', () => {
    const passed = [...replay.matchAll(/\binterrupted=\{([^}]*)\}/gu)].map((match) => match[1]);
    assert.deepEqual(passed, ["replay.ending === 'interrupted'"]);
  });
});
