/**
 * "Next scenario" must point somewhere for every scenario but the last. The page once looked the id
 * up in the six bundled fixtures, whose ids the API does not serve, so the button never rendered for
 * any of the 36 real scenarios. It walks the Lab index's level order (`lab-level-order.test.ts`).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { content } from '@prl/content';
import { DIFFICULTY_ORDER } from '../src/lib/lab-labels.ts';
import { nextScenarioHref } from '../src/lib/lab-next.ts';

const BUNDLED = DIFFICULTY_ORDER.flatMap((level) =>
  content()
    .scenarios.filter((scenario) => scenario.difficulty === level)
    .map((scenario) => scenario.id),
);

describe('the next scenario', () => {
  it('reads a non-empty bundle', () => {
    assert.ok(BUNDLED.length >= 30, `only ${BUNDLED.length} id(s); a sweep of nothing is not a pass`);
  });

  it('exists for every bundled scenario but the last when the live list is unavailable (REGRESSION)', () => {
    const missing: string[] = [];
    BUNDLED.forEach((id, at) => {
      const expected = at + 1 < BUNDLED.length ? `/lab/${BUNDLED[at + 1]}` : null;
      const actual = nextScenarioHref(id, null);
      if (actual !== expected) missing.push(`${id}: expected ${expected}, got ${actual}`);
    });
    assert.deepEqual(missing, [], missing.join('\n'));
  });

  it('follows the live list, in the order the Lab index shows it', () => {
    const live = [
      { id: 'c', difficulty: 'core' },
      { id: 'a', difficulty: 'core' },
      { id: 'b', difficulty: 'core' },
    ];
    assert.equal(nextScenarioHref('c', live), '/lab/a');
    assert.equal(nextScenarioHref('a', live), '/lab/b');
    assert.equal(nextScenarioHref('b', live), null, 'the last one has no next');
  });

  it('offers nothing rather than a guess for an id the list does not carry, or an empty list', () => {
    const two = [
      { id: 'a', difficulty: 'intro' },
      { id: 'b', difficulty: 'intro' },
    ];
    assert.equal(nextScenarioHref('not-a-scenario', two), null);
    assert.equal(nextScenarioHref('a', []), null);
  });

  it('escapes the id into the path', () => {
    const spaced = [
      { id: 'a', difficulty: 'intro' },
      { id: 'b c', difficulty: 'intro' },
    ];
    assert.equal(nextScenarioHref('a', spaced), '/lab/b%20c');
  });
});
