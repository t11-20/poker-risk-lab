/**
 * Before hydration the saved-spot list cannot be read. Its placeholder is the empty-state box, sized by
 * the empty-state sentence laid hidden under the visible one, so an empty list lands without moving the
 * form below it and the two heights cannot drift apart.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { importPage, markup } from './page-render.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const list = readFileSync(join(SRC, 'components', 'SpotList.tsx'), 'utf8');
const css = readFileSync(join(SRC, 'styles', 'spot-editor.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

const { default: SpotsPage } = await importPage<{ default: () => Parameters<typeof markup>[0] }>(
  '../src/app/lab/spots/page.tsx',
);

describe('the saved-spot list before it is read', () => {
  it('has the pending and empty sentences, followed by the single New spot link before hydration', () => {
    const html = markup(SpotsPage());
    const pending = /<div class="prl-empty prl-spot-list__pending">([\s\S]*?)<\/div>/u.exec(html)?.[1];
    assert.ok(pending);
    assert.match(pending, /<p class="prl-note">Reading the spots saved in this browser\.<\/p>/u);
    assert.match(pending, /<p aria-hidden="true">No spots saved in this browser yet\.[^<]*<\/p><a /u);
    assert.match(pending, /href="\/lab\/spots\/edit">New spot<\/a>/u);
    assert.equal(html.match(/>New spot<\/a>/gu)?.length, 1);
  });

  it('uses the same link and empty sentence after hydration', () => {
    assert.match(list, /empty \? 'prl-empty' : undefined/u);
    assert.match(list, /aria-hidden=\{library\.ready \? undefined : true\}>\{NONE_SAVED\}<\/p>/u);
    assert.equal(list.match(/New spot/gu)?.length, 1);
  });

  it('stacks the two sentences in one cell and paints only the visible one', () => {
    assert.match(css, /\.prl-spot-list__pending \{[^}]*\bdisplay: grid;[^}]*\}/u);
    assert.match(css, /\.prl-spot-list__pending > p \{\s*grid-area: 1 \/ 1;\s*\}/u);
    assert.match(css, /\.prl-spot-list__pending > \[aria-hidden="true"\] \{\s*visibility: hidden;\s*\}/u);
  });
});
