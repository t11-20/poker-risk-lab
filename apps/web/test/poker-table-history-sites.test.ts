/**
 * `history` turns the table's "Your turn" into "You to act" and drops its caution tone, so only the
 * replay may pass it. Every `<PokerTable` in the app is read, and a live or Lab table setting it fails.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Each `<PokerTable ... />` element's attributes, keyed by the file it is in. */
function tables(): readonly { readonly file: string; readonly attributes: string }[] {
  const found: { file: string; attributes: string }[] = [];
  for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.tsx')) continue;
    const path = join(entry.parentPath, entry.name);
    const source = readFileSync(path, 'utf8');
    for (const match of source.matchAll(/<PokerTable\b([\s\S]*?)\/>/gu)) {
      found.push({ file: relative(SRC, path), attributes: match[1] ?? '' });
    }
  }
  return found;
}

describe('the `history` prop of PokerTable', () => {
  const all = tables();

  it('is set by the replay and by no live or Lab table', () => {
    const files = all.map((table) => table.file).sort();
    // The three tables there are: /play, the Lab and the replay. A sweep of nothing is not a pass.
    assert.deepEqual(files, [
      'components/HandReplay.tsx',
      'components/ScenarioStage.tsx',
      'components/TableStage.tsx',
    ]);
    const withHistory = all
      .filter((table) => /\bhistory\b/u.test(table.attributes))
      .map((table) => table.file);
    assert.deepEqual(withHistory, ['components/HandReplay.tsx']);
  });
});
