/**
 * The play screen's action row and Coach rail, held as the rules that fixed them. Each figure is what
 * Chrome measured on `/play?state=decision`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { atRuleBodies, ruleValue as value, withMedia } from '../../../packages/ui/test/support/css-math.ts';

const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'styles');
const css = readFileSync(join(STYLES, 'play.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

const NARROW_COLUMN = '@container prl-play-column (width < 46rem)';

describe('the sticky action row on a phone', () => {
  it('sizes each button on its label, so Fold, Call and Raise share one row when the words fit', () => {
    // The 8rem basis wrapped Raise onto a second row: a 169px sticky row at 390.
    assert.equal(
      value(atRuleBodies(css, NARROW_COLUMN), '.prl-play .prl-action-btn', 'flex'),
      '1 1 max-content',
    );
  });

  it('pins the row and reserves its scroll margin only when there is room for the sizer', () => {
    const tall = '(height > 34em)';
    const room = '@container prl-play-column (14rem <= width < 46rem)';
    const row = '.prl-play .prl-action-bar__actions';
    const field = '.prl-play .prl-sizer input';
    for (const conditions of [[NARROW_COLUMN], [NARROW_COLUMN, tall], [NARROW_COLUMN, room]]) {
      const applied = withMedia(css, ...conditions);
      assert.equal(value(applied, row, 'position'), undefined);
      assert.equal(value(applied, field, 'scroll-margin-block-end'), undefined);
    }
    const applied = withMedia(css, NARROW_COLUMN, tall, room);
    assert.equal(value(applied, row, 'position'), 'sticky');
    assert.ok(value(applied, field, 'scroll-margin-block-end'));
  });
});

describe('the Coach rail from 900px', () => {
  const RAIL = '@media (min-width: 56.25em)';

  const REPORT_RAIL = '.prl-play__coach:has(> .prl-play__coach-body > .prl-coach)';

  it('frames the scroller that holds the report, so a clipped rail still has a bottom edge', () => {
    // The border was on the card inside the scroller, so at 1440x900 the rail ended mid-sentence.
    const rail = atRuleBodies(css, RAIL);
    assert.equal(value(rail, '.prl-play__coach', 'overflow-y'), 'auto');
    assert.equal(value(rail, REPORT_RAIL, 'border'), '1px solid var(--prl-line)');
    assert.equal(value(rail, REPORT_RAIL, 'scrollbar-gutter'), 'stable');
    // The card is the body's child, not the rail's, so a `> .prl-coach` rule would match nothing.
    assert.equal(value(rail, '.prl-play__coach-body > .prl-coach', 'border'), '0');
  });

  it('leaves the skeleton and the empty states unframed, which would put their text on the frame', () => {
    assert.equal(value(atRuleBodies(css, RAIL), '.prl-play__coach', 'border'), undefined);
  });
});

it('hides an empty phone Coach sheet in the lobby, undealt and error states', () => {
  const phone = atRuleBodies(css, '@media (width < 37.5em)');
  const hidden =
    /\.prl-play__stage:is\(([^)]+)\)\s+\.prl-play__coach:has\(> \.prl-play__coach-body > \.prl-empty\)\s*\{\s*display: none;/u.exec(
      phone,
    );
  const states = [...(hidden?.[1] ?? '').matchAll(/\[data-state="([^"]+)"\]/gu)].map((match) => match[1]);
  assert.deepEqual(states, ['idle', 'undealt', 'error']);
});

it('lets the finished-hand cards meet the edge of the play column', () => {
  const callout = '.prl-play__table > .prl-callout';
  assert.equal(value(css, callout, 'max-width'), 'none');
  assert.equal(value(css, callout, 'border-radius'), 'var(--prl-radius-3)');
  const stacked = atRuleBodies(css, '@media (width < 56.25em)');
  assert.equal(value(stacked, '.prl-play__coach-body > .prl-empty', 'max-width'), 'none');
});

it('uses the same Coach corner radius in play and replay', () => {
  const path = new URL('../../../packages/ui/src/styles/components.css', import.meta.url);
  const components = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
  const rules = [...components.matchAll(/([^{}]+)\{([^{}]+)\}/gu)];
  for (const part of ['coach', 'coach__section', 'suggestion', 'uncertainty', 'assumptions']) {
    const selector = `:is(.prl-play, .prl-replay) .prl-${part}`;
    assert.ok(
      rules.some(
        ([, selectors, body]) =>
          selectors?.split(/,\s*\n/u).some((entry) => entry.trim() === selector) &&
          body?.includes('border-radius: var(--prl-radius-3);'),
      ),
      selector,
    );
  }
});
