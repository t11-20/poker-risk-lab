/**
 * A panel has one heading: its title. A number or a small label beside it made every panel read as
 * step four of ten, so the two props that drew them are gone and must stay gone.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOTS = ['../src', '../../../packages/ui/src'].map((path) =>
  fileURLToPath(new URL(path, import.meta.url)),
);

/** The opening tag of every `Panel` and `CoachPanel`, tracking braces so an arrow's `>` does not end it. */
function panelTags(source: string): string[] {
  return [...source.matchAll(/<(?:Coach)?Panel(?=[\s>])/gu)].map(({ index }) => {
    let depth = 0;
    for (let at = index; at < source.length; at += 1) {
      const char = source[at];
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      else if (char === '>' && depth === 0) return source.slice(index, at + 1);
    }
    return source.slice(index);
  });
}

const labelled = (tag: string): boolean => /\s(?:index|eyebrow)=/u.test(tag);

test('no panel draws a number or a small label beside its title', () => {
  const tags = ROOTS.flatMap((root) =>
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.tsx'))
      .flatMap((path) => panelTags(readFileSync(join(root, path), 'utf8')).map((tag) => ({ path, tag }))),
  );
  assert.ok(tags.length >= 25, `only ${String(tags.length)} panels were read`);
  assert.deepEqual(
    tags.filter(({ tag }) => labelled(tag)),
    [],
  );
});

test('NEGATIVE CONTROL: the check sees both props, past an arrow function', () => {
  const caught = (source: string): boolean => panelTags(source).some(labelled);
  assert.ok(caught('<Panel title="Why" eyebrow="Reasoning" headingLevel={2}>'));
  assert.ok(caught('<CoachPanel\n  onClose={() => close()}\n  index={9}\n/>'));
  assert.ok(!caught('<Panel title="Why"><Formula eyebrow="Formula" /></Panel>'));
});
