/**
 * Counts JSX text and a string constant that reaches the screen: a JSX child (including a same-file
 * binding, a template's static text and `+`), an `aria-label`, `title`, `alt` or `placeholder`, or
 * other prose in the file. Comments, non-reader attributes, imports, directives, `throw`, `console.*`,
 * `assert*`, type-position literals, SVG path data, object keys and identifier paths are skipped, and
 * adjacent words in one element are joined before sentences are split, including across inline tags.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SyntaxKind } from 'typescript/unstable/ast';
import { API } from 'typescript/unstable/sync';

const READER_ATTRIBUTES = new Set(['aria-label', 'title', 'alt', 'placeholder']);

/** Inline tags do not end a sentence. A block tag does, and is measured as its own element. */
const INLINE_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'cite',
  'code',
  'em',
  'i',
  'Link',
  'mark',
  'q',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'u',
]);

const UNWRAP_KINDS = new Set(
  [
    SyntaxKind.ParenthesizedExpression,
    SyntaxKind.AsExpression,
    SyntaxKind.SatisfiesExpression,
    SyntaxKind.TypeAssertionExpression,
    SyntaxKind.NonNullExpression,
  ].filter((kind) => kind !== undefined),
);

const NAMED_ENTITIES = new Map([
  ['amp', '&'],
  ['apos', "'"],
  ['gt', '>'],
  ['lt', '<'],
  ['nbsp', ' '],
  ['quot', '"'],
]);

let session;

function ensureSession() {
  if (session) return session;
  const dir = mkdtempSync(join(tmpdir(), 'prl-copy-budget-'));
  const ts = join(dir, 'probe.ts');
  const tsx = join(dir, 'probe.tsx');
  writeFileSync(ts, 'export {}\n');
  writeFileSync(tsx, 'export {}\n');
  writeFileSync(
    join(dir, 'tsconfig.json'),
    `${JSON.stringify({
      compilerOptions: {
        jsx: 'react-jsx',
        module: 'ESNext',
        moduleResolution: 'bundler',
        noEmit: true,
        strict: true,
        target: 'ES2022',
      },
      files: ['probe.ts', 'probe.tsx'],
    })}\n`,
  );
  const api = new API({ cwd: dir });
  // The parser is a child process. Unref it so a test run can finish, and close it on the way out.
  const child = api.client?.channel?.child;
  if (child === undefined) throw new Error('copy budget: TypeScript parser child is missing');
  child.unref();
  child.stdout?.unref();
  child.stdin?.unref();
  api.updateSnapshot({ openProject: join(dir, 'tsconfig.json') });
  process.on('exit', () => {
    try {
      api.close();
    } catch {
      // The process is already on the way out.
    }
  });
  session = { api, ts, tsx };
  return session;
}

function parseSource(source, fileName) {
  const current = ensureSession();
  const tsx = fileName.endsWith('.tsx') || fileName.endsWith('.jsx');
  const target = tsx ? current.tsx : current.ts;
  writeFileSync(target, source);
  const snap = current.api.updateSnapshot({ fileChanges: { changed: [target] } });
  const project = snap.getDefaultProjectForFile(target) ?? snap.getProjects()[0];
  if (project === undefined) throw new Error('copy budget: TypeScript parser returned no project');
  const tree = project.program.getSourceFile(target);
  if (tree === undefined) throw new Error(`copy budget: TypeScript parser returned no tree for ${fileName}`);
  return tree;
}

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (whole, body) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    }
    if (body.startsWith('#')) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return NAMED_ENTITIES.get(body) ?? whole;
  });
}

function normalize(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function hasWord(text) {
  return /[\p{L}\p{N}]/u.test(text);
}

/** Prose, as opposed to an identifier, a path or SVG path data. */
export function isReaderString(body) {
  if (!/[A-Za-z]/.test(body)) return false;
  if (!/[\s.!?]/.test(body)) return false;
  if (/^[\w./:#@?-]+$/.test(body)) return false;
  if (isSvgPath(body)) return false;
  return true;
}

function isSvgPath(text) {
  const compact = text.trim();
  if (!/^[Mm]/.test(compact)) return false;
  return /^[MmLlHhVvCcSsQqTtAaZz0-9\s,.\-+]+$/.test(compact);
}

function unwrap(expr) {
  let current = expr;
  while (current && UNWRAP_KINDS.has(current.kind)) current = current.expression;
  return current;
}

function calleeName(expr) {
  const node = unwrap(expr);
  if (!node) return '';
  if (node.kind === SyntaxKind.Identifier) return node.text;
  if (node.kind === SyntaxKind.PropertyAccessExpression) {
    const left = calleeName(node.expression);
    const right = node.name?.text ?? '';
    return left === '' ? right : `${left}.${right}`;
  }
  return '';
}

function attributeName(attr) {
  const name = attr.name;
  if (!name) return '';
  if (name.kind === SyntaxKind.Identifier) return name.text;
  if (name.kind === SyntaxKind.JsxNamespacedName) return `${name.namespace.text}:${name.name.text}`;
  return '';
}

function attributeExpression(attr) {
  const init = attr.initializer;
  if (!init) return undefined;
  if (init.kind === SyntaxKind.StringLiteral) return init;
  if (init.kind === SyntaxKind.JsxExpression) return init.expression;
  return undefined;
}

function attributesOf(node) {
  const host = node.openingElement ?? node;
  return (host.attributes?.properties ?? []).filter((prop) => prop.kind === SyntaxKind.JsxAttribute);
}

function tagName(node) {
  const tag = node.tagName ?? node.openingElement?.tagName;
  if (!tag) return '';
  if (tag.kind === SyntaxKind.Identifier) return tag.text;
  if (tag.kind === SyntaxKind.PropertyAccessExpression) return tag.name?.text ?? '';
  return '';
}

function jsxAncestor(node) {
  let parent = node.parent;
  while (parent) {
    if (parent.kind === SyntaxKind.JsxElement || parent.kind === SyntaxKind.JsxFragment) return parent;
    parent = parent.parent;
  }
  return null;
}

function absorbed(node) {
  if (node.kind === SyntaxKind.JsxSelfClosingElement) return false;
  if (jsxAncestor(node) === null) return false;
  if (node.kind === SyntaxKind.JsxFragment) return true;
  return node.kind === SyntaxKind.JsxElement && INLINE_TAGS.has(tagName(node));
}

function bindingIn(node, name) {
  for (const param of node.parameters ?? []) {
    if (param.name?.kind === SyntaxKind.Identifier && param.name.text === name && param.initializer) {
      return param.initializer;
    }
  }
  for (const statement of node.statements ?? []) {
    if (statement.kind !== SyntaxKind.VariableStatement) continue;
    for (const decl of statement.declarationList?.declarations ?? []) {
      if (decl.name?.kind === SyntaxKind.Identifier && decl.name.text === name && decl.initializer) {
        return decl.initializer;
      }
    }
  }
  return null;
}

function lookup(ident) {
  let node = ident.parent;
  while (node) {
    const found = bindingIn(node, ident.text);
    if (found) return found;
    node = node.parent;
  }
  return null;
}

function markSkip(node, skip) {
  if (!node || skip.has(node)) return;
  skip.add(node);
  node.forEachChild((child) => markSkip(child, skip));
}

function literalText(node) {
  if (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral) {
    return node.text;
  }
  if (node.kind === SyntaxKind.TemplateExpression) {
    let text = node.head?.text ?? '';
    for (const span of node.templateSpans ?? []) text += span.literal?.text ?? '';
    return text;
  }
  return '';
}

function joinAlt(left, right) {
  const parts = [left, right].map((part) => normalize(part)).filter((part) => part !== '');
  return parts.map((part) => (/[.!?]$/.test(part) ? part : `${part}.`)).join(' ');
}

function objectProperties(expr, stack) {
  let target = unwrap(expr);
  if (!target) return null;
  if (target.kind === SyntaxKind.Identifier) {
    const init = lookup(target);
    if (!init || stack.has(init)) return null;
    stack.add(init);
    target = unwrap(init);
  }
  if (!target || target.kind !== SyntaxKind.ObjectLiteralExpression) return null;
  const map = new Map();
  for (const prop of target.properties ?? []) {
    if (prop.kind !== SyntaxKind.PropertyAssignment || prop.initializer === undefined) continue;
    if (prop.name?.kind === SyntaxKind.Identifier || prop.name?.kind === SyntaxKind.StringLiteral) {
      map.set(prop.name.text, prop.initializer);
    }
  }
  return map;
}

function evalReader(expr, stack, skip) {
  const node = unwrap(expr);
  if (!node || stack.has(node)) return '';
  if (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral) {
    skip.add(node);
    return node.text ?? '';
  }
  if (node.kind === SyntaxKind.TemplateExpression) {
    markSkip(node, skip);
    return literalText(node);
  }
  if (node.kind === SyntaxKind.BinaryExpression) {
    const op = node.operatorToken?.kind;
    if (op === SyntaxKind.PlusToken) {
      return evalReader(node.left, stack, skip) + evalReader(node.right, stack, skip);
    }
    if (op === SyntaxKind.AmpersandAmpersandToken || op === SyntaxKind.BarBarToken) {
      return joinAlt(evalReader(node.left, stack, skip), evalReader(node.right, stack, skip));
    }
    return '';
  }
  if (node.kind === SyntaxKind.ConditionalExpression) {
    return joinAlt(evalReader(node.whenTrue, stack, skip), evalReader(node.whenFalse, stack, skip));
  }
  if (node.kind === SyntaxKind.Identifier) {
    const init = lookup(node);
    if (!init || stack.has(init)) return '';
    stack.add(init);
    return evalReader(init, stack, skip);
  }
  if (node.kind === SyntaxKind.PropertyAccessExpression && node.name?.kind === SyntaxKind.Identifier) {
    const props = objectProperties(node.expression, stack);
    const init = props?.get(node.name.text);
    return init === undefined ? '' : evalReader(init, stack, skip);
  }
  if (SyntaxKind.ElementAccessExpression !== undefined && node.kind === SyntaxKind.ElementAccessExpression) {
    const index = unwrap(node.argumentExpression);
    if (
      index &&
      (index.kind === SyntaxKind.StringLiteral || index.kind === SyntaxKind.NoSubstitutionTemplateLiteral)
    ) {
      const props = objectProperties(node.expression, stack);
      const init = props?.get(index.text);
      return init === undefined ? '' : evalReader(init, stack, skip);
    }
    return '';
  }
  if (
    node.kind === SyntaxKind.JsxFragment ||
    (node.kind === SyntaxKind.JsxElement && INLINE_TAGS.has(tagName(node)))
  ) {
    return flowText(node, skip);
  }
  return '';
}

function flowText(node, skip) {
  const parts = [];
  for (const child of node.children ?? []) appendFlow(child, parts, skip);
  return parts.join('');
}

function appendFlow(child, parts, skip) {
  if (child.kind === SyntaxKind.JsxText || child.kind === SyntaxKind.JsxTextAllWhiteSpaces) {
    parts.push(decodeEntities(child.text ?? ''));
    return;
  }
  if (child.kind === SyntaxKind.JsxExpression) {
    parts.push(evalReader(child.expression, new Set(), skip));
    return;
  }
  if (child.kind === SyntaxKind.JsxFragment) {
    for (const grandchild of child.children ?? []) appendFlow(grandchild, parts, skip);
    return;
  }
  if (child.kind === SyntaxKind.JsxElement && INLINE_TAGS.has(tagName(child))) {
    parts.push(flowText(child, skip));
  }
}

function excludeTree(expr, stack, skip) {
  const node = unwrap(expr);
  if (!node || stack.has(node)) return;
  stack.add(node);
  if (node.kind === SyntaxKind.Identifier) {
    const init = lookup(node);
    if (init) excludeTree(init, stack, skip);
    return;
  }
  if (
    node.kind === SyntaxKind.StringLiteral ||
    node.kind === SyntaxKind.NoSubstitutionTemplateLiteral ||
    node.kind === SyntaxKind.TemplateExpression
  ) {
    markSkip(node, skip);
    return;
  }
  node.forEachChild((child) => excludeTree(child, stack, skip));
}

function isAssertOrConsole(name) {
  return name === 'console' || name.startsWith('console.') || name === 'assert' || name.startsWith('assert.');
}

function excludeNonReader(node, skip) {
  if (node.kind === SyntaxKind.JsxAttribute && !READER_ATTRIBUTES.has(attributeName(node))) {
    excludeTree(attributeExpression(node), new Set(), skip);
  }
  if (node.kind === SyntaxKind.ThrowStatement) markSkip(node.expression, skip);
  if (node.kind === SyntaxKind.CallExpression && isAssertOrConsole(calleeName(node.expression))) {
    for (const arg of node.arguments ?? []) markSkip(arg, skip);
  }
  if (node.kind === SyntaxKind.LiteralType) markSkip(node, skip);
  if (
    (node.kind === SyntaxKind.ImportDeclaration || node.kind === SyntaxKind.ExportDeclaration) &&
    node.moduleSpecifier
  ) {
    markSkip(node.moduleSpecifier, skip);
  }
  if (
    (node.kind === SyntaxKind.PropertyAssignment || node.kind === SyntaxKind.PropertySignature) &&
    node.name?.kind === SyntaxKind.StringLiteral
  ) {
    markSkip(node.name, skip);
  }
  const statements = node.statements;
  if (statements) {
    for (const statement of statements) {
      if (statement.kind !== SyntaxKind.ExpressionStatement) break;
      if (statement.expression?.kind !== SyntaxKind.StringLiteral) break;
      markSkip(statement, skip);
    }
  }
  node.forEachChild((child) => excludeNonReader(child, skip));
}

function emitJsx(node, chunks, skip) {
  if (
    node.kind === SyntaxKind.JsxElement ||
    node.kind === SyntaxKind.JsxFragment ||
    node.kind === SyntaxKind.JsxSelfClosingElement
  ) {
    if (!absorbed(node)) {
      const text = normalize(flowText(node, skip));
      if (hasWord(text)) chunks.push(text);
    }
    if (node.kind !== SyntaxKind.JsxFragment) {
      for (const attr of attributesOf(node)) {
        if (!READER_ATTRIBUTES.has(attributeName(attr))) continue;
        const text = normalize(evalReader(attributeExpression(attr), new Set(), skip));
        if (hasWord(text)) chunks.push(text);
      }
    }
  }
  node.forEachChild((child) => emitJsx(child, chunks, skip));
}

function topPlus(node) {
  let current = node;
  while (
    current.parent?.kind === SyntaxKind.BinaryExpression &&
    current.parent.operatorToken?.kind === SyntaxKind.PlusToken
  ) {
    current = current.parent;
  }
  return current;
}

function emitLooseStrings(node, chunks, skip) {
  if (skip.has(node)) return;
  if (
    node.kind === SyntaxKind.StringLiteral ||
    node.kind === SyntaxKind.NoSubstitutionTemplateLiteral ||
    node.kind === SyntaxKind.TemplateExpression
  ) {
    const top = topPlus(node);
    if (top !== node) {
      if (!skip.has(top)) {
        const text = normalize(evalReader(top, new Set(), skip));
        markSkip(top, skip);
        if (isReaderString(text)) chunks.push(text);
      }
      return;
    }
    const text = normalize(literalText(node));
    markSkip(node, skip);
    if (isReaderString(text)) chunks.push(text);
    return;
  }
  node.forEachChild((child) => emitLooseStrings(child, chunks, skip));
}

/** Reader-visible chunks of one source file, in source order. `fileName` selects the script kind. */
export function extractReaderChunks(source, fileName = 'probe.tsx') {
  const tree = parseSource(source, fileName);
  const skip = new Set();
  excludeNonReader(tree, skip);
  const chunks = [];
  emitJsx(tree, chunks, skip);
  emitLooseStrings(tree, chunks, skip);
  return chunks;
}
