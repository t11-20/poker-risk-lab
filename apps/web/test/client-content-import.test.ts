/**
 * A `'use client'` module that can evaluate `@prl/content` or a node built-in fails here, including
 * when the import sits behind a relative or `@/` edge. Type-only imports are erased and must pass.
 * The entry list is checked again by a text scan, so the walk cannot agree with a copy of itself.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type ClientContentWalk, walkClientContentImports } from './client-content-import.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const SRC = resolve(HERE, '..', 'src');

/**
 * Measured on origin/main (2026-12-06): 40 `'use client'` modules reached 86 modules. A walk that
 * opens no file, or only the entries, stays under 70. The two worker modules are asserted by name,
 * because they are a small part of that 86 and the floor would still pass without them.
 */
const MIN_MODULES_VISITED = 70;

const SERVER_CONTENT = [
  'apps/web/src/app/page.tsx',
  'apps/web/src/app/lab/spots/page.tsx',
  'apps/web/src/app/learn/[lessonId]/page.tsx',
  'apps/web/src/app/lab/[scenarioId]/page.tsx',
  'apps/web/src/lib/lab-scenario-titles.ts',
  'apps/web/src/lib/record-links.ts',
  'apps/web/src/lib/lab-next.ts',
  'apps/web/src/lib/spot-originals.ts',
];

const display = (file: string): string => relative(REPO, file).split(sep).join('/');

const isSourceName = (name: string): boolean =>
  !name.endsWith('.d.ts') && (name.endsWith('.ts') || name.endsWith('.tsx'));

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(path));
    else if (entry.isFile() && isSourceName(entry.name)) found.push(path);
  }
  return found;
}

/** First statement, comments aside. Not the SWC walk: a block comment can hide a line from a regex. */
function textIsUseClient(source: string): boolean {
  const withoutBlock = source.replace(/\/\*[\s\S]*?\*\//gu, '');
  for (const raw of withoutBlock.split('\n')) {
    const line = raw.replace(/\/\/.*$/u, '').trim();
    if (line.length === 0) continue;
    return /^['"]use client['"];?$/u.test(line);
  }
  return false;
}

function textClientEntries(): string[] {
  return sourceFiles(SRC)
    .filter((file) => textIsUseClient(readFileSync(file, 'utf8')))
    .map(display)
    .sort();
}

const client = (...parts: readonly string[]): string => join(SRC, ...parts);

const planted = (files: ReadonlyMap<string, string>): Promise<ClientContentWalk> =>
  walkClientContentImports(files);

function withExtra(file: string, extra: string): ReadonlyMap<string, string> {
  return new Map([[file, `${readFileSync(file, 'utf8')}\n${extra}\n`]]);
}

describe('client modules do not load @prl/content or node built-ins', () => {
  it('walks the client graph on disk and finds none', async () => {
    const walk = await walkClientContentImports();
    assert.deepEqual(
      walk.clientEntries,
      textClientEntries(),
      'the directive scan and the text scan disagree',
    );
    assert.ok(
      walk.visited.length >= MIN_MODULES_VISITED,
      `visited ${String(walk.visited.length)} modules, below the floor of ${String(MIN_MODULES_VISITED)}`,
    );
    assert.ok(
      walk.visited.length > walk.clientEntries.length,
      'every visited module was itself a client entry, so no relative import was followed',
    );
    // theme.ts is in the graph and its comment names `node:crypto`. A text scan would call that an import.
    assert.ok(walk.visited.includes('apps/web/src/lib/theme.ts'));
    assert.ok(walk.visited.includes('apps/web/src/lib/calculation-worker.ts'));
    assert.ok(walk.visited.includes('apps/web/src/lib/spot-worker.ts'));
    for (const server of SERVER_CONTENT) {
      assert.ok(!walk.visited.includes(server), `${server} is in the client graph`);
    }
    assert.deepEqual(
      walk.problems,
      [],
      'a client module can evaluate @prl/content or a node built-in, which read the disk or Node',
    );
  });
});

describe('NEGATIVE CONTROL — a planted import', () => {
  const theme = client('components', 'ThemeToggle.tsx');

  it('fails when a client module value-imports @prl/content', async () => {
    const walk = await planted(withExtra(theme, "import { scenarios } from '@prl/content';"));
    assert.deepEqual(walk.problems, ["apps/web/src/components/ThemeToggle.tsx value-imports '@prl/content'"]);
  });

  it('fails when that import is two relative hops away', async () => {
    const hop = client('components', 'client-content-hop.ts');
    const leaf = client('components', 'client-content-leaf.ts');
    const walk = await planted(
      new Map([
        [theme, `${readFileSync(theme, 'utf8')}\nimport { probeLeaf } from './client-content-hop.ts';\n`],
        [hop, "export { probeLeaf } from './client-content-leaf.ts';\n"],
        [leaf, "import { scenarios } from '@prl/content';\nexport const probeLeaf = scenarios;\n"],
      ]),
    );
    assert.deepEqual(walk.problems, [
      "apps/web/src/components/ThemeToggle.tsx -> apps/web/src/components/client-content-hop.ts -> apps/web/src/components/client-content-leaf.ts value-imports '@prl/content'",
    ]);
  });

  it('fails on a node:fs import', async () => {
    const walk = await planted(withExtra(theme, "import { readFileSync } from 'node:fs';"));
    assert.deepEqual(walk.problems, [
      "apps/web/src/components/ThemeToggle.tsx value-imports node built-in 'node:fs'",
    ]);
  });

  it('passes a type-only import of @prl/content', async () => {
    const asClause = await planted(withExtra(theme, "import type { Scenario } from '@prl/content';"));
    const perName = await planted(withExtra(theme, "import { type Scenario } from '@prl/content';"));
    const exported = await planted(withExtra(theme, "export type { Scenario } from '@prl/content';"));
    assert.deepEqual(asClause.problems, []);
    assert.deepEqual(perName.problems, []);
    assert.deepEqual(exported.problems, []);
  });

  it('refuses a dynamic import() whose argument is not a literal', async () => {
    const walk = await planted(
      withExtra(theme, 'export const load = (name: string): Promise<unknown> => import(name);'),
    );
    assert.deepEqual(walk.problems, [
      'apps/web/src/components/ThemeToggle.tsx cannot classify dynamic import(): argument is Identifier',
    ]);
  });

  it('fails when a dynamic import() names @prl/content literally', async () => {
    const walk = await planted(withExtra(theme, "export const load = import('@prl/content');"));
    assert.deepEqual(walk.problems, [
      "apps/web/src/components/ThemeToggle.tsx dynamically imports '@prl/content'",
    ]);
  });

  it('fails on a namespace import and on export *', async () => {
    const namespace = await planted(withExtra(theme, "import * as content from '@prl/content';"));
    const star = await planted(withExtra(theme, "export * from '@prl/content';"));
    assert.deepEqual(namespace.problems, [
      "apps/web/src/components/ThemeToggle.tsx value-imports '@prl/content'",
    ]);
    assert.deepEqual(star.problems, ["apps/web/src/components/ThemeToggle.tsx re-exports '@prl/content'"]);
    const equals = await planted(withExtra(theme, "import content = require('@prl/content');"));
    const computed = await planted(
      withExtra(
        theme,
        "declare const require: (id: string) => unknown;\nexport const via = require[name]('node:fs');",
      ),
    );
    assert.deepEqual(equals.problems, [
      "apps/web/src/components/ThemeToggle.tsx import-equals '@prl/content'",
    ]);
    assert.ok(
      computed.problems.some((problem) => problem.includes('cannot classify require()')),
      JSON.stringify(computed.problems),
    );
  });

  it('does not follow a type-only relative import into a module that loads @prl/content', async () => {
    const hop = client('components', 'client-content-type-hop.ts');
    const walk = await planted(
      new Map([
        [
          theme,
          `${readFileSync(theme, 'utf8')}\nimport type { Probe } from './client-content-type-hop.ts';\n`,
        ],
        [
          hop,
          "import { scenarios } from '@prl/content';\nexport type Probe = ReturnType<typeof scenarios>;\n",
        ],
      ]),
    );
    assert.deepEqual(walk.problems, []);
  });

  it('does not treat a later use client string as the directive', async () => {
    const file = client('client-content-not-a-client.ts');
    const walk = await planted(
      new Map([
        [
          file,
          "import { scenarios } from '@prl/content';\nconst label = 'use client';\nexport const scenariosAlias = scenarios;\n",
        ],
      ]),
    );
    assert.deepEqual(walk.problems, []);
    assert.ok(!walk.visited.includes(display(file)));
  });

  it('follows an @/ import and an extensionless index', async () => {
    const viaAlias = client('lib', 'client-content-alias.ts');
    const viaIndex = client('components', 'client-content-index', 'index.ts');
    const aliasWalk = await planted(
      new Map([
        [
          theme,
          `${readFileSync(theme, 'utf8')}\nimport { aliasProbe } from '@/lib/client-content-alias.ts';\n`,
        ],
        [viaAlias, "import { readFileSync } from 'node:fs';\nexport const aliasProbe = readFileSync;\n"],
      ]),
    );
    const indexWalk = await planted(
      new Map([
        [theme, `${readFileSync(theme, 'utf8')}\nimport { indexProbe } from './client-content-index';\n`],
        [viaIndex, "import { scenarios } from '@prl/content';\nexport const indexProbe = scenarios;\n"],
      ]),
    );
    assert.deepEqual(aliasWalk.problems, [
      "apps/web/src/components/ThemeToggle.tsx -> apps/web/src/lib/client-content-alias.ts value-imports node built-in 'node:fs'",
    ]);
    assert.deepEqual(indexWalk.problems, [
      "apps/web/src/components/ThemeToggle.tsx -> apps/web/src/components/client-content-index/index.ts value-imports '@prl/content'",
    ]);
  });

  it('refuses a non-literal worker URL and a missing relative file', async () => {
    const dynamicUrl = await planted(
      withExtra(theme, 'export const worker = (name: string): URL => new URL(name, import.meta.url);'),
    );
    const missing = await planted(withExtra(theme, "import { missing } from './no-such-client-module.ts';"));
    assert.deepEqual(dynamicUrl.problems, [
      'apps/web/src/components/ThemeToggle.tsx cannot classify new URL(..., import.meta.url): argument is Identifier',
    ]);
    assert.deepEqual(missing.problems, [
      "apps/web/src/components/ThemeToggle.tsx cannot resolve './no-such-client-module.ts'",
    ]);
  });

  it('fails on an unprefixed node built-in and on a mixed type-and-value import', async () => {
    const bare = await planted(withExtra(theme, "import fs from 'fs';"));
    const mixed = await planted(withExtra(theme, "import { type Scenario, scenarios } from '@prl/content';"));
    assert.deepEqual(bare.problems, [
      "apps/web/src/components/ThemeToggle.tsx value-imports node built-in 'fs'",
    ]);
    assert.deepEqual(mixed.problems, [
      "apps/web/src/components/ThemeToggle.tsx value-imports '@prl/content'",
    ]);
  });
});
