/**
 * `/privacy` section 3 names every key this app keeps in browser storage. The keys are collected from
 * `*_KEY` string constants, and a storage call that passes a literal key is refused, so a new key fails here
 * instead of going unmentioned. A key in a differently named constant or built by a template is not seen.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');

function walk(directory: string): readonly string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...walk(full));
    else if (/\.tsx?$/u.test(entry.name)) found.push(full);
  }
  return found;
}

const KEY_CONSTANT = /\bconst \w*_KEY = '([^']+)'/gu;
/** `'${...}'` is a constant interpolated into the theme's inline script, not a literal key. */
const AREA = '(?:local|session)Storage';
const LITERAL_KEY_ARGUMENT = new RegExp(
  [
    String.raw`\b(?:getItem|setItem|removeItem)\(\s*'(?!\$\{)[^']*'`,
    String.raw`\b(?:readStorage|writeStorage)\(\s*(?:'${AREA}',\s*)?'(?!${AREA}')[^']*'`,
  ].join('|'),
  'gu',
);

function storageKeysIn(source: string): readonly string[] {
  return [...source.matchAll(KEY_CONSTANT)].map((match) => match[1] ?? '');
}

/** A key written inline is invisible to the constant sweep, so it is refused rather than missed. */
function literalKeyArguments(source: string): readonly string[] {
  return [...source.matchAll(LITERAL_KEY_ARGUMENT)].map((match) => match[0]);
}

const SECTION_3 = '<h2>3. What stays in your browser</h2>';

/** Section 3 only, so a key mentioned elsewhere on the page does not count as described. */
function browserStorageSection(page: string): string {
  const start = page.indexOf(SECTION_3);
  const end = page.indexOf('<h2>4. ', start);
  assert.ok(start >= 0 && end > start, '/privacy has no section 3 "What stays in your browser"');
  return page.slice(start, end);
}

function namedKeys(page: string): readonly string[] {
  const code = /<code>(prl[^<]*)<\/code>|\{codeKey\('(prl[^']*)'\)\}/gu;
  return [...browserStorageSection(page).matchAll(code)].map((match) => match[1] ?? match[2] ?? '');
}

function unnamedKeys(page: string, keys: readonly string[]): readonly string[] {
  const named = new Set(namedKeys(page));
  return keys.filter((key) => !named.has(key));
}

describe('/privacy names every browser-storage key', () => {
  const files = walk(SRC);
  const page = readFileSync(join(SRC, 'app', 'privacy', 'page.tsx'), 'utf8');

  it('every *_KEY constant under src appears in a <code> in section 3', () => {
    assert.ok(files.length > 100, `read only ${String(files.length)} files under ${SRC}`);
    assert.match(
      page,
      /function codeKey\(key: string\): ReactElement \{\s*return \(\s*<code>\s*<BreakableText breakAtEnd>\{key\}<\/BreakableText>\s*<\/code>/u,
    );
    const keys = files.flatMap((file) =>
      storageKeysIn(readFileSync(file, 'utf8')).map((key) => ({ key, file: relative(SRC, file) })),
    );
    assert.ok(keys.length > 5, `found only ${String(keys.length)} storage keys under ${SRC}`);
    const names = keys.map(({ key }) => key);
    const missing = new Set(unnamedKeys(page, names));
    assert.deepEqual(
      keys.filter(({ key }) => missing.has(key)).map(({ key, file }) => `${key} (${file})`),
      [],
      '/privacy section 3 must name each of these',
    );
  });

  it('every prl key section 3 names is still a key in the source', () => {
    const stored = new Set(files.flatMap((file) => storageKeysIn(readFileSync(file, 'utf8'))));
    const named = namedKeys(page);
    assert.ok(named.length > 5, `section 3 names only ${String(named.length)} keys`);
    assert.deepEqual(
      named.filter((key) => !stored.has(key)),
      [],
      '/privacy describes storage the app no longer uses',
    );
  });

  it('no storage call passes its key as a literal', () => {
    const inline = files.flatMap((file) =>
      literalKeyArguments(readFileSync(file, 'utf8')).map((call) => `${relative(SRC, file)}: ${call}`),
    );
    assert.deepEqual(inline, [], 'name the key in a *_KEY constant so this sweep and /privacy can see it');
  });

  it('the sweeps catch what they are for', () => {
    assert.deepEqual(storageKeysIn("const ROOM_STORAGE_KEY = 'prl.play.roomId';"), ['prl.play.roomId']);
    assert.deepEqual(storageKeysIn("export const HIDDEN_KEY = 'prl.session.hidden';"), [
      'prl.session.hidden',
    ]);
    assert.equal(literalKeyArguments("window.sessionStorage.setItem('prl.x', id)").length, 1);
    assert.equal(literalKeyArguments("readStorage('localStorage', 'prl.y')").length, 1);
    assert.equal(literalKeyArguments("writeStorage('prl.z', choice)").length, 1);
    assert.equal(literalKeyArguments("readStorage('sessionStorage', STARTED_KEY)").length, 0);
    assert.equal(literalKeyArguments('window.sessionStorage.getItem(ROOM_STORAGE_KEY)').length, 0);
    const interpolated = `localStorage.getItem('${'$'}{THEME_STORAGE_KEY}')`;
    assert.equal(literalKeyArguments(interpolated).length, 0);
  });

  it('a key counts only in a <code> inside section 3', () => {
    const named = `${SECTION_3}<code>prl.a</code> prl.b{codeKey('prl.c')}<h2>4. Next</h2><code>prl.d</code>`;
    assert.deepEqual(unnamedKeys(named, ['prl.a', 'prl.b', 'prl.c', 'prl.d']), ['prl.b', 'prl.d']);
    assert.throws(() => unnamedKeys('<h2>2. Other</h2><code>prl.a</code>', ['prl.a']), /no section 3/u);
  });
});
