/**
 * `@prl/content` reads its JSON with `node:fs`, so a browser module must not load it. The walk
 * starts at every `'use client'` module under `apps/web/src` and follows value imports (relative
 * or `@/`) inside that tree, including re-exports, `import()`, `require()`, and
 * `new URL(specifier, import.meta.url)`. That constructor is how a client module starts a worker,
 * which is still a browser context. A node built-in is refused only in a module this walk reads.
 * `node:crypto` inside a workspace package is outside that tree: `scripts/client-bundle-audit.mjs`
 * (`test:bundle`) guards the shipped browser bundle. A type-only import is erased, so it is not an
 * edge. Anything this cannot classify is a failure, because skipping it would hide the import.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTsx, type SwcNode } from './mount-path.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const SRC = resolve(HERE, '..', 'src');

const CODE_EXT = ['.ts', '.tsx', '.mts', '.cts'] as const;
/** Not TypeScript, so they have no imports for this walk to follow. */
const ASSET_EXT = new Set([
  '.css',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.txt',
  '.md',
  '.json',
  '.map',
]);

const UNWRAP = new Set([
  'ParenthesisExpression',
  'TsAsExpression',
  'TsSatisfiesExpression',
  'TsConstAssertion',
]);

/** Import-node types that are not themselves a module load. */
const KNOWN_IMPORT_NODES = new Set([
  'ImportDeclaration',
  'ImportSpecifier',
  'ImportDefaultSpecifier',
  'ImportNamespaceSpecifier',
  'Import',
]);

/**
 * Bindings an import or re-export can carry. `export * as ns` is an ExportNamespaceSpecifier, and
 * `export v from` is an ExportDefaultSpecifier; both load a value, so neither is an unknown shape.
 */
const BINDING_SPECIFIERS = new Set([
  'ImportSpecifier',
  'ExportSpecifier',
  'ImportDefaultSpecifier',
  'ImportNamespaceSpecifier',
  'ExportNamespaceSpecifier',
  'ExportDefaultSpecifier',
]);

export interface ClientContentWalk {
  /** Repo-relative paths of `'use client'` modules, sorted. */
  readonly clientEntries: readonly string[];
  /** Repo-relative paths of those modules and every module a value edge reaches, sorted. */
  readonly visited: readonly string[];
  /** One line per forbidden import, unreadable specifier, or module that would not parse. */
  readonly problems: readonly string[];
}

interface Edges {
  readonly follow: string[];
  readonly problems: string[];
}

type Local =
  | { readonly kind: 'external' }
  | { readonly kind: 'asset' }
  | { readonly kind: 'unknown-extension' }
  | { readonly kind: 'candidates'; readonly paths: readonly string[] };

type Literal = string | { readonly reason: string };

const isNode = (value: unknown): value is SwcNode =>
  typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';

const child = (node: SwcNode, key: string): SwcNode | null => {
  const value = node[key];
  return isNode(value) ? value : null;
};

const list = (node: SwcNode | null, key: string): readonly unknown[] => {
  const value = node?.[key];
  return Array.isArray(value) ? value : [];
};

const display = (file: string): string => relative(REPO, file).split(sep).join('/');

const isSourceName = (file: string): boolean => {
  if (file.endsWith('.d.ts')) return false;
  return CODE_EXT.some((ext) => file.endsWith(ext));
};

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(path));
    else if (entry.isFile() && isSourceName(entry.name)) found.push(path);
  }
  return found;
}

function filesToScan(overrides: ReadonlyMap<string, string> | undefined): string[] {
  const files = new Set(sourceFiles(SRC));
  if (overrides === undefined) return [...files];
  const prefix = `${SRC}${sep}`;
  for (const file of overrides.keys()) {
    if (file.startsWith(prefix) && isSourceName(file)) files.add(file);
  }
  return [...files];
}

/**
 * Next treats every leading string literal as a directive, so `'use client'` after `'use strict'`
 * is still the client boundary. A string after any other statement is data.
 */
function isUseClient(module: SwcNode): boolean {
  let client = false;
  for (const statement of list(module, 'body')) {
    if (!isNode(statement) || statement.type !== 'ExpressionStatement') break;
    const expression = child(statement, 'expression');
    if (expression?.type !== 'StringLiteral') break;
    if (expression['value'] === 'use client') client = true;
  }
  return client;
}

function forbidden(spec: string): string | null {
  if (spec === '@prl/content' || spec.startsWith('@prl/content/')) return `'${spec}'`;
  // `fs` and `node:fs` are the same module. An unknown `node:` specifier is still that protocol.
  if (spec.startsWith('node:') || isBuiltin(spec)) return `node built-in '${spec}'`;
  return null;
}

function jsCandidates(base: string, ext: string): readonly string[] {
  const stem = base.slice(0, -ext.length);
  if (ext === '.jsx') return [`${stem}.tsx`, `${stem}.ts`];
  if (ext === '.mjs') return [`${stem}.mts`, `${stem}.ts`];
  if (ext === '.cjs') return [`${stem}.cts`, `${stem}.ts`];
  return [`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`];
}

/** Where a relative or `@/` specifier points, before existence is checked. */
function classifyLocal(fromFile: string, spec: string): Local {
  const local =
    spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..' || spec.startsWith('@/');
  if (!local) return { kind: 'external' };
  const base = resolve(spec.startsWith('@/') ? join(SRC, spec.slice(2)) : join(dirname(fromFile), spec));
  const ext = extname(base);
  if (ASSET_EXT.has(ext)) return { kind: 'asset' };
  if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') {
    return { kind: 'candidates', paths: [base] };
  }
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
    return { kind: 'candidates', paths: jsCandidates(base, ext) };
  }
  if (ext === '') {
    const paths: string[] = [];
    for (const code of CODE_EXT) paths.push(`${base}${code}`);
    for (const code of CODE_EXT) paths.push(join(base, `index${code}`));
    return { kind: 'candidates', paths };
  }
  return { kind: 'unknown-extension' };
}

function literalSpecifier(expression: SwcNode | null): Literal {
  let current = expression;
  while (current !== null && UNWRAP.has(current.type)) current = child(current, 'expression');
  if (current === null) return { reason: 'has no argument' };
  if (current.type === 'StringLiteral' && typeof current['value'] === 'string') return current['value'];
  if (current.type === 'TemplateLiteral' && list(current, 'expressions').length === 0) {
    const cooked = list(current, 'quasis')
      .map((quasi) => (isNode(quasi) && typeof quasi['cooked'] === 'string' ? quasi['cooked'] : ''))
      .join('');
    return cooked;
  }
  return { reason: `argument is ${current.type}` };
}

/** The expression of a call or `new` argument. SWC wraps it as `{ spread, expression }`. */
function argumentExpression(args: readonly unknown[], index: number): SwcNode | { readonly reason: string } {
  const arg = args[index];
  if (arg === undefined) return { reason: 'has no argument' };
  if (!isNode(arg)) {
    if (typeof arg === 'object' && arg !== null) {
      const record = arg as { spread?: unknown; expression?: unknown };
      if (record.spread !== null && record.spread !== undefined) return { reason: 'argument is spread' };
      return isNode(record.expression) ? record.expression : { reason: 'argument has no expression' };
    }
    return { reason: 'argument is not a node' };
  }
  if (arg.type === 'SpreadElement') return { reason: 'argument is spread' };
  return arg;
}

function loadKind(node: SwcNode): 'type' | 'value' | 'unclassifiable' {
  if (node['typeOnly'] === true) return 'type';
  const specs = list(node, 'specifiers');
  if (specs.length === 0) return 'value';
  let types = 0;
  for (const spec of specs) {
    if (!isNode(spec) || !BINDING_SPECIFIERS.has(spec.type)) return 'unclassifiable';
    if (spec['isTypeOnly'] === true) types += 1;
  }
  // `import { type X }` sets the flag on each specifier, not on the declaration.
  return types === specs.length ? 'type' : 'value';
}

function sourceText(node: SwcNode): Literal | null {
  const source = node['source'];
  if (source === null || source === undefined) return null;
  if (isNode(source) && source.type === 'StringLiteral' && typeof source['value'] === 'string') {
    return source['value'];
  }
  return { reason: `specifier is ${isNode(source) ? source.type : typeof source}` };
}

function isImportMetaUrl(node: SwcNode | null): boolean {
  if (node?.type !== 'MemberExpression' || node['computed'] === true) return false;
  const object = child(node, 'object');
  const property = child(node, 'property');
  return object?.type === 'MetaProperty' && object['kind'] === 'import.meta' && property?.['value'] === 'url';
}

function edgesOf(module: SwcNode, fromFile: string, exists: (file: string) => boolean): Edges {
  const follow: string[] = [];
  const problems: string[] = [];

  const noteSpecifier = (spec: string, verb: string): void => {
    if (spec.length === 0 || spec.includes('?') || spec.includes('#')) {
      problems.push(`cannot classify ${verb}: specifier ${JSON.stringify(spec)} is empty or has a query`);
      return;
    }
    const ban = forbidden(spec);
    if (ban !== null) {
      problems.push(`${verb} ${ban}`);
      return;
    }
    const local = classifyLocal(fromFile, spec);
    if (local.kind === 'external' || local.kind === 'asset') return;
    if (local.kind === 'unknown-extension') {
      problems.push(`cannot classify ${verb}: '${spec}' has an extension this walk does not read`);
      return;
    }
    const resolved = local.paths.find((path) => exists(path));
    if (resolved === undefined) problems.push(`cannot resolve '${spec}'`);
    else follow.push(resolved);
  };

  const noteLiteral = (
    expression: SwcNode | { readonly reason: string },
    verb: string,
    form: string,
  ): void => {
    if (!isNode(expression)) {
      problems.push(`cannot classify ${form}: ${expression.reason}`);
      return;
    }
    const spec = literalSpecifier(expression);
    if (typeof spec !== 'string') problems.push(`cannot classify ${form}: ${spec.reason}`);
    else noteSpecifier(spec, verb);
  };

  const noteDeclaration = (node: SwcNode, verb: string): void => {
    const kind = loadKind(node);
    if (kind === 'unclassifiable') {
      problems.push(`cannot classify ${verb}: a specifier has an unexpected shape`);
      return;
    }
    if (kind === 'type') return;
    const source = sourceText(node);
    if (source === null) problems.push(`cannot classify ${verb}: missing specifier`);
    else if (typeof source !== 'string') problems.push(`cannot classify ${verb}: ${source.reason}`);
    else noteSpecifier(source, verb);
  };

  const noteCall = (node: SwcNode): void => {
    const callee = child(node, 'callee');
    const args = list(node, 'arguments');
    if (callee?.type === 'Import') {
      noteLiteral(argumentExpression(args, 0), 'dynamically imports', 'dynamic import()');
      return;
    }
    if (callee?.type === 'Identifier' && callee['value'] === 'require') {
      noteLiteral(argumentExpression(args, 0), 'requires', 'require()');
      return;
    }
    if (callee?.type === 'MemberExpression' && child(callee, 'object')?.['value'] === 'require') {
      // `require[name]()` cannot be shown to be, or not be, `require.resolve`.
      if (callee['computed'] === true || child(callee, 'property')?.['value'] !== 'resolve') {
        problems.push('cannot classify require(): property is not resolve');
        return;
      }
      noteLiteral(argumentExpression(args, 0), 'requires', 'require.resolve()');
      return;
    }
    const inner = callee?.type === 'ParenthesisExpression' ? child(callee, 'expression') : callee;
    if (inner?.type === 'CallExpression' && child(inner, 'callee')?.['value'] === 'createRequire') {
      noteLiteral(argumentExpression(args, 0), 'requires', 'createRequire()()');
    }
  };

  const noteUrl = (node: SwcNode): void => {
    if (child(node, 'callee')?.['value'] !== 'URL') return;
    const args = list(node, 'arguments');
    const base = argumentExpression(args, 1);
    if (!isNode(base) || !isImportMetaUrl(base)) return;
    noteLiteral(argumentExpression(args, 0), 'worker-loads', 'new URL(..., import.meta.url)');
  };

  const noteEquals = (node: SwcNode): void => {
    if (node['isTypeOnly'] === true) return;
    const ref = child(node, 'moduleRef');
    if (ref?.type !== 'TsExternalModuleReference') return;
    const spec = literalSpecifier(child(ref, 'expression'));
    if (typeof spec !== 'string') problems.push(`cannot classify import-equals: ${spec.reason}`);
    else noteSpecifier(spec, 'import-equals');
  };

  const noteTypeImport = (node: SwcNode): void => {
    const spec = literalSpecifier(child(node, 'argument'));
    // `import('mod')` in a type position is erased. A non-literal still cannot be shown to be one.
    if (typeof spec !== 'string') problems.push(`cannot classify type import(): ${spec.reason}`);
  };

  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    if (isNode(value)) {
      if (value.type === 'TsImportType') {
        noteTypeImport(value);
        return;
      }
      if (value.type === 'TsImportEqualsDeclaration') {
        noteEquals(value);
        return;
      }
      if (value.type.startsWith('Ts')) {
        for (const nested of Object.values(value)) walk(nested);
        return;
      }
      if (value.type === 'ImportDeclaration') noteDeclaration(value, 'value-imports');
      else if (value.type === 'ExportAllDeclaration') noteDeclaration(value, 're-exports');
      else if (value.type === 'ExportNamedDeclaration' && value['source'] != null) {
        noteDeclaration(value, 're-exports');
      } else if (value.type === 'CallExpression' || value.type === 'NewExpression') {
        if (value.type === 'CallExpression') noteCall(value);
        noteUrl(value);
      } else if (value.type.includes('Import') && !KNOWN_IMPORT_NODES.has(value.type)) {
        problems.push(`cannot classify import node ${value.type}`);
      }
    }
    for (const nested of Object.values(value)) walk(nested);
  };

  walk(module);
  return { follow, problems };
}

/**
 * Modules a browser can evaluate, starting from `'use client'`. `overrides` replaces file text
 * (and can add a file that is not on disk) so a control can plant an import without writing source.
 */
export async function walkClientContentImports(
  overrides?: ReadonlyMap<string, string>,
): Promise<ClientContentWalk> {
  const read = (file: string): string => {
    const replaced = overrides?.get(file);
    return replaced !== undefined ? replaced : readFileSync(file, 'utf8');
  };
  const exists = (file: string): boolean => overrides?.has(file) === true || existsSync(file);
  const cache = new Map<string, SwcNode | null>();
  const problems: string[] = [];

  const load = async (file: string, chain: readonly string[]): Promise<SwcNode | null> => {
    if (cache.has(file)) return cache.get(file) ?? null;
    const where = chain.map(display).join(' -> ');
    try {
      const module = await parseTsx(read(file), file);
      cache.set(file, module);
      return module;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      cache.set(file, null);
      problems.push(`${where} cannot be parsed: ${message}`);
      return null;
    }
  };

  const entries: string[] = [];
  for (const file of filesToScan(overrides)) {
    const module = await load(file, [file]);
    if (module !== null && isUseClient(module)) entries.push(file);
  }

  const visited: string[] = [];
  const seen = new Set<string>();
  const queue: { file: string; chain: string[] }[] = [];
  for (const file of entries) {
    seen.add(file);
    visited.push(file);
    queue.push({ file, chain: [file] });
  }

  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    if (current === undefined) break;
    const module = await load(current.file, current.chain);
    if (module === null) continue;
    const edges = edgesOf(module, current.file, exists);
    const prefix = current.chain.map(display).join(' -> ');
    for (const problem of edges.problems) problems.push(`${prefix} ${problem}`);
    for (const next of edges.follow) {
      if (seen.has(next)) continue;
      seen.add(next);
      visited.push(next);
      queue.push({ file: next, chain: [...current.chain, next] });
    }
  }

  return {
    clientEntries: entries.map(display).sort(),
    visited: visited.map(display).sort(),
    problems: [...new Set(problems)].sort(),
  };
}
