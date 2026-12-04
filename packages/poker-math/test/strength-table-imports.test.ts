/**
 * `pnpm run strength-table:generate` imports `strength-table.ts` to rewrite `strength-table-data.ts`, so
 * nothing that module loads may import the data file: a conflicted copy could then never be regenerated.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src');

function localImports(file: string): string[] {
  const source = readFileSync(join(SRC, file), 'utf8');
  return [...source.matchAll(/^(?:import|export)\b[^;]*?from '\.\/([^']+)';/gms)].map(
    (match) => match[1] ?? '',
  );
}

test('the measuring module never loads the checked-in copy it is used to rewrite', () => {
  const seen = new Set<string>();
  const pending = ['strength-table.ts'];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    pending.push(...localImports(file));
  }
  assert.ok(!seen.has('strength-table-data.ts'), `reached the data file through ${[...seen].join(', ')}`);
  // A sweep that read only the starting file proves nothing about what it loads.
  assert.ok(seen.has('equity.ts') && seen.has('ranges.ts'), `walked only ${[...seen].join(', ')}`);
});

test('the walk does see a data import where one exists', () => {
  assert.ok(localImports('hand-ranking.ts').includes('strength-table-data.ts'));
});
