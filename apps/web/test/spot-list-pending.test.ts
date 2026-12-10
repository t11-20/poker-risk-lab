/**
 * Before hydration the saved-spot list cannot be read. Its placeholder is the empty-state box, sized by
 * the empty-state sentence laid hidden under the visible one, so an empty list lands without moving the
 * form below it and the two heights cannot drift apart.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { importPage, markup } from './page-render.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const css = readFileSync(join(SRC, 'styles', 'spot-editor.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

const react = JSON.stringify(import.meta.resolve('react'));
const snapshotReact =
  'data:text/javascript,' +
  encodeURIComponent(`
  export * from ${react};
  export function useSyncExternalStore(_, client, server) {
    return typeof window === 'undefined' ? server() : client();
  }
`);
const libraryUrl = new URL('../src/lib/use-spot-library.ts', import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react' && context.parentURL === libraryUrl) {
      return { url: snapshotReact, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { default: SpotsPage } = await importPage<{ default: () => Parameters<typeof markup>[0] }>(
  '../src/app/lab/spots/page.tsx',
).finally(() => hook.deregister());
const { SpotList } = await importPage<{
  SpotList(props: { titles: Record<string, string>; headingId: string }): ReactElement;
}>('../src/components/SpotList.tsx');

function newSpotPath(node: ReactNode): string[] | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; href?: string }>(child) || typeof child.type !== 'string') {
      continue;
    }
    const step = `${child.type}:${child.key}`;
    if (child.type === 'a' && child.props.href === '/lab/spots/edit') return [step];
    const path = newSpotPath(child.props.children);
    if (path !== undefined) return [step, ...path];
  }
  return undefined;
}

describe('the saved-spot list before it is read', () => {
  it('has the pending and empty sentences, followed by the single New spot link before hydration', () => {
    const html = markup(SpotsPage());
    const pending = /<div class="prl-empty prl-spot-list__pending">([\s\S]*?)<\/div>/u.exec(html)?.[1];
    assert.ok(pending);
    assert.match(pending, /<p class="prl-note">Reading the spots saved in this browser\.<\/p>/u);
    assert.match(pending, /<p aria-hidden="true">No spots saved in this browser yet\.[^<]*<\/p><a /u);
    assert.match(pending, /href="\/lab\/spots\/edit">New spot<\/a>/u);
    assert.equal(html.match(/>New spot<\/a>/gu)?.length, 1);
  });

  it('shows the empty sentence after the storage read and keeps the link mounted', () => {
    let path: string[] | undefined;
    function List(): ReactElement {
      const output = SpotList({ titles: {}, headingId: 'spots' });
      path = newSpotPath(output);
      return output;
    }
    const pending = markup(createElement(List));
    const pendingPath = path;
    assert.ok(pendingPath, 'there is no link to focus before hydration');
    assert.match(pending, /aria-hidden="true">No spots saved in this browser yet\./u);
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: { getItem: () => null } },
    });
    try {
      const loaded = markup(createElement(List));
      assert.doesNotMatch(
        loaded,
        /Reading the spots saved in this browser|aria-hidden="true">No spots saved/u,
      );
      assert.match(loaded, /<p>No spots saved in this browser yet\.[^<]+<\/p>/u);
      assert.equal(loaded.match(/href="\/lab\/spots\/edit">New spot<\/a>/gu)?.length, 1);
      assert.deepEqual(path, pendingPath, 'a replacement link would drop keyboard focus');
    } finally {
      Reflect.deleteProperty(globalThis, 'window');
    }
  });

  it('stacks the two sentences in one cell and paints only the visible one', () => {
    assert.match(css, /\.prl-spot-list__pending \{[^}]*\bdisplay: grid;[^}]*\}/u);
    assert.match(css, /\.prl-spot-list__pending > p \{\s*grid-area: 1 \/ 1;\s*\}/u);
    assert.match(css, /\.prl-spot-list__pending > \[aria-hidden="true"\] \{\s*visibility: hidden;\s*\}/u);
  });
});
