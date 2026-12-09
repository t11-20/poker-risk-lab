import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { it } from 'node:test';
import { type Context, createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const { SiteHeader } = await importPage<{
  SiteHeader(props: { fallbackUnits: number }): ReactElement;
}>('../src/components/SiteHeader.tsx');
const { PathnameContext, SearchParamsContext } = createRequire(import.meta.url)(
  'next/dist/shared/lib/hooks-client-context.shared-runtime',
) as { PathnameContext: Context<string | null>; SearchParamsContext: Context<URLSearchParams | null> };

function widthFlags(units: number): string[] {
  const header = createElement(SiteHeader, { fallbackUnits: units });
  const params = createElement(SearchParamsContext.Provider, { value: new URLSearchParams() }, header);
  const page = createElement(PathnameContext.Provider, { value: '/learn' }, params);
  const tag = /<header [^>]*>/u.exec(markup(page))?.[0];
  assert.ok(tag, 'the site header rendered');
  return ['data-wide-balance', 'data-long-balance'].filter((flag) => tag.includes(` ${flag}=`));
}

it('flags the balances whose pill needs the wide and long width estimates', () => {
  assert.deepEqual(widthFlags(9_999), []);
  assert.deepEqual(widthFlags(10_000), ['data-wide-balance']);
  assert.deepEqual(widthFlags(99_999), ['data-wide-balance']);
  assert.deepEqual(widthFlags(100_000), ['data-wide-balance', 'data-long-balance']);
});
