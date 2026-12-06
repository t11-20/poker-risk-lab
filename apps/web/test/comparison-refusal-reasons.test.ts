/**
 * Each reason the API gives for refusing a Legends comparison reaches the reader as its own sentence,
 * through the same loader the page uses. An interrupted hand's record replays cleanly, so the sentence
 * for a record that cannot be replayed would be false for it.
 */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { COMPARISON_REFUSALS } from '@prl/contracts';

// Node's test runner does not read tsconfig paths. `@/` is `src/`, the same mapping next uses.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const url = new URL(`../src/${specifier.slice(2)}`, import.meta.url);
      return nextResolve(url.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { loadHandComparison, notComparableReason } = await import('../src/lib/legends-data.ts');

const SERVER_MESSAGE = 'That hand cannot be compared against a modelled style.';

async function refusedWith(hand: unknown): Promise<string> {
  const original = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          error: {
            code: 'hand_not_comparable',
            message: SERVER_MESSAGE,
            requestId: 'req_test',
            fields: { hand },
          },
        }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      ),
    )) as typeof fetch;
  try {
    const result = await loadHandComparison('hand-0043', {});
    if (result.ok || result.problem.kind !== 'not-comparable') {
      throw new Error(`expected not-comparable, got ${JSON.stringify(result)}`);
    }
    return result.problem.reason;
  } finally {
    globalThis.fetch = original;
  }
}

describe('the reason a hand cannot be compared', () => {
  it('says an interrupted hand was interrupted, and does not call its record unreplayable', async () => {
    const reason = await refusedWith('hand-interrupted');
    assert.match(reason, /^This hand was interrupted before it finished/u);
    assert.match(reason, /never reached a result/u);
    assert.doesNotMatch(reason, /cannot be replayed/u);
    assert.doesNotMatch(reason, /still being played/u);
  });

  it('keeps a distinct sentence for every refusal the contract names', async () => {
    assert.equal(COMPARISON_REFUSALS.length, 4, 'a refusal dropped out, so this can pass over one');
    const sentences = new Set<string>();
    for (const refusal of COMPARISON_REFUSALS) {
      const reason = await refusedWith(refusal);
      assert.notEqual(reason, SERVER_MESSAGE, `${refusal} has no sentence of its own`);
      sentences.add(reason);
    }
    assert.equal(sentences.size, COMPARISON_REFUSALS.length, 'two refusals share a sentence');
    assert.match(await refusedWith('not-reproducible'), /cannot be replayed/u);
  });

  it("falls back to the server's message for a refusal this build does not know", () => {
    for (const named of ['interrupted', 'toString', '__proto__', undefined, 7]) {
      assert.equal(notComparableReason(named, SERVER_MESSAGE), SERVER_MESSAGE, String(named));
    }
  });
});
