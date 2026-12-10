import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { PlayerView } from '@prl/poker-engine';
import type { TableStageStatus } from '../src/components/TableStage.tsx';
import * as coachBody from '../src/lib/coach-body.ts';

const { coachBodyFor, noAnalysisReason, reviewHrefFor } = coachBody;

const WEB_SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');

const STATUSES: readonly TableStageStatus[] = ['idle', 'loading', 'ready', 'error', 'complete'];

describe('what the Coach panel holds', () => {
  it('says the hand is over beside a finished hand, even when it was handed a report (REGRESSION)', () => {
    // `/play?state=complete` once showed the flop decision's report beside a settled table.
    assert.equal(coachBodyFor('complete', true), 'hand-over');
    assert.equal(coachBodyFor('complete', false), 'hand-over');
  });

  it('shows a report during a hand, and only then', () => {
    const shown = STATUSES.filter((status) => coachBodyFor(status, true) === 'report');
    assert.deepEqual(shown, ['idle', 'loading', 'ready', 'error']);
  });

  it('holds a skeleton only while something is loading, and says why otherwise', () => {
    assert.deepEqual(
      STATUSES.map((status) => coachBodyFor(status, false)),
      ['unavailable', 'skeleton', 'unavailable', 'unavailable', 'hand-over'],
    );
  });
});

/** The two fields the rule reads. `fixtures/table.ts` imports `@prl/ui`, which this runner cannot load. */
function finished(viewerSeat: number | null): PlayerView {
  return { handId: 'hand_abc', street: 'complete', viewerSeat } as unknown as PlayerView;
}

describe('the review a finished hand links to', () => {
  it('links a reader who was dealt into the hand', () => {
    assert.equal(reviewHrefFor(finished(2)), '/review/hand_abc');
    assert.equal(reviewHrefFor(finished(0)), '/review/hand_abc', 'seat 0 is a seat');
  });

  it('links nobody who watched it (REGRESSION: a spectator was sent to a 404)', () => {
    const watched = finished(null);
    assert.equal(reviewHrefFor(watched), undefined);
    assert.equal(reviewHrefFor(null), undefined);
  });
});

/** A view with only the reader's own seat in it, at `status`, or with no seat of theirs at all. */
function holding(status: 'active' | 'folded' | 'allIn' | 'sittingOut' | null): PlayerView {
  const seats = status === null ? [{ isSelf: false, status: 'active' }] : [{ isSelf: true, status }];
  return { seats } as unknown as PlayerView;
}

describe('what the panel says when there is no analysis mid-hand (audit at 6b3886e, minor 7)', () => {
  const PRESS = /Refresh the analysis/u;

  it('explains when the next analysis will come without pointing to a control', () => {
    assert.match(noAnalysisReason(holding('active')), /when it is your turn\./u);
    for (const status of ['active', 'folded', 'allIn', 'sittingOut', null] as const) {
      assert.doesNotMatch(
        noAnalysisReason(holding(status)),
        PRESS,
        `told a ${String(status)} reader to press`,
      );
    }
  });

  it('says why there is nothing to price, in the reader’s own case', () => {
    assert.match(noAnalysisReason(holding('folded')), /out of this hand/u);
    assert.match(noAnalysisReason(holding('allIn')), /all in/u);
    assert.match(noAnalysisReason(holding(null)), /not dealt into this hand/u);
  });
});

describe('the Coach while the reader waits, and its retry (audit r8, play-r8-1)', () => {
  const { coachWaitReason, offersCoachRetry, asSentence, unreadableCoachReason } = coachBody;
  const REFUSED = 'That hand is no longer in progress.';
  const RETRY = {
    live: true,
    isMyTurn: true,
    coachOff: false,
    problem: 'Analysis failed.',
    inFlight: false,
    decisionPending: false,
  };

  it('says when the analysis comes while another seat acts, and never shows a problem then', () => {
    const waiting = coachWaitReason(holding('active'), { isMyTurn: false, problem: REFUSED });
    assert.equal(waiting, 'The Coach prices your next decision when it is your turn.');
  });

  it('on the reader’s turn, says the analysis is coming, or why it failed', () => {
    assert.equal(
      coachWaitReason(holding('active'), { isMyTurn: true, problem: null }),
      coachBody.COACH_IN_FLIGHT_REASON,
    );
    assert.equal(
      coachWaitReason(holding('active'), { isMyTurn: true, problem: 'Analysis failed.' }),
      'Analysis failed.',
    );
  });

  it('offers a retry only after a failure on the reader’s own turn, with nothing in flight', () => {
    assert.equal(offersCoachRetry(RETRY), true);
    for (const [field, value] of [
      ['live', false],
      ['isMyTurn', false],
      ['coachOff', true],
      ['problem', null],
      ['inFlight', true],
      ['decisionPending', true],
    ] as const) {
      assert.equal(
        offersCoachRetry({ ...RETRY, [field]: value }),
        false,
        `offered with ${field}=${String(value)}`,
      );
    }
  });

  it('ends a reason with one full stop (REGRESSION: "in progress..")', () => {
    assert.equal(asSentence(REFUSED), REFUSED);
    assert.equal(asSentence('the requestId was missing'), 'The requestId was missing.');
    assert.doesNotMatch(unreadableCoachReason('the frame did not parse.'), /\.\./u);
    assert.match(
      unreadableCoachReason('the frame did not parse'),
      /could not read: the frame did not parse\. /u,
    );
  });

  // `LiveTable.tsx` imports `@prl/ui`, which this runner cannot load, so the wiring is read from source.
  it('is what the live table shows, and the only place it offers the retry', () => {
    const live = readFileSync(join(WEB_SRC, 'app', 'play', 'LiveTable.tsx'), 'utf8');
    assert.match(
      live,
      /coachWaitReason\(live\.table\.view, \{ isMyTurn: live\.isMyTurn, problem: live\.coachProblem \}\)/u,
    );
    assert.match(live, /const canRetryCoach = offersCoachRetry\(\{/u);
    assert.match(live, /\{\.\.\.\(canRetryCoach \? \{ onRetryCoach: live\.askCoach \} : \{\}\)\}/u);
    assert.doesNotMatch(live, /Refresh the analysis/u, 'the connection card offers the Coach request again');
  });
});

describe('the phone sheet handle', () => {
  const { handleWord } = coachBody;

  it('offers an analysis only when there is one (REGRESSION)', () => {
    // It read "Show the analysis" between turns and at the end of a hand, over "Hand over".
    assert.ok(handleWord, 'coach-body.ts exports no handleWord');
    assert.equal(handleWord('report', false), 'Show the analysis');
    assert.equal(handleWord('skeleton', false), 'Analysis loading');
    assert.equal(handleWord('hand-over', false), 'Hand over');
    assert.equal(handleWord('unavailable', false), 'No analysis yet');
  });

  it('says what closing hides', () => {
    assert.ok(handleWord);
    assert.equal(handleWord('report', true), 'Hide the analysis');
    assert.equal(handleWord('skeleton', true), 'Hide the analysis');
    assert.equal(handleWord('hand-over', true), 'Hide the Coach');
    assert.equal(handleWord('unavailable', true), 'Hide the Coach');
  });

  it('uses the same handle whether there is a review or not', () => {
    const stage = readFileSync(join(WEB_SRC, 'components', 'TableStage.tsx'), 'utf8');
    assert.match(stage, /handleWord\(body, open\)/u);
  });
});
