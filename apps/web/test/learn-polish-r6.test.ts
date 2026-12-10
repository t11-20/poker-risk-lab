/**
 * Two Learn polish rules from the round-6 audit: the header units note was an 8px by 12px strip that
 * read as cropped over the page title at 390, and the home caption ran about 120 characters a line at
 * 834. The lesson panel heading rule is held in `learn-shell-r2-rules.test.ts`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { declarationsOf, withMedia } from '../../../packages/ui/test/support/css-math.ts';

const sheet = (file: string, ...media: string[]): string =>
  withMedia(
    readFileSync(new URL(`../src/styles/${file}.css`, import.meta.url), 'utf8').replace(
      /\/\*[\s\S]*?\*\//gu,
      '',
    ),
    ...media,
  );

it('pads the header units note like the app’s other overlay, with a line-strong edge', () => {
  const note = declarationsOf(sheet('nav'), '.prl-shell__units .prl-units__note');
  assert.equal(note.get('padding'), 'var(--prl-space-6) var(--prl-space-7)');
  assert.equal(note.get('border-color'), 'var(--prl-line-strong)');
  assert.equal(note.get('line-height'), 'var(--prl-leading-body)');
});

it('holds the home caption to the measure', () => {
  assert.equal(declarationsOf(sheet('home'), '.prl-spot__caption').get('max-width'), 'var(--prl-measure)');
});
