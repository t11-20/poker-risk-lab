/**
 * The profile's glance and the three short sections after it. At 1440 the radar sat alone at the left
 * with ~860px empty beside it and its 01-16 markers had no key in sight, and three two-bullet sections
 * were stacked in one column for ~1,300px of scroll.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const page = readFileSync(join(SRC, 'app', 'legends', '[profileId]', 'page.tsx'), 'utf8');
const css = readFileSync(join(SRC, 'styles', 'legends.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

/** Every block with this query, joined: legends.css keeps each beside the rules it extends. */
function media(query: string): string {
  const head = `@media (${query}) {`;
  const blocks = css.split(head).slice(1);
  assert.ok(blocks.length > 0, `legends.css has no @media (${query}) block`);
  return blocks.map((block) => block.slice(0, block.indexOf('\n}\n'))).join('\n');
}

describe('the profile glance', () => {
  it('puts a numbered key of every axis beside the radar (REGRESSION)', () => {
    const glance = /<div className="prl-legend-glance">([\s\S]*?)\n {8}<\/div>/u.exec(page)?.[1] ?? '';
    assert.match(glance, /<RadarChart[\s\S]*?axisLabels="index"/u, 'no radar in the glance');
    assert.match(glance, /<ol aria-hidden="true" className="prl-legend-key">/u, 'no key in the glance');
    // The markers the radar draws, from the same helper and the same order, so the two cannot disagree.
    assert.match(glance, /profile\.axes\.map\(\(axis, index\) =>/u);
    assert.match(glance, /<span className="prl-index">\{axisMarker\(index\)\}<\/span>/u);
    assert.match(glance, /\{axis\.label\}/u);
  });

  it('sets the radar and its key side by side from 900px, the radar at its own width', () => {
    assert.match(
      media('min-width: 56.25em'),
      /\.prl-legend-glance \{\s*grid-template-columns: var\(--prl-legend-card-min\) minmax\(0, var\(--prl-legend-card-min\)\);/u,
    );
  });

  it('sets the three short sections three-up from 1280px, and wraps exactly those three (REGRESSION)', () => {
    const trio = /<div className="prl-legend-trio">([\s\S]*?)\n {6}<\/div>/u.exec(page)?.[1] ?? '';
    const headings = [...trio.matchAll(/<h2>([^<]*)<\/h2>/gu)].map((match) => match[1]);
    assert.deepEqual(headings, [
      'What can I learn from this style?',
      'How the style shows up at the table',
      'How to play against it',
    ]);
    assert.match(
      media('min-width: 80em'),
      /\.prl-legend-trio \{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/u,
    );
  });
});
