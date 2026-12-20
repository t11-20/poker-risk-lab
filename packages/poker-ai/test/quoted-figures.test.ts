/**
 * A number in profile copy is either checked here against the code or recomputed from the stored run
 * by `simulation/quoted-figures.test.ts`. A sentence with a number nobody claims fails, so a new
 * figure cannot arrive untested.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROFILES, profileReaderTexts, sharedProfileReaderTexts } from '../src/profiles.ts';
import {
  type MeasuredRun,
  QUOTED_FIGURES,
  type QuotedFigure,
  quotesAFigure,
  sentencesOf,
} from './quoted-figures.ts';

function sentencesInScope(scope: string): readonly string[] {
  if (scope === 'shared') return sharedProfileReaderTexts().flatMap(sentencesOf);
  const profile = PROFILES.find((candidate) => candidate.naming.id === scope);
  if (profile === undefined) throw new Error(`no profile "${scope}"`);
  return profileReaderTexts(profile).flatMap(sentencesOf);
}

const SCOPES = ['shared', ...PROFILES.map((profile) => profile.naming.id)];

/** Takes the text as a function, so the control can run the real scan over edited copy. */
function unclaimedSentences(
  figures: readonly QuotedFigure[],
  scopeText: (scope: string) => readonly string[],
): readonly string[] {
  const unclaimed: string[] = [];
  for (const scope of SCOPES) {
    for (const sentence of scopeText(scope)) {
      if (!quotesAFigure(sentence)) continue;
      const claimed = figures.some((figure) => figure.scope === scope && figure.pattern.test(sentence));
      if (!claimed) unclaimed.push(`${scope}: ${sentence}`);
    }
  }
  return unclaimed;
}

test('every sentence in the profile copy that quotes a number or a rank is claimed by a figure', () => {
  const scanned = SCOPES.flatMap(sentencesInScope);
  assert.ok(scanned.length > 200, `read ${scanned.length} sentences`);
  assert.ok(scanned.filter(quotesAFigure).length >= 25);
  assert.deepEqual(unclaimedSentences(QUOTED_FIGURES, sentencesInScope), []);
});

test('a number or a rank added to a profile sentence without a figure is caught', () => {
  const added = ['Bets about 1.1 pots.', 'Bluffs more than any style here.'];
  const edited = (scope: string): readonly string[] =>
    scope === 'old-school-pressure' ? [...sentencesInScope(scope), ...added] : sentencesInScope(scope);
  assert.deepEqual(
    unclaimedSentences(QUOTED_FIGURES, edited),
    added.map((sentence) => `old-school-pressure: ${sentence}`),
  );
});

test('every figure still matches the sentence it was written for', () => {
  for (const figure of QUOTED_FIGURES) {
    const hits = sentencesInScope(figure.scope).filter((sentence) => figure.pattern.test(sentence));
    assert.ok(
      hits.length > 0,
      `${figure.scope}: no sentence matches ${figure.pattern}, so its check is idle`,
    );
  }
});

test('every code figure agrees with the code', () => {
  const code = QUOTED_FIGURES.filter((figure) => figure.kind === 'code');
  assert.ok(code.length >= 5, `${code.length} code figures`);
  const noRun: MeasuredRun = { byProfile: new Map(), referenceOpeningBetMean: Number.NaN };
  for (const figure of code) figure.check(noRun);
});
