import assert from 'node:assert/strict';
import { it } from 'node:test';
import { buildComparisonDecisions } from '../apps/api/src/review/build-review.ts';
import { HAND_COMPARISON_FIXTURE } from '../apps/web/src/fixtures/legends.ts';
import { cardToString, parseCards } from '../packages/poker-engine/src/index.ts';
import { demoOpponentRange, demoStoredHand, namedDemoRange } from './legends-demo-hand.mjs';

const demo = demoStoredHand();

it('keeps every demo opponent combo disjoint from the learner and that street’s board', () => {
  const { hand, seats } = demo;
  const hero = parseCards(seats.find((seat) => !seat.is_bot).hole_cards.join(' '));

  for (const [street, boardLength] of [
    ['preflop', 0],
    ['flop', 3],
    ['turn', 4],
  ]) {
    const board = parseCards(hand.board.slice(0, boardLength).join(' '));
    const { combos } = demoOpponentRange(street, hero, board);
    assert.ok(combos.length > 0, `${street}: empty opponent range`);
    const dead = new Set([...hero, ...board]);
    const blocked = combos.filter((cards) => cards.some((card) => dead.has(card)));
    assert.deepEqual(
      blocked.map((combo) => combo.map(cardToString).join(' ')),
      [],
      `${street}: opponent combinations contain known cards`,
    );
  }
});

it('rejects an empty named category even if the rest of its range has combinations', () => {
  assert.throws(
    () =>
      namedDemoRange(
        [parseCards('7c 7d')],
        { pairs: () => true, gutshots: () => false },
        'the top 35% of hands',
      ),
    /demo range category "gutshots" is empty/u,
  );
});

const replay = await buildComparisonDecisions({
  ...demo,
  viewerUserId: demo.seats[0].user_id,
  budgetMs: 0,
  maxAnalysedDecisions: 0,
  analyse: () => assert.fail('the authored reasoning checks only need the replayed views'),
});
assert.ok(replay, 'the demo rows could not be replayed');

function reasoningAt(sequence) {
  const decision = HAND_COMPARISON_FIXTURE.decisions.find((entry) => entry.sequence === sequence);
  const view = replay.decisions.find((entry) => entry.sequence === sequence)?.view;
  assert.ok(decision?.modelReasoning && view, `missing authored reasoning or replay at decision ${sequence}`);
  assert.equal(decision.potBefore, view.potTotal, `decision ${sequence}: pot before acting`);
  assert.equal(decision.toCall, view.amountToCall, `decision ${sequence}: amount to call`);
  return { reasoning: decision.modelReasoning, view };
}

it('checks both authored prices against the replayed call decisions', () => {
  const price = /\b(\d+)(?: units to call)? into (\d+) (?:needs|is) (\d+(?:\.\d+)?)% to break even/u;
  for (const sequence of [2, 5]) {
    const { reasoning, view } = reasoningAt(sequence);
    const { potTotal, amountToCall } = view;
    const breakEven = Number(((100 * amountToCall) / (potTotal + amountToCall)).toFixed(1));
    const priceNote = reasoning.whatChangedIt.find((note) => note.startsWith('Price:'));
    assert.ok(priceNote, `decision ${sequence}: missing price note`);
    for (const text of [reasoning.modelPreference, priceNote]) {
      const numbers = price.exec(text);
      assert.ok(numbers, `decision ${sequence}: missing the call, pot or break-even figure in "${text}"`);
      assert.deepEqual(
        numbers.slice(1).map(Number),
        [amountToCall, potTotal, breakEven],
        `decision ${sequence}: stated call price, pot and break-even percentage`,
      );
    }
  }
});

it('checks the authored stack depths and stack-to-pot figures against the replay', () => {
  const preflop = reasoningAt(2);
  assert.ok(preflop.reasoning.whatChangedIt.some((note) => note.includes('twenty big blinds each')));
  assert.deepEqual(
    preflop.view.seats.map((seat) => (seat.stack + seat.committedTotal) / preflop.view.config.bigBlind),
    [20, 20],
    'preflop: stated starting stacks in big blinds',
  );

  const flop = reasoningAt(3);
  const flopRatio = Math.min(...flop.view.seats.map((seat) => seat.stack)) / flop.view.potTotal;
  const ratio = /stack-to-pot ratio near (\d+(?:\.\d+)?)/u.exec(flop.reasoning.whatChangedIt.join(' '));
  assert.ok(ratio, 'flop: missing stack-to-pot ratio');
  assert.equal(Number(ratio[1]), Number(flopRatio.toFixed(1)), 'flop: stated stack-to-pot ratio');

  const call = reasoningAt(5);
  const turn = reasoningAt(6);
  const caller = call.view.seats.find((seat) => seat.isSelf);
  const bettor = turn.view.seats.find((seat) => seat.isSelf);
  assert.ok(caller && bettor, 'missing the acting seat on the flop or turn');
  for (const [reasoning, stack, pot] of [
    [call.reasoning, caller.stack - call.view.amountToCall, call.view.potTotal + call.view.amountToCall],
    [turn.reasoning, bettor.stack, turn.view.potTotal],
  ]) {
    const depth = /(\d+) behind into a (\d+)-unit pot/u.exec(reasoning.whatChangedIt.join(' '));
    assert.ok(depth, 'missing the stack and pot going into the turn');
    assert.deepEqual(depth.slice(1).map(Number), [stack, pot], 'stated stack and pot going into the turn');
  }
  assert.match(turn.reasoning.modelPreference, new RegExp(`whole remaining ${bettor.stack}\\b`, 'u'));
  assert.match(turn.reasoning.modelPreference, /stack-to-pot ratio has fallen below 1/u);
  assert.ok(bettor.stack < turn.view.potTotal, 'turn: the stated stack-to-pot ratio is below one');
  assert.ok(
    turn.reasoning.whatChangedIt.some((note) => note.startsWith(`Sizing: with only ${bettor.stack} left`)),
  );
});

it('checks the authored bet and raise sizes against the acting seat’s legal bounds', () => {
  for (const sequence of [2, 3, 5, 6]) {
    const { reasoning, view } = reasoningAt(sequence);
    const sized = reasoning.actionProbabilities.filter(({ action }) => /^(?:bet|raise)\b/u.test(action));
    assert.ok(sized.length > 0, `decision ${sequence}: no sized option to check`);
    for (const { action } of sized) {
      const parts = /^(bet|raise to) (\d+)$/u.exec(action);
      assert.ok(parts, `decision ${sequence}: could not read the size of "${action}"`);
      const legal = view.legalActions.find(({ type }) => type === parts[1].split(' ')[0]);
      assert.ok(
        legal?.minTo !== undefined && legal.maxTo !== undefined,
        `decision ${sequence}: "${action}" is unavailable`,
      );
      const size = Number(parts[2]);
      assert.ok(
        size >= legal.minTo && size <= legal.maxTo,
        `decision ${sequence}: "${action}" is outside ${legal.minTo}–${legal.maxTo}`,
      );
    }
  }
});
