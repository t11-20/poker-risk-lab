/**
 * /privacy §6 lists what deleting an account removes, and the /record panel says the same thing twice
 * before anything can be pressed. Each category /privacy lists must be named in both of the panel's
 * "deleted outright" sentences, so a category added to one and not the other fails here.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const prose = (...parts: readonly string[]): string =>
  readFileSync(join(SRC, ...parts), 'utf8')
    .replace(/\{' '\}/gu, ' ')
    .replace(/\s+/gu, ' ');

/** The privacy clause, and the words the panel uses for it. `null` only with the reason it is not named. */
const CATEGORIES: readonly {
  readonly privacy: RegExp;
  readonly panel: RegExp | null;
  readonly why?: string;
}[] = [
  { privacy: /^your account row$/iu, panel: null, why: 'the account is what the panel deletes' },
  { privacy: /^every session$/u, panel: /\byour sign-ins\b/iu },
  { privacy: /^every lesson you had marked as read$/u, panel: /\bthe lessons you have marked as read\b/iu },
  { privacy: /^every quiz answer$/u, panel: /\b(?:every quiz answer|your quiz answers)\b/iu },
  {
    privacy: /^every scenario attempt$/u,
    panel: /\b(?:every scenario decision|your scenario decisions)\b/iu,
  },
  { privacy: /^your seat at every table\b/u, panel: /\byour seat at every table\b/iu },
  {
    privacy: /^every place you hold or have held in a class\b/u,
    panel: /\bany place you hold or have held in a class\b/iu,
  },
];

/** The first sentence of §6's "Removed." item, split into its listed things. */
function privacyRemoved(): readonly string[] {
  const page = prose('app', 'privacy', 'page.tsx');
  const section = page.slice(page.indexOf('<h2>6. Deleting your account</h2>'));
  const item = /<strong>Removed\.<\/strong>\s*([^<]*?\.)\s/u.exec(section)?.[1];
  assert.ok(item !== undefined, 'the "Removed." item of /privacy §6 was not found');
  return item
    .replace(/\s+—.*$/u, '')
    .replace(/\.$/u, '')
    .split(/,\s*(?:and\s+)?/u)
    .map((clause) => clause.trim());
}

/** Both sentences of the panel that say what is deleted, each checked to be saying it is deleted. */
function panelDeleted(): readonly [string, string] {
  const control = prose('app', 'record', 'DeleteAccount.tsx');
  const intro =
    /You can close this account and take your record with you\. ([^<]*?) are deleted outright —/u.exec(
      control,
    )?.[1];
  const callout = /Deleted outright: ([^<]*?)<\/p>/u.exec(control)?.[1];
  assert.ok(intro !== undefined, 'the opening "are deleted outright" sentence was not found');
  assert.ok(callout !== undefined, 'the "Deleted outright:" callout was not found');
  for (const sentence of [intro, callout]) {
    assert.doesNotMatch(
      sentence,
      /\b(?:not|kept|except|unless)\b/iu,
      `a deletion list that hedges: "${sentence}"`,
    );
  }
  return [intro, callout];
}

describe('the deletion warning on /record names what /privacy says is removed', () => {
  it('names every removed category in both of its "deleted outright" sentences', () => {
    const removed = privacyRemoved();
    assert.ok(
      removed.length >= 7,
      `read ${removed.length} categories from /privacy; a sweep of nothing is not a pass`,
    );
    const sentences = panelDeleted();
    const missing: string[] = [];
    for (const clause of removed) {
      const known = CATEGORIES.filter((category) => category.privacy.test(clause));
      assert.equal(
        known.length,
        1,
        `/privacy removes "${clause}", which this test does not map to the panel`,
      );
      const [category] = known;
      if (category?.panel === null || category?.panel === undefined) {
        assert.ok(category?.why, `"${clause}" is not named and no reason is given`);
        continue;
      }
      for (const sentence of sentences) {
        if (!category.panel.test(sentence)) missing.push(`"${clause}" is not in: ${sentence}`);
      }
    }
    assert.deepEqual(missing, []);
  });
});
