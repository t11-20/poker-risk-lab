/**
 * The glossary has a topic no lesson teaches, so a topic count there contradicts /learn's. Home's and
 * /learn's own counts are held to the bundle by `product-counts.test.ts`.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { glossary, lessons } from '@prl/content';
import type { GlossaryEntry } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { importPage, markup } from './page-render.ts';

const { GlossaryBrowser } = await importPage<{
  GlossaryBrowser(props: { entries: readonly GlossaryEntry[] }): ReactElement;
}>('../src/components/GlossaryBrowser.tsx');

it('prints no topic count on the glossary that /learn would contradict', () => {
  const entries = glossary();
  assert.ok(entries.length >= 50, `only ${String(entries.length)} glossary term(s) were read`);
  const lessonTopics = new Set(lessons().map((lesson) => lesson.topic)).size;
  const html = markup(createElement(GlossaryBrowser, { entries }));
  const counted = /(\d+) topics?\b/u.exec(html);
  if (counted !== null) {
    assert.equal(Number(counted[1]), lessonTopics, 'the glossary counts topics the lessons do not');
  }
  assert.match(html, new RegExp(`aria-live="polite">${String(entries.length)} terms\\.</p>`, 'u'));
});
