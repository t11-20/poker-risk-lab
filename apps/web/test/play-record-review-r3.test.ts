/**
 * Round-3 play, record, review and age-check rules. Each assertion names the visible defect it guards.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactElement } from 'react';
import { atRuleBodies, ruleValue as value } from '../../../packages/ui/test/support/css-math.ts';
import { importPage, markup } from './page-render.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const uncommented = (path: string): string => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const style = (name: string): string => uncommented(join(HERE, '..', 'src', 'styles', name));
const source = (name: string): string =>
  readFileSync(join(HERE, '..', 'src', name), 'utf8').replace(/\s+/gu, ' ');

const page = style('page.css');
const review = style('review.css');
const legal = style('legal.css');

const TABLET_RECORD = '@media (min-width: 37.5em) and (max-width: 55.99em)';
const REVIEW_ROW = '@media (min-width: 45em)';

describe('the busted learner’s route back to units', () => {
  it('anchors the single out-of-units link at the Reset panel', () => {
    const live = source(join('app', 'play', 'LiveTable.tsx'));
    assert.equal(live.match(/href="\/record#reset-units"/gu)?.length, 1);
    const record = source(join('app', 'record', 'page.tsx'));
    assert.match(record, /<Panel[^>]*id="reset-units"/u);
  });

  it('offers the table only after a real reset, outside the polite status sentence', async () => {
    const reset = source(join('app', 'record', 'UnitsReset.tsx'));
    assert.match(reset, /href="\/play"[^>]*>\s*Back to your table\s*<\//u);
    const statusAt = reset.indexOf('role="status"');
    const statusEnd = reset.indexOf('</p>', statusAt);
    const linkAt = reset.indexOf('Back to your table');
    assert.ok(statusAt >= 0 && statusEnd > statusAt, 'the status paragraph itself must be found');
    assert.ok(linkAt > statusEnd, 'the action must not be part of role=status');
    assert.match(
      reset,
      /\{reset\.state === 'done' \? \(\s*<p className="prl-btn-row">\s*<Link[^>]*href="\/play"/u,
      'the link must be guarded by the done state itself, not always shown or shown after a failure',
    );

    const { UnitsReset } = await importPage<{ UnitsReset: () => ReactElement }>(
      '../src/app/record/UnitsReset.tsx',
    );
    const initial = markup(createElement(UnitsReset));
    assert.match(initial, /role="status"/u);
    assert.doesNotMatch(initial, /Back to your table/u);
  });
});

describe('the replay head’s four facts', () => {
  it('is a two-by-two grid on a phone and one row from 45em', () => {
    assert.equal(value(review, '.prl-review-summary', 'display'), 'grid');
    assert.equal(value(review, '.prl-review-summary', 'grid-template-columns'), 'repeat(2, minmax(0, 1fr))');
    assert.equal(
      value(atRuleBodies(review, REVIEW_ROW), '.prl-review-summary', 'grid-template-columns'),
      'repeat(4, max-content)',
    );
  });

  it('spans the two-column page head and has no wrap-dependent dividers', () => {
    assert.equal(value(page, '.prl-page-head > .prl-review-summary', 'grid-column'), '1 / -1');
    const listRules = uncommented(join(HERE, '..', 'src', 'styles', 'review.css')).match(
      /\.prl-review-summary > li[^{}]*\{[^{}]*\}/gu,
    );
    assert.ok(listRules !== null && listRules.length > 0, 'no summary item rules found');
    for (const rule of listRules) assert.doesNotMatch(rule, /border-inline-start/u);
  });
});

describe('the age check’s first paint', () => {
  it('moves focus without scrolling the page away from its heading', () => {
    assert.match(source(join('components', 'AgeGate.tsx')), /\.focus\(\{ preventScroll: true \}\)/u);
  });

  it('aligns only the gate-off aside link with the prose edge', () => {
    const gate = source(join('components', 'AgeGate.tsx'));
    assert.match(gate, /className="prl-gate__link prl-gate__link--aside"/u);
    assert.equal(value(legal, '.prl-gate__link--aside', 'padding-inline'), 'var(--prl-space-0)');
    assert.equal(value(legal, '.prl-gate__link', 'padding-inline'), 'var(--prl-space-5)');
  });

  it('sets the aside apart from "Carry on" by a column gap only (REGRESSION)', () => {
    // The row's 8px gap left the unpadded link 9px from the pill, reading as part of it.
    const row = '.prl-btn-row:has(> .prl-gate__link--aside)';
    assert.equal(value(legal, row, 'column-gap'), 'var(--prl-space-7)');
    assert.equal(value(legal, row, 'gap'), undefined, 'a row gap would move a wrapped aside down');
    assert.equal(value(legal, '.prl-gate__link--aside', 'margin-inline-start'), undefined);
  });
});

describe('the replay column below the table', () => {
  it('caps the timeline and verifier at the Coach’s right edge', () => {
    for (const selector of ['.prl-replay > .prl-timeline', '.prl-replay > .prl-verifier']) {
      assert.equal(value(review, selector, 'max-inline-size'), 'calc(6 * var(--prl-space-16))', selector);
    }
  });
});

describe('the base list-item margin stays out of the replay’s spaced lists', () => {
  it('keeps every street, marker and proved card level', () => {
    for (const selector of [
      '.prl-timeline__streets > li',
      '.prl-timeline__markers > li',
      '.prl-verifier__card-list > li',
    ]) {
      assert.equal(value(review, selector, 'margin-block-end'), '0', selector);
    }
  });
});

describe('the record figures at tablet width', () => {
  it('uses three columns with the signed figure across the remaining two', () => {
    const tablet = atRuleBodies(page, TABLET_RECORD);
    assert.equal(value(tablet, '.prl-record__figures', 'grid-template-columns'), 'repeat(3, minmax(0, 1fr))');
    assert.equal(value(tablet, '.prl-record__figures > :last-child', 'grid-column'), 'span 2');
  });
});

describe('the replay error detail', () => {
  it('sets the human sentence in body type and keeps mono for the hand id', () => {
    const pageSource = readFileSync(join(HERE, '..', 'src', 'app', 'review', '[handId]', 'page.tsx'), 'utf8');
    assert.match(pageSource, /<dd>\{detail\}<\/dd>/u);
    assert.match(pageSource, /<code className="prl-mono">\{handId\}<\/code>/u);
    assert.doesNotMatch(pageSource, /<dd className="prl-mono">\{detail\}<\/dd>/u);
  });
});
