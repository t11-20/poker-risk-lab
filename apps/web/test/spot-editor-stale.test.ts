import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { it } from 'node:test';
import { type Context, createElement, type ReactElement } from 'react';
import type { SpotEditorProps } from '../src/components/SpotEditor.tsx';
import { scenarioFixture } from '../src/fixtures/scenarios.ts';
import type { SpotDraft } from '../src/lib/spot.ts';
import { draftFromScenario } from '../src/lib/spot-convert.ts';
import type { ReportState } from '../src/lib/use-spot-report.ts';
import { importPage, markup } from './page-render.ts';

const fixture = scenarioFixture('flop-flush-draw-price');
assert.ok(fixture);
const draft = draftFromScenario(fixture.scenario);
assert.ok(draft);

const stale: ReportState = { kind: 'idle', previous: fixture.analysis };
const reportStub =
  'data:text/javascript,' +
  encodeURIComponent(`export const useSpotReport = () => (${JSON.stringify(stale)});`);
const editorUrl = new URL('../src/components/SpotEditor.tsx', import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../lib/use-spot-report.ts' && context.parentURL === editorUrl) {
      return { url: reportStub, shortCircuit: true };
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

const cases = [
  ['an incomplete board', { ...draft, cards: { ...draft.cards, flop1: null } }, 'Check the board.'],
  ['a missing hole card', { ...draft, cards: { ...draft.cards, hole1: null } }, 'Check your cards.'],
  ['a missing big blind', { ...draft, bigBlind: '' }, 'Check the spot details.'],
] as const satisfies readonly (readonly [string, SpotDraft, string])[];

for (const [name, incomplete, reason] of cases) {
  it(`names ${name} in the editor's stale glance`, () => {
    const html = markup(
      createElement(
        SearchParamsContext,
        { value: new URLSearchParams({ from: 'flop-flush-draw-price' }) },
        createElement(SpotEditor, {
          originals: { 'flop-flush-draw-price': { title: fixture.scenario.title, draft: incomplete } },
        }),
      ),
    );
    const status = /class="prl-spot-editor__glance-state">([^<]*)<\/span>/u.exec(html)?.[1];
    assert.equal(status, `Out of date. ${reason}`);
  });
}
