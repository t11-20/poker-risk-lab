/**
 * A number in profile copy is either checked here against the code or recomputed from the stored run
 * by `simulation/quoted-figures.test.ts`. A sentence with a number nobody claims fails, so a new
 * figure cannot arrive untested.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROFILES, profileReaderTexts, sharedProfileReaderTexts } from '../src/profiles.ts';
import type { SeatSimulationStats } from '../src/stats.ts';
import {
  type MeasuredProfile,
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

const RATES = { n: 400, fold: 0.35, call: 0.6, raise: 0.05 };
const LEVEL: MeasuredProfile = {
  stats: { vpip: 0.2, pfr: 0.19 } as SeatSimulationStats,
  facing: RATES,
  facingPairOrBetter: RATES,
  facingNoPair: RATES,
  facingLater: RATES,
  facingRaiseOfOwnBet: RATES,
  noPairShareOfAggression: 0.3,
  betRateWhenFree: 0.3,
  openingBetMean: 0.7,
  strongOpeningBetMean: 0.72,
  weakOpeningBetMean: 0.7,
  strongShareOfBiggerBets: 0.7,
  entryActingLast: 0.4,
  entryActingFirst: 0.2,
  allInHandsPer100: 5,
};

/** A run where every style measures `LEVEL`, except the edits given for one of them. */
function levelRun(edits: Readonly<Record<string, Partial<MeasuredProfile>>> = {}): MeasuredRun {
  const byProfile = new Map(
    PROFILES.map((profile) => [profile.naming.id, { ...LEVEL, ...edits[profile.naming.id] }] as const),
  );
  return { byProfile, referenceOpeningBetMean: 1 };
}

function figureQuoting(scope: string, words: string): QuotedFigure {
  const found = QUOTED_FIGURES.filter(
    (figure) => figure.scope === scope && figure.pattern.source.includes(words),
  );
  assert.equal(found.length, 1, `${found.length} ${scope} figures quote "${words}"`);
  return found[0] as QuotedFigure;
}

test('a style tied with another is not "more than any" or "the fewest" (negative control)', () => {
  const most = figureQuoting('calling-station', 'more than any style here');
  const fewest = figureQuoting('disciplined-specialist', 'the fewest hands');
  assert.throws(() => most.check(levelRun()), /not the highest/);
  assert.throws(() => fewest.check(levelRun()), /not the fewest/);
  const others = PROFILES.filter((profile) => profile.naming.id !== 'calling-station');
  const leads = Object.fromEntries(
    others.map((profile) => [profile.naming.id, { facing: { ...RATES, call: 0.4 } }] as const),
  );
  most.check(levelRun(leads));
  const looser = Object.fromEntries(
    PROFILES.filter((profile) => profile.naming.id !== 'disciplined-specialist').map(
      (profile) => [profile.naming.id, { stats: { vpip: 0.3, pfr: 0.2 } as SeatSimulationStats }] as const,
    ),
  );
  fewest.check(levelRun(looser));
});

test('"a slightly bigger bet usually means a stronger hand" fails when it does not (negative control)', () => {
  const claims = [
    figureQuoting('vocal-aggressor', 'a slightly bigger bet usually means'),
    figureQuoting('old-school-pressure', 'a slightly bigger bet usually means'),
    figureQuoting('fundamentals-coach', 'a slightly bigger bet usually means'),
    figureQuoting('foundational-reader', 'a slightly bigger bet usually means'),
  ];
  for (const claim of claims) {
    claim.check(levelRun());
    const weak = Object.fromEntries(
      PROFILES.map((profile) => [profile.naming.id, { strongShareOfBiggerBets: 0.4 }] as const),
    );
    assert.throws(() => claim.check(levelRun(weak)), /of its bigger bets were strong/);
  }
});
