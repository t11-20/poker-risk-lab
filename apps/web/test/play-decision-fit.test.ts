/**
 * At 1440x900 the table and the band were 1,046px for 823px of view, and at 1024x768 the plate stacked
 * over the bar pushed the pot and board off screen, measured in live guest hands on a production build.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { atRuleBodies, ruleValue as value, withMedia } from '../../../packages/ui/test/support/css-math.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const uncommented = (path: string): string => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const play = uncommented(join(HERE, '..', 'src', 'styles', 'play.css'));
const components = uncommented(
  join(HERE, '..', '..', '..', 'packages', 'ui', 'src', 'styles', 'components.css'),
);

const WIDE = '@container prl-play-column (min-width: 46rem)';
const NARROW = '@container prl-play-column (width < 46rem)';
const RAIL = '@media (min-width: 56.25em)';
const PLATE_COLUMN = '.prl-play__decision:has(> .prl-play__hud)';

describe('the decision fits the window with the table above it', () => {
  it('drops the bar’s pot row where the felt’s pot is in view above it', () => {
    const tall = atRuleBodies(atRuleBodies(play, WIDE), '@media (min-height: 50em)');
    assert.equal(value(tall, '.prl-play .prl-action-bar__price', 'display'), 'none');
    // Under 800px tall the follow gives up the felt's pot, so the bar's must stay.
    assert.equal(value(atRuleBodies(play, WIDE), '.prl-play .prl-action-bar__price', 'display'), undefined);
    assert.equal(
      value(atRuleBodies(play, WIDE), '.prl-play__decision', 'padding-block-start'),
      'var(--prl-space-0)',
    );
  });

  it('keeps the pot row wherever the row sticks, because the phone follow measures it', () => {
    assert.equal(value(atRuleBodies(play, NARROW), '.prl-play .prl-action-bar__price', 'display'), undefined);
    assert.equal(value(play, '.prl-play .prl-action-bar__price', 'display'), undefined);
  });

  it('heads the plate’s column with the street line from 900px, not a row of the band', () => {
    const rail = atRuleBodies(atRuleBodies(play, WIDE), RAIL);
    assert.equal(value(rail, `${PLATE_COLUMN} > .prl-play__street`, 'grid-column'), '1');
    assert.equal(value(rail, `${PLATE_COLUMN} > .prl-play__street`, 'contain'), 'inline-size');
    // Only with a line to head it: an empty first row left the plate a gap below the bar's top.
    const headed = `${PLATE_COLUMN}:has(> .prl-play__street)`;
    assert.equal(value(rail, `${headed} > .prl-action-bar`, 'grid-row'), '1 / span 2');
    assert.equal(value(rail, `${headed} > .prl-play__hud`, 'grid-area'), '2 / 1');
    assert.equal(value(rail, `${PLATE_COLUMN} > .prl-action-bar`, 'grid-row'), undefined);
  });

  it('gives each desktop action a row and hides only the bullet separators', () => {
    const rail = atRuleBodies(atRuleBodies(play, WIDE), RAIL);
    assert.equal(value(rail, `${PLATE_COLUMN} > .prl-play__street`, 'display'), 'grid');
    assert.equal(value(rail, `${PLATE_COLUMN} .prl-play__street-separator`, 'display'), 'none');
    assert.equal(value(rail, `${PLATE_COLUMN} .prl-play__street-earlier`, 'display'), undefined);
  });

  it('closes the field’s row gap in a window under 960px tall', () => {
    const short = atRuleBodies(
      atRuleBodies(play, '@media (max-height: 60em)'),
      '@container prl-table (min-width: 42rem)',
    );
    assert.equal(value(short, '.prl-play .prl-table__field', 'row-gap'), 'var(--prl-space-6)');
  });

  it('shows the glance, not the stacked plate, wherever the row sticks, 900px and up included', () => {
    // At 1024x768 the plate sat over the bar, and the pot was at -159px with the buttons on screen.
    assert.equal(value(atRuleBodies(play, NARROW), '.prl-play .prl-play__hud', 'display'), 'none');
    assert.equal(value(atRuleBodies(play, NARROW), '.prl-play .prl-hand-glance', 'display'), 'flex');
    assert.equal(value(atRuleBodies(play, RAIL), '.prl-play .prl-hand-glance', 'display'), undefined);
  });
});

it('uses the dealt avatar surface for empty seats in the lobby', () => {
  const avatarSurface = value(components, '.prl-seat__avatar', 'background-color');
  assert.ok(avatarSurface);
  assert.equal(value(play, '.prl-play__idle-seat', 'background-color'), avatarSurface);
});

describe('the Coach rail and its boxes', () => {
  const fade = '.prl-play__coach:has(> .prl-play__coach-body > .prl-coach)::after';

  it('fades the rail’s last lines while more follows, instead of slicing one in half', () => {
    const rail = atRuleBodies(play, RAIL);
    assert.equal(value(rail, fade, 'position'), 'sticky');
    assert.equal(value(rail, fade, 'inset-block-end'), '0');
    assert.match(value(rail, fade, 'background-image') ?? '', /transparent, var\(--prl-surface-panel\)/u);
    assert.equal(value(rail, fade, 'pointer-events'), 'none');
    assert.equal(value(rail, fade, 'content'), '""');
    assert.equal(value(rail, fade, 'block-size'), 'var(--prl-space-9)');
    // Pulled back over the padding it rests on, so the fade adds no scroll of its own.
    assert.equal(value(rail, fade, 'margin-block-start'), 'calc(-1 * var(--prl-space-9))');
  });

  it('removes the rail fade in forced colors, after the rule that draws it', () => {
    const both = withMedia(play, '(min-width: 56.25em)', '(forced-colors: active)');
    assert.equal(value(both, fade, 'display'), 'none');
    assert.equal(value(withMedia(play, '(min-width: 56.25em)'), fade, 'display'), 'block');
  });

  it('sets a supporting figure under its label, on the label’s edge', () => {
    // '9.3 — high' and '33.3%' sat at the far right of an 367px column under left-aligned labels at 834.
    assert.equal(value(play, '.prl-play .prl-coach__section .prl-stat__value', 'justify-self'), undefined);
    assert.equal(value(play, '.prl-play .prl-coach__section .prl-stat__value', 'text-align'), undefined);
  });

  it('runs the assumptions and certainty boxes to the Coach column’s edge', () => {
    // 582px inside a 741px column at 834 and a 918px one on /review at 1440.
    assert.equal(value(components, '.prl-coach .prl-assumptions', 'max-width'), 'none');
    assert.equal(value(components, '.prl-coach .prl-uncertainty', 'max-width'), 'none');
    assert.equal(value(components, '.prl-coach .prl-uncertainty > *', 'max-width'), 'var(--prl-measure)');
  });
});
