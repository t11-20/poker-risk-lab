/**
 * The 404 tells a lost reader where everything is. What its sentence promises is checked against the
 * links actually rendered: its own list, and the site footer every page is rendered inside.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const { CHECKS_PATH } = await import('../src/lib/checks.ts');
const { DOCUMENT_DESTINATIONS, NAV_DESTINATIONS, RECORD_DESTINATION } = await import('../src/lib/nav.ts');
const { NotFoundBody } = await importPage<{ NotFoundBody(): ReactElement }>('../src/app/not-found.tsx');
const { SiteFooter } = await importPage<{ SiteFooter(): ReactElement }>('../src/components/SiteFooter.tsx');

const hrefs = (html: string): ReadonlySet<string> =>
  new Set([...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/gu)].map((match) => match[1] ?? ''));
const text = (html: string): string =>
  html
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&#x27;|&#39;/gu, "'")
    .replace(/\s+/gu, ' ');

const SECTIONS = [...NAV_DESTINATIONS.map((d) => d.href), RECORD_DESTINATION.href];
const ELSEWHERE = [...DOCUMENT_DESTINATIONS.map((d) => d.href), CHECKS_PATH];

describe('the 404 says truthfully where the rest of the app is', () => {
  const body = markup(NotFoundBody());
  const footer = markup(SiteFooter());
  const listed = hrefs(body);
  const said = text(body);

  it('lists every section, and links whatever its sentence says it does', () => {
    assert.ok(SECTIONS.length >= 6 && ELSEWHERE.length >= 4, 'a sweep of nothing is not a pass');
    for (const href of SECTIONS) assert.ok(listed.has(href), `the 404 does not list ${href}`);
    if (/\beverything\b/iu.test(said)) {
      const missing = ELSEWHERE.filter((href) => !listed.has(href));
      assert.deepEqual(missing, [], 'the 404 says it lists everything, and these pages are not on it');
    }
  });

  it('sends a reader to the foot of the page only for pages the footer links', () => {
    if (!/\bare linked at the foot of this page\b/iu.test(said)) return;
    const footerLinks = hrefs(footer);
    const missing = ELSEWHERE.filter((href) => !listed.has(href) && !footerLinks.has(href));
    assert.deepEqual(missing, [], 'pages the 404 points to the footer for, which the footer does not link');
    const layout = readFileSync(new URL('../src/app/layout.tsx', import.meta.url), 'utf8');
    assert.match(layout, /<SiteFooter \/>/u, 'the root layout no longer renders the footer');
  });

  it('accounts for every page it does not list itself', () => {
    const unlisted = ELSEWHERE.filter((href) => !listed.has(href));
    if (unlisted.length === 0) return;
    assert.match(
      said,
      /\bare linked at the foot of this page\b/iu,
      `${unlisted.join(', ')} are not on the 404`,
    );
  });
});
