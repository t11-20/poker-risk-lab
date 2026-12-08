/**
 * A Lab or Learn card is one target through its title link's stretched `::after`, so the focus ring is
 * drawn on the card. base.css also gives the link its halo, which painted a solid slab behind the title.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';

const sheet = (name: string): string =>
  withMedia(
    readFileSync(new URL(`../src/styles/${name}.css`, import.meta.url), 'utf8').replace(
      /\/\*[\s\S]*?\*\//gu,
      '',
    ),
  );

const CARDS = [
  { sheet: 'lab', card: '.prl-lab-card', link: '.prl-lab-card__link' },
  { sheet: 'learn', card: '.prl-learn-entry', link: '.prl-learn-entry__link' },
] as const;

describe('a focused card', () => {
  for (const { sheet: name, card, link } of CARDS) {
    it(`rings ${card} with outline and halo, and leaves ${link} without either`, () => {
      const css = sheet(name);
      const ring = declarationsOf(css, `${card}:has(${link}:focus-visible)`);
      assert.equal(ring.get('outline'), 'var(--prl-focus-width) solid var(--prl-focus-color)');
      assert.equal(ring.get('box-shadow'), 'var(--prl-focus-ring)');
      const own = declarationsOf(css, `${link}:focus-visible`);
      assert.equal(own.get('outline'), 'none');
      // The token, not `box-shadow: none`: a shadow outside the halo fails layout-guarantees.test.ts.
      assert.equal(own.get('--prl-focus-ring'), '0 0 transparent');
    });
  }
});
