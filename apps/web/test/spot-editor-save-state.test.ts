/**
 * A successful Save says so once, in the bar's own state line: a separate "Saved in this browser." line
 * under the bar pushed the editor down 34px at 1440. The live region still announces it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { it } from 'node:test';
import { type Context, createElement, type ReactElement } from 'react';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import type { SpotEditorProps } from '../src/components/SpotEditor.tsx';
import { scenarioFixture } from '../src/fixtures/scenarios.ts';
import { draftFromScenario } from '../src/lib/spot-convert.ts';
import type { ReportState } from '../src/lib/use-spot-report.ts';
import { importPage, markup } from './page-render.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../src/styles/spot-editor.css').replace(/\/\*[\s\S]*?\*\//gu, '');
const editor = read('../src/components/SpotEditor.tsx');
const CONFIRMATION = 'Saved in this browser.';

const idle: ReportState = { kind: 'idle', previous: null };
const editorUrl = new URL('../src/components/SpotEditor.tsx', import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../lib/use-spot-report.ts' && context.parentURL === editorUrl) {
      const stub = `export const useSpotReport = () => (${JSON.stringify(idle)});`;
      return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { SpotEditor } = await importPage<{
  SpotEditor(props: SpotEditorProps): ReactElement;
}>('../src/components/SpotEditor.tsx').finally(() => hook.deregister());
const { SearchParamsContext } = createRequire(import.meta.url)(
  'next/dist/shared/lib/hooks-client-context.shared-runtime',
) as { SearchParamsContext: Context<URLSearchParams | null> };

const id = 'flop-flush-draw-price';
const fixture = scenarioFixture(id);
assert.ok(fixture);
const draft = draftFromScenario(fixture.scenario);
assert.ok(draft);
const html = markup(
  createElement(
    SearchParamsContext,
    { value: new URLSearchParams({ from: id }) },
    createElement(SpotEditor, { originals: { [id]: { title: fixture.scenario.title, draft } } }),
  ),
);

it('reserves the success sentence in the state line before the first Save', () => {
  const state = /<p class="prl-spot-editor__state"([^>]*)><span>([^<]*)<\/span><\/p>/u.exec(html);
  assert.ok(state, 'no state line with its own text span');
  assert.match(state[1] ?? '', new RegExp(`data-save-confirmation="${CONFIRMATION}"`, 'u'));
  assert.equal(
    declarationsOf(css, '.prl-spot-editor__state::before').get('content'),
    'attr(data-save-confirmation)',
  );
  for (const part of ['.prl-spot-editor__state > span', '.prl-spot-editor__state::before']) {
    assert.equal(declarationsOf(css, part).get('grid-area'), '1 / 1', `${part} does not share one cell`);
  }
});

it('shows a successful Save once, while the live region still announces it', () => {
  assert.match(editor, /<p className="prl-live-region" role="status" aria-live="polite">\s*\{saveStatus\}/u);
  assert.match(editor, /if \(text === '' \|\| saveSucceeded\(text\) \|\|/u);
  assert.match(editor, /<StatusNote text=\{saveStatus\}/u);
  assert.match(editor, /written\(commit\(next\.spots\), SAVE_CONFIRMATION\)/u);
});

it('never says the draft is saved once it has changed again', () => {
  assert.match(
    editor,
    /\{dirty \? 'Not saved yet' : saveSucceeded\(status\) \? SAVE_CONFIRMATION : 'Saved'\}/u,
  );
});
