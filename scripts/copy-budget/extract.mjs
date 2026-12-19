/**
 * Reader-visible strings from a source file. Comments are not copy. The text of a `${…}` expression
 * is left out and the words around it are kept, so a sentence cannot hide from the count inside one.
 */

const IDENTIFIER = /^[\w./:#@?-]+$/;

/**
 * An apostrophe after a letter is a contraction or a possessive ("lesson's", "it's"), not a JS string.
 * Treating it as a delimiter swallows the source that follows.
 */
function isDelimiter(source, index) {
  const ch = source[index];
  if (ch !== "'" && ch !== '"' && ch !== '`') return false;
  if (ch !== "'") return true;
  const before = source[index - 1];
  return before === undefined || !/[A-Za-z0-9]/.test(before);
}

/** A chunk that still contains source is a tokenizer miss, and it must not become a ceiling. */
function isCodeLeak(text) {
  return /=>|\bfunction\b|className=|\(\?:/.test(text);
}

const REGEX_BEFORE = new Set([
  '(',
  '[',
  '{',
  '}',
  '=',
  ':',
  ',',
  ';',
  '!',
  '&',
  '|',
  '?',
  '~',
  '^',
  '+',
  '-',
  '*',
  '%',
]);
const REGEX_WORDS = new Set([
  'return',
  'case',
  'typeof',
  'void',
  'await',
  'yield',
  'delete',
  'in',
  'of',
  'throw',
]);

function regexLikely(source, index) {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/.test(source[cursor] ?? '')) cursor -= 1;
  if (cursor < 0) return true;
  const previous = source[cursor] ?? '';
  if (REGEX_BEFORE.has(previous)) return true;
  const word = /[A-Za-z]+$/.exec(source.slice(Math.max(0, cursor - 11), cursor + 1));
  return word !== null && REGEX_WORDS.has(word[0]);
}

/** Skips a `/.../flags` literal so a quote inside it is not read as a string. */
function skipRegex(source, start) {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const ch = source[index];
    if (ch === '\\') {
      index += 2;
      continue;
    }
    if (ch === '\n') return index;
    if (ch === '[' && !inClass) inClass = true;
    else if (ch === ']' && inClass) inClass = false;
    else if (ch === '/' && !inClass) {
      index += 1;
      while (index < source.length && /[a-z]/i.test(source[index] ?? '')) index += 1;
      return index;
    }
    index += 1;
  }
  return index;
}

/** A quoted string counts when it has a letter and whitespace or sentence punctuation, and is not a path. */
export function isReaderString(body) {
  if (!/[A-Za-z]/.test(body)) return false;
  if (!/[\s.!?]/.test(body)) return false;
  if (IDENTIFIER.test(body)) return false;
  return true;
}

/** JSX text counts when it has a word and none of the characters that mark an expression. */
export function isJsxProse(text) {
  if (!/[A-Za-z]{2,}/.test(text)) return false;
  if (/[{}();=]/.test(text)) return false;
  return true;
}

function skipBraces(source, openIndex) {
  let depth = 0;
  let index = openIndex;
  while (index < source.length) {
    const ch = source[index];
    if (ch === '/' && source[index + 1] === '/') {
      const newline = source.indexOf('\n', index);
      index = newline === -1 ? source.length : newline + 1;
      continue;
    }
    if (ch === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2);
      index = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === '/' && regexLikely(source, index)) {
      index = skipRegex(source, index);
      continue;
    }
    if (isDelimiter(source, index)) {
      index = readString(source, index).end;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return source.length;
}

function readString(source, start) {
  const quote = source[start];
  let index = start + 1;
  let body = '';
  const segments = [];
  while (index < source.length) {
    const ch = source[index];
    if (ch === '\\') {
      body += source[index + 1] ?? '';
      index += 2;
      continue;
    }
    if (quote === '`' && ch === '$' && source[index + 1] === '{') {
      segments.push(body);
      body = '';
      index = skipBraces(source, index + 1);
      continue;
    }
    if (ch === quote) {
      segments.push(body);
      return { end: index + 1, text: segments.join(' ') };
    }
    body += ch;
    index += 1;
  }
  segments.push(body);
  return { end: source.length, text: segments.join(' ') };
}

/** Quoted prose, then JSX text from what remains after those strings and the comments are removed. */
export function extractReaderChunks(source) {
  const chunks = [];
  let stripped = '';
  let index = 0;
  while (index < source.length) {
    if (source.startsWith('//', index)) {
      const newline = source.indexOf('\n', index);
      index = newline === -1 ? source.length : newline + 1;
      stripped += '\n';
      continue;
    }
    if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2);
      index = end === -1 ? source.length : end + 2;
      stripped += ' ';
      continue;
    }
    if (source[index] === '/' && regexLikely(source, index)) {
      const next = skipRegex(source, index);
      stripped += ' ';
      index = next;
      continue;
    }
    const ch = source[index];
    if (isDelimiter(source, index)) {
      const read = readString(source, index);
      if (isReaderString(read.text) && !isCodeLeak(read.text)) chunks.push(read.text);
      stripped += ' ';
      index = read.end;
      continue;
    }
    stripped += ch;
    index += 1;
  }
  for (const match of stripped.matchAll(/>([^<{]+)/g)) {
    const text = match[1].replace(/\s+/g, ' ').trim();
    if (isJsxProse(text) && !isCodeLeak(text)) chunks.push(text);
  }
  return chunks;
}
