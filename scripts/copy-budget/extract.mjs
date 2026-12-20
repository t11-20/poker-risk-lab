/**
 * Counts every piece of text in a page file that a reader can meet. JSX text is joined across inline
 * tags and counted as it stands. Any other string, wherever it sits, counts when it reads as prose,
 * unless it is in one of the non-reader contexts named below.
 */

import { SyntaxKind } from 'typescript/unstable/ast';
import { API } from 'typescript/unstable/sync';

/** Attributes whose value a reader meets even when it is one lower-case word. */
export const READER_ATTRIBUTES = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'placeholder',
  'title',
]);

/** Attributes that hold a class, an id, a URL, a token or a style. Followed through a same-file binding. */
export const NON_READER_ATTRIBUTES = new Set([
  'accept',
  'action',
  'aria-activedescendant',
  'aria-atomic',
  'aria-autocomplete',
  'aria-busy',
  'aria-checked',
  'aria-controls',
  'aria-current',
  'aria-describedby',
  'aria-details',
  'aria-disabled',
  'aria-errormessage',
  'aria-expanded',
  'aria-flowto',
  'aria-haspopup',
  'aria-hidden',
  'aria-invalid',
  'aria-labelledby',
  'aria-live',
  'aria-modal',
  'aria-orientation',
  'aria-owns',
  'aria-pressed',
  'aria-relevant',
  'aria-selected',
  'aria-sort',
  'as',
  'autoComplete',
  'class',
  'className',
  'content',
  'd',
  'dir',
  'encType',
  'enterKeyHint',
  'fill',
  'form',
  'headers',
  'href',
  'htmlFor',
  'id',
  'inputMode',
  'key',
  'lang',
  'media',
  'method',
  'name',
  'pattern',
  'points',
  'ref',
  'rel',
  'role',
  'scope',
  'sizes',
  'src',
  'srcSet',
  'stroke',
  'style',
  'target',
  'transform',
  'type',
  'viewBox',
  'xmlns',
]);

/** Calls whose string arguments are selectors, keys, events, URLs or diagnostics. */
const NON_READER_CALLS = new Set([
  'addEventListener',
  'closest',
  'createElement',
  'fetch',
  'getAttribute',
  'getElementById',
  'getPropertyValue',
  'hasAttribute',
  'matchMedia',
  'matches',
  'querySelector',
  'querySelectorAll',
  'removeAttribute',
  'removeEventListener',
  'require',
  'setProperty',
]);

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

const STRING_KINDS = new Set([
  SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateExpression,
]);

const STRING_OPERATORS = new Set([
  SyntaxKind.PlusToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.QuestionQuestionToken,
]);

const COMPARISONS = new Set([
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.InKeyword,
]);

/** The 253 named entities JSX decodes, as name and code point. */
const ENTITY_TABLE =
  'quot 34 amp 38 apos 39 lt 60 gt 62 OElig 338 oelig 339 Scaron 352 scaron 353 Yuml 376 fnof 402 ' +
  'circ 710 tilde 732 ensp 8194 emsp 8195 thinsp 8201 zwnj 8204 zwj 8205 lrm 8206 rlm 8207 ndash 8211 ' +
  'mdash 8212 lsquo 8216 rsquo 8217 sbquo 8218 ldquo 8220 rdquo 8221 bdquo 8222 dagger 8224 ' +
  'Dagger 8225 bull 8226 hellip 8230 permil 8240 prime 8242 Prime 8243 lsaquo 8249 rsaquo 8250 ' +
  'oline 8254 frasl 8260 euro 8364 image 8465 weierp 8472 real 8476 trade 8482 alefsym 8501 ' +
  'larr 8592 uarr 8593 rarr 8594 darr 8595 harr 8596 crarr 8629 lArr 8656 uArr 8657 rArr 8658 ' +
  'dArr 8659 hArr 8660 forall 8704 part 8706 exist 8707 empty 8709 nabla 8711 isin 8712 notin 8713 ' +
  'ni 8715 prod 8719 sum 8721 minus 8722 lowast 8727 radic 8730 prop 8733 infin 8734 ang 8736 ' +
  'and 8743 or 8744 cap 8745 cup 8746 int 8747 there4 8756 sim 8764 cong 8773 asymp 8776 ne 8800 ' +
  'equiv 8801 le 8804 ge 8805 sub 8834 sup 8835 nsub 8836 sube 8838 supe 8839 oplus 8853 ' +
  'otimes 8855 perp 8869 sdot 8901 lceil 8968 rceil 8969 lfloor 8970 rfloor 8971 lang 9001 ' +
  'rang 9002 loz 9674 spades 9824 clubs 9827 hearts 9829 diams 9830 ' +
  'thetasym 977 upsih 978 piv 982';

const LATIN1 =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn ' +
  'sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave ' +
  'Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ' +
  'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN ' +
  'szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute ' +
  'icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml ' +
  'yacute thorn yuml';

const GREEK =
  'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho - Sigma ' +
  'Tau Upsilon Phi Chi Psi Omega';

function entityMap() {
  const map = new Map();
  const pairs = ENTITY_TABLE.split(' ');
  for (let index = 0; index < pairs.length; index += 2) map.set(pairs[index], Number(pairs[index + 1]));
  for (const [index, name] of LATIN1.split(' ').entries()) map.set(name, 160 + index);
  for (const [index, name] of GREEK.split(' ').entries()) {
    if (name === '-') continue;
    map.set(name, 913 + index);
    map.set(name.toLowerCase(), 945 + index);
  }
  map.set('sigmaf', 962);
  return map;
}

export const NAMED_ENTITIES = entityMap();

const ROOT = '/prl-copy-budget';
const CONFIG = `${ROOT}/tsconfig.json`;
const PROBES = { ts: `${ROOT}/probe.ts`, tsx: `${ROOT}/probe.tsx` };

let session;

/** The parser runs in memory: tsgo reads these files through callbacks, so nothing is written to disk. */
function ensureSession() {
  if (session) return session;
  const files = new Map([
    [
      CONFIG,
      JSON.stringify({
        compilerOptions: { jsx: 'preserve', noEmit: true, noLib: true, types: [] },
        files: ['probe.ts', 'probe.tsx'],
      }),
    ],
    [PROBES.ts, 'export {}\n'],
    [PROBES.tsx, 'export {}\n'],
  ]);
  const names = [...files.keys()].map((path) => path.slice(ROOT.length + 1));
  const api = new API({
    cwd: ROOT,
    fs: {
      readFile: (path) => files.get(path) ?? null,
      fileExists: (path) => files.has(path),
      directoryExists: (path) => path === ROOT || path === '/',
      getAccessibleEntries: (path) =>
        path === ROOT ? { files: names, directories: [] } : { files: [], directories: [] },
      realpath: (path) => path,
    },
  });
  api.updateSnapshot({ openProject: CONFIG });
  session = { api, files };
  return session;
}

function parseSource(source, fileName) {
  const current = ensureSession();
  const target = /\.[jt]sx$/.test(fileName) ? PROBES.tsx : PROBES.ts;
  current.files.set(target, source);
  const snap = current.api.updateSnapshot({ fileChanges: { changed: [target] } });
  const project = snap.getDefaultProjectForFile(target) ?? snap.getProjects()[0];
  if (project === undefined) throw new Error('copy budget: TypeScript parser returned no project');
  const tree = project.program.getSourceFile(target);
  if (tree === undefined) throw new Error(`copy budget: TypeScript parser returned no tree for ${fileName}`);
  return tree;
}

/** Decodes every named and numeric entity. An unknown name stops the count rather than miscount it. */
export function decodeEntities(text) {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g, (whole, body) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    }
    if (body.startsWith('#')) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    const point = NAMED_ENTITIES.get(body);
    if (point === undefined) throw new Error(`copy budget: unknown entity ${whole}`);
    return String.fromCodePoint(point);
  });
}

function normalize(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function hasWord(text) {
  return /[\p{L}\p{N}]/u.test(text);
}

const CSS_VALUE = /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)?(?:px|r?em|%|vh|vw|vmin|vmax|ch|ex|fr|deg|m?s)?[,;]?$/;
const SELECTOR_PART = /^(?:[.#][\w-]+|\[\]|::?[\w-]+(?:\(\))?)+,?$/;
const HTML_TAGS = new Set(['a', 'article', 'button', 'div', 'h1', 'h2', 'h3', 'input', 'li', 'main', 'p']);

function isSelectorToken(token) {
  const [, tag = '', rest = ''] = /^([A-Za-z][\w-]*|\*)?(.*)$/.exec(token) ?? [];
  if (tag !== '' && tag !== '*' && !HTML_TAGS.has(tag)) return false;
  return rest === '' || rest === ',' ? tag !== '' : SELECTOR_PART.test(rest);
}

/**
 * A CSS selector: every token is a common HTML tag or a class, id, attribute or pseudo part, and one
 * token has a class, id or attribute, so "report.street is not a string" stays prose.
 */
export function isCssSelector(text) {
  const flat = text.replace(/\[[^\]]*\]/g, '[]').replace(/\(([^()]*)\)/g, '()');
  const tokens = flat.split(/\s+/).filter((token) => token !== '' && !/^[>+~]$/.test(token));
  if (tokens.length === 0 || !tokens.every(isSelectorToken)) return false;
  return tokens.some((token) => /[.#[]/.test(token));
}

/** CSS lengths and the units left behind when a template's numbers are holes, like `px 0px`. */
export function isCssValue(text) {
  return text.split(/\s+/).every((token) => CSS_VALUE.test(token));
}

export function isSvgPath(text) {
  const compact = text.trim();
  if (!/^[Mm]/.test(compact)) return false;
  return /^[MmLlHhVvCcSsQqTtAaZz0-9\s,.\-+]+$/.test(compact);
}

/**
 * Prose: two or more whitespace-separated tokens, at least one with a letter, that are not a CSS
 * selector, a CSS value or SVG path data. An identifier, a path or a URL has no space, so it is one token.
 */
export function isProse(text) {
  const tokens = text.split(/\s+/).filter((token) => token !== '');
  if (tokens.length < 2) return false;
  if (!tokens.some((token) => /\p{L}/u.test(token))) return false;
  return !(isCssSelector(text) || isCssValue(text) || isSvgPath(text));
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

export function isNonReaderAttribute(name) {
  return NON_READER_ATTRIBUTES.has(name) || name.startsWith('data-');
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

function markTree(node, set) {
  if (!node || set.has(node)) return;
  set.add(node);
  node.forEachChild((child) => markTree(child, set));
}

function stringText(node) {
  const raw = node.text ?? '';
  return node.kind === SyntaxKind.StringLiteral && node.parent?.kind === SyntaxKind.JsxAttribute
    ? decodeEntities(raw)
    : raw;
}

/** A template's static text. The holes are separate expressions and are read where they sit. */
function templateText(node) {
  let text = node.head?.text ?? '';
  for (const span of node.templateSpans ?? []) text += span.literal?.text ?? '';
  return text;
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

/**
 * The text an expression shows in JSX or a reader attribute, single words included. Each string it
 * reads is recorded in `counted`, so neither a second reference nor the prose pass counts it again.
 */
function evalReader(expr, stack, state) {
  const node = unwrap(expr);
  if (!node || stack.has(node)) return '';
  stack.add(node);
  if (STRING_KINDS.has(node.kind)) {
    // A string read through two references is still one string in the file, so it counts once.
    if (state.counted.has(node)) return '';
    state.counted.add(node);
    return node.kind === SyntaxKind.TemplateExpression ? templateText(node) : stringText(node);
  }
  if (node.kind === SyntaxKind.BinaryExpression) {
    const op = node.operatorToken?.kind;
    if (op === SyntaxKind.PlusToken) {
      return evalReader(node.left, stack, state) + evalReader(node.right, stack, state);
    }
    if (op === SyntaxKind.AmpersandAmpersandToken || op === SyntaxKind.BarBarToken) {
      return joinAlt(evalReader(node.left, stack, state), evalReader(node.right, stack, state));
    }
    return '';
  }
  if (node.kind === SyntaxKind.ConditionalExpression) {
    return joinAlt(evalReader(node.whenTrue, stack, state), evalReader(node.whenFalse, stack, state));
  }
  if (node.kind === SyntaxKind.Identifier) {
    const init = lookup(node);
    return init ? evalReader(init, stack, state) : '';
  }
  if (node.kind === SyntaxKind.PropertyAccessExpression && node.name?.kind === SyntaxKind.Identifier) {
    const props = objectProperties(node.expression, stack);
    const init = props?.get(node.name.text);
    return init === undefined ? '' : evalReader(init, stack, state);
  }
  if (node.kind === SyntaxKind.ElementAccessExpression) {
    const index = unwrap(node.argumentExpression);
    if (
      index &&
      (index.kind === SyntaxKind.StringLiteral || index.kind === SyntaxKind.NoSubstitutionTemplateLiteral)
    ) {
      const props = objectProperties(node.expression, stack);
      const init = props?.get(index.text);
      return init === undefined ? '' : evalReader(init, stack, state);
    }
    return '';
  }
  if (
    node.kind === SyntaxKind.JsxFragment ||
    (node.kind === SyntaxKind.JsxElement && INLINE_TAGS.has(tagName(node)))
  ) {
    return state.flowed.has(node) ? '' : flowText(node, state);
  }
  return '';
}

/** Records each element it reads in `flowed`, so that element is not measured again on its own. */
function flowText(node, state) {
  state.flowed.add(node);
  const parts = [];
  for (const child of node.children ?? []) appendFlow(child, parts, state);
  return parts.join('');
}

function appendFlow(child, parts, state) {
  if (child.kind === SyntaxKind.JsxText || child.kind === SyntaxKind.JsxTextAllWhiteSpaces) {
    parts.push(decodeEntities(child.text ?? ''));
    return;
  }
  if (child.kind === SyntaxKind.JsxExpression) {
    parts.push(evalReader(child.expression, new Set(), state));
    return;
  }
  if (child.kind === SyntaxKind.JsxFragment) {
    state.flowed.add(child);
    for (const grandchild of child.children ?? []) appendFlow(grandchild, parts, state);
    return;
  }
  if (child.kind === SyntaxKind.JsxElement && INLINE_TAGS.has(tagName(child))) {
    parts.push(flowText(child, state));
    return;
  }
  // A `<br />`, an icon or a block element separates the words on either side of it.
  parts.push(' ');
}

/**
 * Marks the strings a non-reader value resolves to, through a same-file binding and a property with a
 * literal name, so a class held in a constant stays out and a sentence beside it in that object counts.
 */
function excludeValue(expr, stack, state) {
  const node = unwrap(expr);
  if (!node || stack.has(node)) return;
  stack.add(node);
  if (node.kind === SyntaxKind.Identifier) {
    const init = lookup(node);
    if (init) excludeValue(init, stack, state);
    return;
  }
  if (STRING_KINDS.has(node.kind)) {
    markTree(node, state.excluded);
    return;
  }
  if (node.kind === SyntaxKind.PropertyAccessExpression || node.kind === SyntaxKind.ElementAccessExpression) {
    const key = node.name?.text ?? unwrap(node.argumentExpression)?.text;
    const init = key === undefined ? undefined : objectProperties(node.expression, stack)?.get(key);
    if (init !== undefined) excludeValue(init, stack, state);
    return;
  }
  if (node.kind === SyntaxKind.CallExpression) {
    for (const arg of node.arguments ?? []) excludeValue(arg, stack, state);
    return;
  }
  if (node.kind === SyntaxKind.ConditionalExpression) {
    excludeValue(node.whenTrue, stack, state);
    excludeValue(node.whenFalse, stack, state);
    return;
  }
  // A comparison or a negation yields a boolean, so the strings its operands lead to are not the value.
  if (node.kind === SyntaxKind.BinaryExpression && !STRING_OPERATORS.has(node.operatorToken?.kind)) return;
  if (node.kind === SyntaxKind.PrefixUnaryExpression) return;
  node.forEachChild((child) => excludeValue(child, stack, state));
}

function isConsoleOrAssert(name) {
  return name === 'console' || name.startsWith('console.') || name === 'assert' || name.startsWith('assert.');
}

function isNonReaderCall(node) {
  const callee = unwrap(node.expression);
  if (callee?.kind === SyntaxKind.ImportKeyword) return true;
  const name = calleeName(node.expression);
  if (isConsoleOrAssert(name)) return true;
  const last = name.split('.').at(-1) ?? '';
  return NON_READER_CALLS.has(last) || (last === 'setAttribute' && node.arguments?.length === 2);
}

function markDirectives(statements, state) {
  for (const statement of statements ?? []) {
    if (statement.kind !== SyntaxKind.ExpressionStatement) break;
    if (statement.expression?.kind !== SyntaxKind.StringLiteral) break;
    markTree(statement, state.excluded);
  }
}

/** Marks every non-reader context named in CONTRIBUTING.md. */
function excludeNonReader(node, state) {
  const { excluded } = state;
  switch (node.kind) {
    case SyntaxKind.JsxAttribute:
      if (isNonReaderAttribute(attributeName(node))) {
        excludeValue(attributeExpression(node), new Set(), state);
      }
      break;
    case SyntaxKind.ThrowStatement:
      markTree(node.expression, excluded);
      break;
    case SyntaxKind.CallExpression:
      if (isNonReaderCall(node)) {
        const name = calleeName(node.expression).split('.').at(-1);
        const args = name === 'setAttribute' ? (node.arguments ?? []).slice(0, 1) : (node.arguments ?? []);
        for (const arg of args) markTree(arg, excluded);
      }
      break;
    case SyntaxKind.ImportDeclaration:
    case SyntaxKind.ExportDeclaration:
      markTree(node.moduleSpecifier, excluded);
      break;
    case SyntaxKind.ExternalModuleReference:
      markTree(node, excluded);
      break;
    case SyntaxKind.LiteralType:
    case SyntaxKind.TemplateLiteralType:
      markTree(node, excluded);
      break;
    case SyntaxKind.PropertyAssignment:
    case SyntaxKind.PropertySignature:
    case SyntaxKind.PropertyDeclaration:
    case SyntaxKind.MethodDeclaration:
    case SyntaxKind.EnumMember:
      if (node.name && STRING_KINDS.has(node.name.kind)) markTree(node.name, excluded);
      if (node.name?.kind === SyntaxKind.ComputedPropertyName) markTree(node.name, excluded);
      break;
    case SyntaxKind.ElementAccessExpression:
      markTree(node.argumentExpression, excluded);
      break;
    case SyntaxKind.BinaryExpression:
      if (COMPARISONS.has(node.operatorToken?.kind)) {
        for (const side of [node.left, node.right]) {
          const operand = unwrap(side);
          if (operand && STRING_KINDS.has(operand.kind)) markTree(operand, excluded);
        }
      }
      break;
    case SyntaxKind.CaseClause: {
      const value = unwrap(node.expression);
      if (value && STRING_KINDS.has(value.kind)) markTree(value, excluded);
      break;
    }
    default:
      break;
  }
  if (node.kind === SyntaxKind.SourceFile || node.kind === SyntaxKind.Block)
    markDirectives(node.statements, state);
  node.forEachChild((child) => excludeNonReader(child, state));
}

function emitJsx(node, chunks, state) {
  if (
    node.kind === SyntaxKind.JsxElement ||
    node.kind === SyntaxKind.JsxFragment ||
    node.kind === SyntaxKind.JsxSelfClosingElement
  ) {
    if (!state.flowed.has(node)) {
      const text = normalize(flowText(node, state));
      if (hasWord(text)) chunks.push(text);
    }
    if (node.kind !== SyntaxKind.JsxFragment) {
      for (const attr of attributesOf(node)) {
        if (!READER_ATTRIBUTES.has(attributeName(attr))) continue;
        const text = normalize(evalReader(attributeExpression(attr), new Set(), state));
        if (hasWord(text)) chunks.push(text);
      }
    }
  }
  node.forEachChild((child) => emitJsx(child, chunks, state));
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

/** Every string not yet counted and not excluded, wherever it sits, when it reads as prose. */
function emitProse(node, chunks, state) {
  if (state.excluded.has(node)) return;
  if (STRING_KINDS.has(node.kind) && !state.counted.has(node)) {
    const top = topPlus(node);
    let text;
    if (top === node) {
      state.counted.add(node);
      text = normalize(node.kind === SyntaxKind.TemplateExpression ? templateText(node) : stringText(node));
    } else {
      text = normalize(evalReader(top, new Set(), state));
    }
    if (isProse(text)) chunks.push(text);
  }
  node.forEachChild((child) => emitProse(child, chunks, state));
}

/** Reader-visible chunks of one source file, in source order. `fileName` selects the script kind. */
export function extractReaderChunks(source, fileName = 'probe.tsx') {
  const tree = parseSource(source, fileName);
  const state = { counted: new Set(), excluded: new Set(), flowed: new Set() };
  excludeNonReader(tree, state);
  const chunks = [];
  emitJsx(tree, chunks, state);
  emitProse(tree, chunks, state);
  return chunks;
}
