import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { headerFitsSticky } from '../src/lib/nav.ts';

describe('the sticky-header budget', () => {
  it('keeps a one-row header sticking when it is under a fifth of the window', () => {
    assert.equal(headerFitsSticky(77, 640), true);
  });

  it('stops sticking the measured three-row 300% phone header', () => {
    assert.equal(headerFitsSticky(272, 640), false);
  });

  it('treats exactly a fifth of the window as inside the budget', () => {
    assert.equal(headerFitsSticky(128, 640), true);
  });
});
