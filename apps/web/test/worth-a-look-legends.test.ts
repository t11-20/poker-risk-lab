/**
 * The review links to the Legends comparison, which scores the same hand. Both run here over hands the
 * engine dealt and the Coach read, so the two pages cannot disagree about a decision.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CoachReport, HandReviewDecision, HandReviewResponse } from '@prl/contracts';
import type { Action } from '@prl/poker-engine';
import { parseCards } from '@prl/poker-engine';
import {
  buildCoachReport,
  expandAssumedRange,
  LIVE_COACH_POLICY,
  READING_MARGIN_BIG_BLINDS,
  readsFromStartingGuide,
} from '@prl/poker-math';
import {
  QUALITY_BANDS_IN_BIG_BLINDS,
  scoreDecisionQuality,
} from '../../../packages/poker-ai/src/comparison.ts';
import { REVIEW_HAND_FOLDED, REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';
import { worthALook } from '../src/lib/worth-a-look.ts';
import { analysedHand } from './analysed-hands.ts';

const BIG_BLIND = 20;
const HANDS = 90;

const actionOf = ({ action, to }: HandReviewDecision): Action =>
  (to === null || action === 'call' ? { type: action } : { type: action, to }) as Action;

const scoreOf = (decision: HandReviewDecision, analysis: CoachReport) =>
  scoreDecisionQuality({ analysis, chosenAction: actionOf(decision), bigBlind: BIG_BLIND });

/** The silences the review keeps that Legends does not, by name so each is seen to come up. */
function silenceOf({ action, to }: HandReviewDecision, analysis: CoachReport): string | null {
  const { suggestion, candidates, equity, potOdds } = analysis;
  const sized = action === 'bet' || action === 'raise';
  if (sized && !candidates.some((row) => row.action === action && row.to === to)) return 'unpriced size';
  if (suggestion.confidence === 'low') return 'close reading';
  if (equity.method === 'monte-carlo' && potOdds.splitAcrossPots === true) return 'sampled split pots';
  const { sizeRange } = suggestion;
  const inRange = sizeRange !== undefined && to !== null && to >= sizeRange.min && to <= sizeRange.max;
  return sized && action === suggestion.action && inRange ? 'suggested size' : null;
}

const legendsScores = (review: HandReviewResponse) =>
  buildHandReplay(review).steps.flatMap(({ index, decision, analysis, isViewerDecision }) => {
    if (!isViewerDecision || decision === null || analysis === null) return [];
    if (readsFromStartingGuide(analysis)) return [];
    return [{ index, quality: scoreOf(decision, analysis), silence: silenceOf(decision, analysis) }];
  });

describe('the review and the Legends comparison of one hand', () => {
  it('share the half blind a decision may sit behind', () => {
    assert.equal(READING_MARGIN_BIG_BLINDS, 0.5);
    assert.equal(QUALITY_BANDS_IN_BIG_BLINDS.consistentWithAnalysis, READING_MARGIN_BIG_BLINDS);
  });

  it(`agree on ${HANDS} hands: the review points at the largest shortfall Legends finds, or nowhere`, () => {
    const seen: Record<string, number> = { spoke: 0, quiet: 0, several: 0, 'bet or raise read': 0 };
    const reviews = [REVIEW_HAND_SHOWDOWN, REVIEW_HAND_FOLDED];
    for (let seed = 1; seed <= HANDS; seed += 1) reviews.push(analysedHand(seed));
    for (const review of reviews) {
      const scores = legendsScores(review);
      const behind = scores.filter(({ quality }) => quality.band !== 'consistent-with-analysis');
      const open = behind.filter(({ silence }) => silence === null);
      for (const { silence } of behind) if (silence !== null) seen[silence] = (seen[silence] ?? 0) + 1;
      // The first of the largest, so the earlier of two level ones.
      const worst = open.reduce<(typeof open)[number] | undefined>(
        (most, score) => (most && most.quality.evGivenUp <= score.quality.evGivenUp ? most : score),
        undefined,
      );
      const pointed = worthALook(buildHandReplay(review));
      assert.equal(pointed?.index, worst?.index, `${review.hand.id}: the pages disagree`);
      seen[pointed === null ? 'quiet' : 'spoke'] = (seen[pointed === null ? 'quiet' : 'spoke'] ?? 0) + 1;
      if (pointed === null || worst === undefined) continue;
      if (open.length > 1) seen['several'] = (seen['several'] ?? 0) + 1;
      // The amount and the action are the two Legends prints in its own note.
      const note = worst.quality.note;
      const [, name, amount] =
        /: (.+?)(?:, all in,)? was ahead by ([\d,.]+) units\.$/u.exec(pointed.sentence) ?? [];
      assert.ok(
        amount !== undefined && note.includes(`priced ${amount} units`),
        `${pointed.sentence} / ${note}`,
      );
      assert.ok(
        name !== undefined && note.includes(`behind ${name.replace(' all in', '')},`),
        `${name} / ${note}`,
      );
      if (/^(?:betting|raising)/u.test(name))
        seen['bet or raise read'] = (seen['bet or raise read'] ?? 0) + 1;
    }
    // A sweep of nothing is not a pass: every outcome and every silence must have come up.
    const silences = ['unpriced size', 'close reading', 'sampled split pots'];
    for (const kind of [...Object.keys(seen), ...silences]) {
      assert.ok((seen[kind] ?? 0) > 0, `no hand covered "${kind}": ${JSON.stringify(seen)}`);
    }
  });
});

describe('a reading that was sampled', () => {
  /** Two opponents all in, so the only choices are to fold or to call `toCall` into 900 units. */
  const spot = (toCall: number, samples: number): CoachReport => {
    const heroCards = parseCards('7h 6h');
    const board = parseCards('Ah Kd 2h');
    const range = expandAssumedRange(LIVE_COACH_POLICY.range, [...heroCards, ...board]);
    return buildCoachReport({
      heroCards,
      board,
      street: 'flop',
      opponents: [2, 3].map((seat) => ({ label: `seat ${seat}`, range })),
      pot: 900 + toCall,
      contestablePot: 900 + toCall,
      toCall,
      heroCommittedThisStreet: 0,
      heroStack: 2000,
      opponentStacks: [2, 3].map(() => ({ behind: 0, committedThisStreet: toCall })),
      bigBlind: BIG_BLIND,
      legalActions: ['fold', 'call'],
      samples,
      seed: LIVE_COACH_POLICY.seed,
    });
  };
  const called = (analysis: CoachReport) => {
    const decisions = REVIEW_HAND_SHOWDOWN.decisions.map((decision, index) =>
      index === 4 ? { ...decision, analysis } : { ...decision, analysis: null },
    );
    const review = { ...REVIEW_HAND_SHOWDOWN, decisions };
    return {
      pointed: worthALook(buildHandReplay(review)),
      quality: scoreOf(decisions[4] as never, analysis),
    };
  };

  it('stays silent while its own margin of error covers the gap, and speaks past it', () => {
    const near = spot(880, 8_000);
    const { quality, pointed } = called(near);
    const points = near.equity.confidenceHalfWidthPoints ?? 0;
    const behind = -quality.evGivenUp;
    // The call plays for the 1,780 in the middle and its own 880.
    assert.ok(points > 0 && behind > 10 && behind < (points / 100) * 2660, `${behind} at ±${points}`);
    assert.notEqual(near.suggestion.confidence, 'low', 'silent for the margin and not for a close reading');
    assert.equal(pointed, null);
    assert.equal(called(spot(1300, 8_000)).pointed?.index, 4);
  });

  it('stays silent when the error itself was not sent', () => {
    const far = spot(1300, 8_000);
    const unsent = { ...far, equity: { ...far.equity, confidenceHalfWidthPoints: null } };
    assert.equal(called(unsent).pointed, null);
  });
});
