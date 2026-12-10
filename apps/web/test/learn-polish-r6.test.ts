/**
 * The header units note read as a cropped strip at 8px by 12px, and the home caption ran about 120
 * characters a line at 834. The lesson panel heading rule is held in `learn-shell-r2-rules.test.ts`.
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

it('pads the header units note as a panel, and keeps the shared note’s text-secondary edge', () => {
  const note = declarationsOf(sheet('nav'), '.prl-shell__units .prl-units__note');
  assert.equal(note.get('padding'), 'var(--prl-space-6) var(--prl-space-7)');
  // line-strong is fainter than the shared rule's text-secondary border, so the note must not override it.
  assert.equal(note.get('border-color'), undefined);
  assert.equal(note.get('line-height'), 'var(--prl-leading-body)');
});

it('holds the home caption to the measure', () => {
  assert.equal(declarationsOf(sheet('home'), '.prl-spot__caption').get('max-width'), 'var(--prl-measure)');
});
