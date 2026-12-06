import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { blankDraft, type SavedSpot } from '../src/lib/spot.ts';
import { type EditorTarget, editorTarget, savedFor, spotAddress } from '../src/lib/spot-editor-url.ts';
import { duplicateDraft, saveSpot, storedForm } from '../src/lib/spot-storage.ts';

const EDITOR = 'https://lab.example/lab/spots/edit';
const BUILT_IN = 'eq-flush-draw-turn-small-bet';

function target(search: string): EditorTarget {
  return editorTarget(new URL(`${EDITOR}${search}`).searchParams);
}

let made = 0;
const ids = (): string => `spot-${String(++made).padStart(12, '0')}`;

const own: SavedSpot = {
  id: 'spot-aaaaaaaaaaaa',
  from: null,
  updatedAt: 1,
  draft: storedForm(blankDraft(), null),
};
const edit: SavedSpot = {
  id: 'spot-bbbbbbbbbbbb',
  from: BUILT_IN,
  updatedAt: 2,
  draft: storedForm({ ...blankDraft(), name: 'My edit' }, BUILT_IN),
};

/** What the editor does on Save: the spot its target names is the one it writes over. */
function saveFrom(spots: readonly SavedSpot[], opened: EditorTarget): readonly SavedSpot[] {
  const found = savedFor(opened, spots);
  const result = saveSpot(
    spots,
    {
      id: found?.id ?? null,
      from: found?.from ?? (opened.mode === 'from' ? opened.scenarioId : null),
      held: found === undefined ? { kind: 'none' } : { kind: 'copy', spot: found },
      draft: found?.draft ?? blankDraft(),
    },
    10,
    ids,
  );
  assert.ok(!('conflict' in result), 'the save was refused');
  return result.spots;
}

describe('which spot the editor URL names', () => {
  it('reads ?from=<built-in>, ?id=<spot> and a blank query', () => {
    assert.deepEqual(target(`?from=${BUILT_IN}`), { mode: 'from', scenarioId: BUILT_IN });
    assert.deepEqual(target(`?id=${own.id}`), { mode: 'id', id: own.id });
    assert.deepEqual(target(''), { mode: 'new' });
  });

  it('lets ?id= win when both are given, in either order', () => {
    assert.deepEqual(target(`?from=${BUILT_IN}&id=${own.id}`), { mode: 'id', id: own.id });
    assert.deepEqual(target(`?id=${own.id}&from=${BUILT_IN}`), { mode: 'id', id: own.id });
  });

  it('treats an empty value as absent, and reads the first of a repeated one', () => {
    assert.deepEqual(target(`?id=&from=${BUILT_IN}`), { mode: 'from', scenarioId: BUILT_IN });
    assert.deepEqual(target('?id=&from='), { mode: 'new' });
    assert.deepEqual(target(`?id=${own.id}&id=${edit.id}`), { mode: 'id', id: own.id });
  });

  it('finds the saved spot an ?id= names, the saved edit a ?from= names, and nothing for a missing id', () => {
    const spots = [own, edit];
    assert.equal(savedFor(target(`?id=${own.id}`), spots), own);
    assert.equal(savedFor(target(`?from=${BUILT_IN}`), spots), edit);
    assert.equal(savedFor(target('?id=spot-000000000000'), spots), undefined);
    assert.equal(savedFor(target('?from=gone'), spots), undefined);
    assert.equal(savedFor(target(''), spots), undefined);
  });

  it('replaces the whole query with ?id= and keeps the path and fragment', () => {
    assert.equal(spotAddress(`${EDITOR}?from=${BUILT_IN}#cards`, own.id), `${EDITOR}?id=${own.id}#cards`);
    assert.equal(spotAddress(EDITOR, 'a b&c'), `${EDITOR}?id=a+b%26c`);
    assert.deepEqual(target(new URL(spotAddress(EDITOR, 'a b&c')).search), { mode: 'id', id: 'a b&c' });
  });
});

describe('Back to the editor after a Duplicate', () => {
  const copied = duplicateDraft([], blankDraft(), 5, ids);
  const address = spotAddress(`${EDITOR}?from=${BUILT_IN}`, copied.saved.id);

  it('re-reads the copy from the URL the Duplicate wrote, so Save keeps one spot', () => {
    const reopened = editorTarget(new URL(address).searchParams);
    assert.deepEqual(saveFrom(copied.spots, reopened).length, 1);
  });

  it('would write a second spot if it reopened from the query the page was first rendered for', () => {
    assert.equal(saveFrom(copied.spots, target(`?from=${BUILT_IN}`)).length, 2);
  });
});

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const source = readFileSync(join(SRC, 'components', 'SpotEditor.tsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//gu, '')
  .replace(/^\s*\/\/.*$/gmu, '');

/** Only a browser shows the router keeping the URL, so the two calls that need it are read, not run. */
function readsTheUrl(code: string): void {
  assert.match(
    code,
    /SpotEditor\(\{ originals \}: SpotEditorProps\)/u,
    'the editor takes its target as a prop',
  );
  assert.match(code, /const query = useSearchParams\(\);/u, 'the editor does not read the URL on the client');
  assert.match(
    code,
    /const \[target\] = useState\(\(\) => editorTarget\(query\)\);/u,
    'no target from the URL',
  );
  assert.doesNotMatch(
    code,
    /router\.(?:replace|push)|useRouter/u,
    'a router call fetches, and fails offline',
  );
  assert.match(
    code,
    /window\.history\.replaceState\(null, '', spotAddress\(window\.location\.href, id\)\)/u,
    'the URL is not replaced with null state',
  );
  // The call sites, not only the definitions: each is the bug path when it goes missing.
  assert.match(
    bodyOf(code, 'const duplicate = (): void => {'),
    /showSpotUrl\(next\.saved\.id\)/u,
    'Duplicate leaves the URL naming the built-in',
  );
  assert.match(
    bodyOf(code, 'const save = (): void => {'),
    /if \(!builtIn\) showSpotUrl\(next\.saved\.id\)/u,
    'Save of a new spot leaves the URL without its id',
  );
  assert.match(code, /savedFor\(target, library\.spots\)/u, 'the load ignores the target the URL named');
}

/** The source of one arrow function, from its opening line to the next top-level `};`. */
function bodyOf(code: string, opening: string): string {
  const start = code.indexOf(opening);
  assert.ok(start >= 0, `the editor no longer has ${opening}`);
  const end = code.indexOf('\n  };', start);
  assert.ok(end > start, `${opening} has no end`);
  return code.slice(start, end);
}

describe('the editor reads its spot from the URL and changes it without a request', () => {
  it('read a non-empty editor', () => {
    assert.ok(source.length > 10_000, 'SpotEditor.tsx read as nearly empty');
  });

  it('takes its target from useSearchParams and writes ?id= with replaceState(null, ...)', () => {
    readsTheUrl(source);
  });

  it('refuses the state Next passes straight through, the router call, and a server-side target', () => {
    const mutants = [
      source.replace("replaceState(null, ''", "replaceState(window.history.state, ''"),
      source.replace(
        /window\.history\.replaceState\(null, '', spotAddress\(window\.location\.href, id\)\)/u,
        'router.replace(spotAddress(window.location.href, id), { scroll: false })',
      ),
      source.replace('const query = useSearchParams();', 'const query = new URLSearchParams();'),
      source.replace('    take(next.saved);\n    showSpotUrl(next.saved.id);', '    take(next.saved);'),
      source.replace('if (!builtIn) showSpotUrl(next.saved.id);', ''),
      source.replace('savedFor(target, library.spots)', "savedFor({ mode: 'new' }, library.spots)"),
    ];
    for (const mutant of mutants) {
      assert.notEqual(mutant, source, 'the negative control changed nothing');
      assert.throws(() => readsTheUrl(mutant), assert.AssertionError);
    }
  });
});
