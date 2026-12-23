import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { REVIEW_HAND_SHOWDOWN } from '../apps/web/src/fixtures/review.ts';
import { WORTH_ROUTE, WORTH_ROW, WORTH_STATE, worthRowProblem } from './review-states.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the row for the decision worth a look, as the browser gates judge it', () => {
  const sentence = 'Decision 4 is worth a look: raising to 745, all in, was ahead by 127.1 units.';
  const offered = { boxes: 1, sentence, button: 'Go to it', here: null, open: 1 };
  const reached = { boxes: 1, sentence, button: null, here: 'You are on it', open: 4 };

  it('passes the row before and after the press', () => {
    assert.equal(worthRowProblem(offered, false), null);
    assert.equal(worthRowProblem(reached, true), null);
  });

  it('fails a row that is missing, says something else or offers no way there', () => {
    assert.match(worthRowProblem({ ...offered, boxes: 0 }, false), /missing/u);
    assert.match(worthRowProblem({ ...reached, boxes: 0 }, true), /missing/u);
    assert.match(worthRowProblem({ ...offered, sentence: '' }, false), /reads ""/u);
    assert.match(worthRowProblem({ ...offered, button: null }, false), /no button/u);
    assert.match(worthRowProblem({ ...offered, open: 4 }, false), /already/u);
  });

  it('fails a press that went nowhere, went elsewhere or left the button', () => {
    assert.match(worthRowProblem(offered, true), /opened decision 1, not 4/u);
    assert.match(worthRowProblem({ ...reached, open: 3 }, true), /opened decision 3/u);
    assert.match(worthRowProblem({ ...reached, button: 'Go to it' }, true), /does not say/u);
  });

  it('reads the bundled hand by classes the page still has, in all three gates', () => {
    assert.equal(WORTH_ROUTE, `/review/${REVIEW_HAND_SHOWDOWN.hand.id}`);
    const page = read('../apps/web/src/components/HandReplay.tsx');
    const names = [...`${WORTH_ROW} ${WORTH_STATE}`.matchAll(/\.(prl-replay__[\w-]+)/gu)].map((m) => m[1]);
    assert.ok(names.length >= 3, 'read no class; a sweep of nothing is not a pass');
    for (const name of names) assert.ok(page.includes(`"${name}"`), name);
    for (const gate of ['text-layout-audit', 'keyboard-audit', 'ax-tree-audit']) {
      assert.match(read(`./${gate}.mjs`), /worthRowProblem\([\s\S]*REMOVE_WORTH_ROW/u, gate);
    }
  });
});
