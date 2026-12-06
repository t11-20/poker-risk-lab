/**
 * A `'use client'` module under `apps/web/src` fails here when it can evaluate `@prl/content` or a
 * node built-in, including through a relative or `@/` edge inside that tree. Type-only imports are
 * erased and must pass. The entry list is checked again by a text scan, so the walk cannot agree
 * with a copy of itself. Workspace packages are not followed. `node:crypto` in the shipped browser
 * bundle is guarded by `scripts/client-bundle-audit.mjs` (`test:bundle`).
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

/**
 * Leading string-literal statements, comments aside. Not the SWC walk: a block comment can hide a
 * directive from a line regex, and Next keeps reading directives until the first other statement.
 */
function textIsUseClient(source: string): boolean {
  let index = 0;
  let client = false;
  const length = source.length;

  const skipGap = (): void => {
    while (index < length) {
      const ch = source.charAt(index);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
        index += 1;
        continue;
      }
      if (source.startsWith('//', index)) {
        index += 2;
        while (index < length && source.charAt(index) !== '\n') index += 1;
        continue;
      }
      if (source.startsWith('/*', index)) {
        const end = source.indexOf('*/', index + 2);
        index = end === -1 ? length : end + 2;
        continue;
      }
      return;
    }
  };

  while (index < length) {
    skipGap();
    if (index >= length) break;
    const quote = source.charAt(index);
    if (quote !== "'" && quote !== '"') break;
    index += 1;
    let value = '';
    let closed = false;
    while (index < length) {
      const ch = source.charAt(index);
      if (ch === '\\') {
        const esc = source.charAt(index + 1);
        if (esc === '') break;
        if (esc === 'n') value += '\n';
        else if (esc === 'r') value += '\r';
        else if (esc === 't') value += '\t';
        else value += esc;
        index += 2;
        continue;
      }
      if (ch === quote) {
        closed = true;
        index += 1;
        break;
      }
      if (ch === '\n' || ch === '\r') break;
      value += ch;
      index += 1;
    }
    if (!closed) break;
    while (source.charAt(index) === ' ' || source.charAt(index) === '\t') index += 1;
    const next = source.charAt(index);
    const comment = source.startsWith('//', index) || source.startsWith('/*', index);
    if (next === ';') index += 1;
    else if (next !== '' && next !== '\n' && next !== '\r' && !comment) break;
    if (value === 'use client') client = true;
  }
  return client;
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

describe('client modules under apps/web/src do not load @prl/content or node built-ins', () => {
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
    assert.deepEqual(
      walk.problems,
      [],
      'a client module under apps/web/src can evaluate @prl/content or a node built-in',
    );
  });
});

describe('NEGATIVE CONTROL — a planted import', () => {
  const theme = client('components', 'ThemeToggle.tsx');

  it('fails when a client module value-imports @prl/content', async () => {
    const walk = await planted(withExtra(theme, "import { scenarios } from '@prl/content';"));
    assert.deepEqual(walk.problems, ["apps/web/src/components/ThemeToggle.tsx value-imports '@prl/content'"]);
  });

  it('fails on a bare side-effect import of @prl/content', async () => {
    const walk = await planted(withExtra(theme, "import '@prl/content';"));
    assert.deepEqual(walk.problems, ["apps/web/src/components/ThemeToggle.tsx value-imports '@prl/content'"]);
  });

  it('refuses a specifier carrying a query or a fragment', async () => {
    const query = await planted(withExtra(theme, "import raw from '@prl/content?raw';"));
    const fragment = await planted(withExtra(theme, "import raw from '@prl/content#x';"));
    assert.deepEqual(query.problems, [
      'apps/web/src/components/ThemeToggle.tsx cannot classify value-imports: specifier "@prl/content?raw" is empty or has a query',
    ]);
    assert.deepEqual(fragment.problems, [
      'apps/web/src/components/ThemeToggle.tsx cannot classify value-imports: specifier "@prl/content#x" is empty or has a query',
    ]);
  });

  it('follows a .js specifier to the .ts file it names', async () => {
    const leaf = client('components', 'client-content-leaf.ts');
    const walk = await planted(
      new Map([
        [theme, `${readFileSync(theme, 'utf8')}\nimport { probeLeaf } from './client-content-leaf.js';\n`],
        [leaf, "import { scenarios } from '@prl/content';\nexport const probeLeaf = scenarios;\n"],
      ]),
    );
    assert.deepEqual(walk.problems, [
      "apps/web/src/components/ThemeToggle.tsx -> apps/web/src/components/client-content-leaf.ts value-imports '@prl/content'",
    ]);
  });

  it('fails on a subpath import of @prl/content', async () => {
    const walk = await planted(withExtra(theme, "import { spot } from '@prl/content/scenarios';"));
    assert.deepEqual(walk.problems, [
      "apps/web/src/components/ThemeToggle.tsx value-imports '@prl/content/scenarios'",
    ]);
  });

  it('fails on an unknown node: specifier', async () => {
    const walk = await planted(withExtra(theme, "import missing from 'node:not-a-real-module';"));
    assert.deepEqual(walk.problems, [
      "apps/web/src/components/ThemeToggle.tsx value-imports node built-in 'node:not-a-real-module'",
    ]);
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
  });

  it('fails on an import-equals of @prl/content', async () => {
    const walk = await planted(withExtra(theme, "import content = require('@prl/content');"));
    assert.deepEqual(walk.problems, ["apps/web/src/components/ThemeToggle.tsx import-equals '@prl/content'"]);
  });

  it('refuses a computed require() it cannot classify', async () => {
    const walk = await planted(
      withExtra(
        theme,
        "declare const require: (id: string) => unknown;\nexport const via = require[name]('node:fs');",
      ),
    );
    assert.deepEqual(walk.problems, [
      'apps/web/src/components/ThemeToggle.tsx cannot classify require(): property is not resolve',
    ]);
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
    assert.equal(
      textIsUseClient(
        "import { scenarios } from '@prl/content';\nconst label = 'use client';\nexport const scenariosAlias = scenarios;\n",
      ),
      false,
    );
    assert.deepEqual(walk.problems, []);
    assert.ok(!walk.visited.includes(display(file)));
  });

  it("fails when 'use client' follows another prologue directive", async () => {
    const source =
      "'use strict';\n'use client';\nimport { scenarios } from '@prl/content';\nexport const a = scenarios;\n";
    assert.equal(textIsUseClient(source), true);
    assert.equal(textIsUseClient("'use client';\n'use strict';\nexport const a = 1;\n"), true);
    assert.equal(textIsUseClient("'use no memo';\n'use client';\nexport const a = 1;\n"), true);
    assert.equal(textIsUseClient("import { a } from './a.ts';\n'use client';\n"), false);
    const file = client('components', 'client-content-strict-client.tsx');
    const walk = await planted(new Map([[file, source]]));
    assert.ok(walk.clientEntries.includes(display(file)));
    assert.deepEqual(walk.problems, [
      "apps/web/src/components/client-content-strict-client.tsx value-imports '@prl/content'",
    ]);
  });

  it('follows export * as a value edge and allows a local or type-only one', async () => {
    const local = await planted(withExtra(theme, "export * as themeApi from '../lib/theme.ts';"));
    const typeOnly = await planted(withExtra(theme, "export type * as content from '@prl/content';"));
    const value = await planted(withExtra(theme, "export * as content from '@prl/content';"));
    assert.deepEqual(local.problems, []);
    assert.deepEqual(typeOnly.problems, []);
    assert.deepEqual(value.problems, ["apps/web/src/components/ThemeToggle.tsx re-exports '@prl/content'"]);
  });

  it('fails when import() of @prl/content is wrapped in as, satisfies, or !', async () => {
    const asserted = await planted(
      withExtra(theme, "export const load = import('@prl/content') as Promise<unknown>;"),
    );
    const nonNull = await planted(withExtra(theme, "export const load = import('@prl/content')!;"));
    const satisfied = await planted(
      withExtra(theme, "export const load = import('@prl/content') satisfies Promise<unknown>;"),
    );
    const expected = ["apps/web/src/components/ThemeToggle.tsx dynamically imports '@prl/content'"];
    assert.deepEqual(asserted.problems, expected);
    assert.deepEqual(nonNull.problems, expected);
    assert.deepEqual(satisfied.problems, expected);
  });

  it('fails on a plain require() of a node built-in', async () => {
    const walk = await planted(
      withExtra(
        theme,
        "declare const require: (id: string) => unknown;\nexport const fs = require('node:fs');",
      ),
    );
    assert.deepEqual(walk.problems, [
      "apps/web/src/components/ThemeToggle.tsx requires node built-in 'node:fs'",
    ]);
  });

  it('fails on require.resolve() of @prl/content', async () => {
    const walk = await planted(
      withExtra(
        theme,
        "declare const require: { resolve(id: string): string };\nexport const resolved = require.resolve('@prl/content');",
      ),
    );
    assert.deepEqual(walk.problems, ["apps/web/src/components/ThemeToggle.tsx requires '@prl/content'"]);
  });

  it('fails on createRequire()() of a node built-in', async () => {
    const walk = await planted(
      withExtra(
        theme,
        "declare function createRequire(id: string): (id: string) => unknown;\nexport const fs = createRequire(import.meta.url)('node:fs');",
      ),
    );
    assert.deepEqual(walk.problems, [
      "apps/web/src/components/ThemeToggle.tsx requires node built-in 'node:fs'",
    ]);
  });

  it('reports a reached module that will not parse', async () => {
    const hop = client('components', 'client-content-unparsed.ts');
    const walk = await planted(
      new Map([
        [theme, `${readFileSync(theme, 'utf8')}\nimport { broken } from './client-content-unparsed.ts';\n`],
        [hop, 'export const = ;\n'],
      ]),
    );
    assert.equal(walk.problems.length, 1);
    assert.match(
      walk.problems[0] ?? '',
      /^apps\/web\/src\/components\/client-content-unparsed\.ts cannot be parsed:/u,
    );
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
