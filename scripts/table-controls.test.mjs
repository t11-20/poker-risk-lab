#!/usr/bin/env node
/**
 * The drivers find the table's own controls by accessible name, so a matcher that drifts by one label
 * either waits out a live run or presses the wrong button. Run with: node --test scripts/table-controls.test.mjs
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { DEAL_CONTROL, MANUAL_CONTROLS, tableControlExpression } from './table-controls.mjs';

function button({ text = '', label = null, disabled = false }) {
  return { textContent: text, disabled, getAttribute: (name) => (name === 'aria-label' ? label : null) };
}

function onPage(expression, buttons) {
  const document = { querySelectorAll: (selector) => (selector === 'button' ? buttons : []) };
  return vm.runInNewContext(expression, { document });
}

describe('DEAL_CONTROL', () => {
  for (const name of ['Deal a hand', 'Deal the next hand']) {
    it(`accepts "${name}"`, () => {
      assert.equal(DEAL_CONTROL.test(name), true);
      assert.equal(onPage(tableControlExpression([DEAL_CONTROL]), [button({ text: name })]), true);
    });
  }

  for (const name of [
    'deal a hand',
    'Deal a hand later',
    'Re-deal a hand',
    'Now Deal the next hand',
    'Deal the hand',
    'Deal hand',
    'Deal the next hand.',
    'Deal me in',
  ]) {
    it(`refuses "${name}"`, () => {
      assert.equal(DEAL_CONTROL.test(name), false);
      assert.equal(onPage(tableControlExpression([DEAL_CONTROL]), [button({ text: name })]), false);
    });
  }
});

describe('MANUAL_CONTROLS', () => {
  it('finds each manual control on its own, so none is carried by a neighbour', () => {
    for (const name of ['Take seat 3', 'Stand up', 'Deal a hand', 'Deal the next hand']) {
      assert.equal(onPage(tableControlExpression(MANUAL_CONTROLS), [button({ text: name })]), true, name);
    }
    for (const name of ['Take seat', 'Take seat 3 now', 'Stand up later', 'Fold']) {
      assert.equal(onPage(tableControlExpression(MANUAL_CONTROLS), [button({ text: name })]), false, name);
    }
  });
});

describe('tableControlExpression', () => {
  it('with enabled, waits out a deal control that is still disabled', () => {
    const expression = tableControlExpression([DEAL_CONTROL], { enabled: true });
    assert.equal(onPage(expression, [button({ text: 'Deal the next hand', disabled: true })]), false);
    assert.equal(onPage(expression, [button({ text: 'Deal the next hand' })]), true);
    assert.equal(
      onPage(tableControlExpression([DEAL_CONTROL]), [button({ text: 'Deal a hand', disabled: true })]),
      true,
    );
  });

  it('names a button by its aria-label before its text, with whitespace collapsed', () => {
    const expression = tableControlExpression([DEAL_CONTROL]);
    assert.equal(onPage(expression, [button({ text: '\n  Deal   the next hand \n' })]), true);
    assert.equal(
      onPage(expression, [button({ text: 'Deal a hand', label: 'Deal a hand, seat 2 empty' })]),
      false,
    );
    assert.equal(onPage(expression, [button({ text: 'Go', label: 'Deal a hand' })]), true);
  });
});
