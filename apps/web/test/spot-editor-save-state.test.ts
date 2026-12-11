/**
 * A successful Save says so once, in the bar's own state line: a separate "Saved in this browser." line
 * under the bar pushed the editor down 34px at 1440. The live region still announces it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { type Context, createElement, createRef, type ReactElement } from 'react';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import type { SpotEditorProps } from '../src/components/SpotEditor.tsx';
import { scenarioFixture } from '../src/fixtures/scenarios.ts';
import { draftFromScenario } from '../src/lib/spot-convert.ts';
import { refusalSentence, repeated } from '../src/lib/spot-storage.ts';
import type { ReportState } from '../src/lib/use-spot-report.ts';
import { importPage, markup } from './page-render.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../src/styles/spot-editor.css').replace(/\/\*[\s\S]*?\*\//gu, '');
const CONFIRMATION = 'Saved in this browser.';

const require = createRequire(import.meta.url);
const idle: ReportState = { kind: 'idle', previous: null };
const editorUrl = new URL('../src/components/SpotEditor.tsx', import.meta.url).href;
/**
 * A server render cannot press Save, so the editor's own states are seeded instead: `saved` (its first
 * `null` state) to the draft, and the save status (its second `''`, after the picker's) to a sentence.
 */
const SEED = '__prlSpotEditorStates';
const states = { initials: [] as unknown[], seeds: new Map<number, unknown>() };
(globalThis as Record<string, unknown>)[SEED] = states;
const reactUrl = JSON.stringify(pathToFileURL(require.resolve('react')).href);
const reactStub =
  `export * from ${reactUrl};\n` +
  `import { useState as real } from ${reactUrl};\n` +
  `const states = globalThis[${JSON.stringify(SEED)}];\n` +
  'export function useState(initial) {\n' +
  '  const at = states.initials.push(initial) - 1;\n' +
  '  return real(states.seeds.has(at) ? states.seeds.get(at) : initial);\n' +
  '}\n';
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL !== editorUrl) return nextResolve(specifier, context);
    if (specifier === '../lib/use-spot-report.ts') {
      const stub = `export const useSpotReport = () => (${JSON.stringify(idle)});`;
      return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
    }
    if (specifier === 'react') {
      return { url: `data:text/javascript,${encodeURIComponent(reactStub)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
type BarProps = Parameters<typeof import('../src/components/SpotEditor.tsx').EditorBar>[0];
type NoteProps = Parameters<typeof import('../src/components/SpotEditor.tsx').StatusNote>[0];
const { SpotEditor, EditorBar, StatusNote, saveSucceeded } = await importPage<{
  SpotEditor(props: SpotEditorProps): ReactElement;
  EditorBar(props: BarProps): ReactElement;
  StatusNote(props: NoteProps): ReactElement | null;
  saveSucceeded(status: string): boolean;
}>('../src/components/SpotEditor.tsx').finally(() => hook.deregister());
const { SearchParamsContext } = require('next/dist/shared/lib/hooks-client-context.shared-runtime') as {
  SearchParamsContext: Context<URLSearchParams | null>;
};

const id = 'flop-flush-draw-price';
const fixture = scenarioFixture(id);
assert.ok(fixture);
const draft = draftFromScenario(fixture.scenario);
assert.ok(draft);
const originals = { [id]: { title: fixture.scenario.title, draft } };

function renderEditor(saveStatus?: string): string {
  const render = (): string => {
    states.initials = [];
    return markup(
      createElement(
        SearchParamsContext,
        { value: new URLSearchParams({ from: id }) },
        createElement(SpotEditor, { originals }),
      ),
    );
  };
  states.seeds.clear();
  const plain = render();
  if (saveStatus === undefined) return plain;
  const saved = states.initials.indexOf(null);
  const status = states.initials.indexOf('', states.initials.indexOf('') + 1);
  assert.ok(saved >= 0 && status >= 0, 'SpotEditor no longer has the states this test seeds');
  states.seeds.set(saved, draft);
  states.seeds.set(status, saveStatus);
  return render();
}

const stateLine = (html: string): RegExpExecArray => {
  const state = /<p class="prl-spot-editor__state"([^>]*)><span>([^<]*)<\/span><\/p>/u.exec(html);
  assert.ok(state, 'no state line with its own text span');
  return state;
};
const notes = (html: string): string[] =>
  [...html.matchAll(/<p class="prl-note">([^<]*)<\/p>/gu)].map((match) => match[1] ?? '');
const decode = (text: string): string => text.replaceAll('&#x27;', "'").replaceAll('&amp;', '&');

const noop = (): undefined => undefined;
const bar = (status: string, dirty: boolean): string =>
  markup(
    createElement(EditorBar, {
      confirming: null,
      ready: true,
      ownEdit: false,
      saved: true,
      dirty,
      status,
      refs: {
        keep: createRef<HTMLButtonElement>(),
        save: createRef<HTMLButtonElement>(),
        removal: createRef<HTMLButtonElement>(),
      },
      onSave: noop,
      onDuplicate: noop,
      onAsk: noop,
      onCancel: noop,
      onConfirmed: noop,
    }),
  );
const note = (text: string): string => markup(createElement(StatusNote, { text, said: null, spots: [] }));

const SAVES = { first: CONFIRMATION, repeated: repeated(CONFIRMATION, CONFIRMATION) };

it('reserves the success sentence in the state line before the first Save', () => {
  const state = stateLine(renderEditor());
  assert.match(state[1] ?? '', new RegExp(`data-save-confirmation="${CONFIRMATION}"`, 'u'));
  assert.equal(
    declarationsOf(css, '.prl-spot-editor__state::before').get('content'),
    'attr(data-save-confirmation)',
  );
  assert.equal(declarationsOf(css, '.prl-spot-editor__state::before').get('visibility'), 'hidden');
  for (const part of ['.prl-spot-editor__state > span', '.prl-spot-editor__state::before']) {
    assert.equal(declarationsOf(css, part).get('grid-area'), '1 / 1', `${part} does not share one cell`);
  }
});

describe('a successful Save', () => {
  it('is a no-break space apart on a repeat, so the live region speaks it again', () => {
    assert.equal(SAVES.repeated, `${CONFIRMATION} `);
    assert.equal(saveSucceeded(SAVES.first), true);
    assert.equal(saveSucceeded(SAVES.repeated), true);
    assert.equal(saveSucceeded('Saved a copy. You are now editing the copy.'), false);
  });

  it('writes the very sentence the state line recognises', () => {
    // A server render cannot press Save, so the handler's argument is resolved from the source.
    const editor = read('../src/components/SpotEditor.tsx');
    const written = /written\(commit\(next\.spots\), ([A-Z_]+|'[^']*')\)/u.exec(editor)?.[1];
    assert.ok(written !== undefined, 'found no successful-save write');
    const sentence = written.startsWith("'")
      ? written.slice(1, -1)
      : new RegExp(`const ${written} = '([^']*)'`, 'u').exec(editor)?.[1];
    assert.equal(sentence, CONFIRMATION);
    assert.equal(saveSucceeded(sentence), true);
  });

  for (const [which, status] of Object.entries(SAVES)) {
    it(`shows once, in the state line, with no note under the bar (${which})`, () => {
      const html = renderEditor(status);
      assert.equal(stateLine(html)[2], CONFIRMATION);
      assert.deepEqual(
        notes(html).filter((text) => text.includes(CONFIRMATION)),
        [],
      );
      assert.match(
        html,
        new RegExp(`<p class="prl-live-region" role="status" aria-live="polite">${status}</p>`, 'u'),
      );

      assert.equal(stateLine(bar(status, false))[2], CONFIRMATION);
      assert.equal(note(status), '');
    });
  }

  it('never says the draft is saved once it has changed again', () => {
    for (const status of [...Object.values(SAVES), '']) {
      assert.equal(stateLine(bar(status, true))[2], 'Not saved yet');
    }
  });

  it('says only "Saved" in the bar for a spot saved earlier, and "Not saved yet" for a new copy', () => {
    assert.equal(stateLine(bar('', false))[2], 'Saved');
    assert.equal(stateLine(renderEditor(''))[2], 'Saved');
    assert.equal(stateLine(renderEditor())[2], 'Not saved yet');
  });
});

describe('every other sentence', () => {
  const others = [
    refusalSentence('full'),
    refusalSentence('unavailable'),
    'Saved a copy. You are now editing the copy.',
    'Updated with the copy saved in another tab.',
    'Loaded the copy saved in another tab.',
  ];

  for (const sentence of others) {
    it(`keeps its own note and leaves the bar's word alone: ${sentence.slice(0, 32)}…`, () => {
      assert.deepEqual(notes(note(sentence)).map(decode), [sentence]);
      assert.equal(stateLine(bar(sentence, false))[2], 'Saved');
      assert.ok(notes(renderEditor(sentence)).map(decode).includes(sentence));
    });
  }
});
