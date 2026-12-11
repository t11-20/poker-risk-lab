/**
 * One hand, replayed. The reconstruction runs here, not in the client (`src/lib/hand-replay.ts`), so
 * the browser receives the replay as data. "No such hand" and "could not find out" are different
 * screens. `missing` means the API returned 404 or the hand id was malformed. Both render a 200: an
 * in-page `notFound()` serves empty HTML in Next 16, and 401 needs the experimental `unauthorized()`.
 */

import type { HandReviewResponse } from '@prl/contracts';
import { Chip, formatSignedUnits, formatUnits, netWord, pluralise } from '@prl/ui';
import type { Metadata } from 'next';
import { cache, type ReactElement } from 'react';
import { BreakableText } from '../../../components/BreakableText.tsx';
import { HandReplay } from '../../../components/HandReplay.tsx';
import { handReviewFixture } from '../../../fixtures/review.ts';
import { API_PATHS, apiGet, EXPENSIVE_READ_TIMEOUT_MS, safeFetch } from '../../../lib/api.ts';
import { endingChipFor } from '../../../lib/hand-ending.ts';
import { buildHandReplay } from '../../../lib/hand-replay.ts';
import { formatTimestamp } from '../../../lib/lab-labels.ts';
import { legendHandReviewHref, legendsCanCompare } from '../../../lib/legend-links.ts';
import { decisionCount, ownDecisionCount } from '../../../lib/replay-steps.ts';
import {
  decideReview,
  type ReviewFallbackCause,
  type ReviewState as ReviewStateOf,
} from '../../../lib/review-fetch.ts';
import { reviewPageMetadata } from '../../../lib/review-titles.ts';
import { readerCallOptions } from '../../../lib/server-session.ts';
import { ReviewNotFoundBody } from './ReviewNotFoundBody.tsx';
import '../../../styles/page.css';
import '../../../styles/review.css';

interface RouteParams {
  readonly handId: string;
}

type ReviewState = ReviewStateOf<HandReviewResponse>;

function loadReview(handId: string): Promise<ReviewState> {
  return decideReview(
    handId,
    async (handId) => {
      // A server-side `fetch` has no cookie jar, so the reader's cookie is forwarded.
      const reader = await readerCallOptions();
      return safeFetch<HandReviewResponse>(() =>
        // The server builds the review under an eight-second budget, longer than the default deadline.
        apiGet<HandReviewResponse>(API_PATHS.hand(handId), {
          ...reader,
          timeoutMs: EXPENSIVE_READ_TIMEOUT_MS,
        }),
      );
    },
    handReviewFixture,
  );
}

const loadReviewOnce = cache(loadReview);

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<RouteParams>;
}): Promise<Metadata> {
  const { handId } = await params;
  const data = await loadReviewOnce(handId);
  if (data.state === 'live' || data.state === 'sampled') {
    return reviewPageMetadata({ state: data.state, handNumber: data.review.hand.handNumber });
  }
  if (data.state === 'missing') return reviewPageMetadata(data);
  return reviewPageMetadata(data);
}

/**
 * Not the 404 page and not the error boundary. It prints the client's own transport message, which
 * carries no request content, because "aborted due to timeout" tells a reader to retry.
 */
function ReviewUnavailable({
  handId,
  cause,
  detail,
}: {
  readonly handId: string;
  readonly cause: ReviewFallbackCause;
  readonly detail: string;
}): ReactElement {
  return (
    <div className="prl-container prl-review-page">
      <header className="prl-page-head">
        <p className="prl-eyebrow">
          <a className="prl-crumb" href="/review">
            Hand history
          </a>
        </p>
        <h1 className="prl-display-2 prl-page-head__title">
          {cause === 'signedOut' ? 'This replay needs a session' : 'This hand could not be loaded'}
        </h1>
        <p className="prl-page-head__standfirst">
          {cause === 'signedOut'
            ? 'A hand replay is one player’s own history, and this browser is not carrying a session — so ' +
              'there was nothing to look this hand up with. That is a fact about this browser, not about ' +
              'the hand: nothing here has established whether it exists.'
            : cause === 'busy'
              ? 'Too many hand replays were opened from this session in the last minute, so this one was ' +
                'not built. The page can be reloaded in about a minute.'
              : 'The hands service did not answer, so this replay could not be built. That is not the same ' +
                'as the hand not existing — nothing here has established whether it does. Opening a hand ' +
                'is a read, so asking again changes nothing and is safe.'}
        </p>
      </header>

      <dl className="prl-unavailable-facts">
        <div>
          <dt className="prl-label">Hand</dt>
          <dd>
            <code className="prl-mono">{handId}</code>
          </dd>
        </div>
        <div>
          <dt className="prl-label">What happened</dt>
          <dd>{detail}</dd>
        </div>
      </dl>
      {/* The slow-answer note is false for a 429, which answered at once. */}
      {cause === 'busy' ? null : (
        <p className="prl-note">
          {cause === 'signedOut'
            ? 'Opening a table creates a guest session in one request, with no email and no password. Hands ' +
              'you played in a session this browser no longer holds cannot be recovered from here.'
            : 'A replay is rebuilt from the action log on every request — nothing about it is stored — so a ' +
              'hand with several decisions in it is real work for the server, and a slow answer is a slow ' +
              'answer rather than a missing hand.'}
        </p>
      )}

      <nav className="prl-page-nav" aria-label="Hand history">
        {cause === 'signedOut' ? (
          <>
            <a className="prl-btn prl-btn--primary prl-btn--md" href="/play">
              Open a table
            </a>
            <a href="/review">All hands</a>
          </>
        ) : (
          <>
            <a href={`/review/${encodeURIComponent(handId)}`}>Try this hand again</a>
            <a href="/review">All hands</a>
            <a href="/lab">Scenario Lab</a>
          </>
        )}
      </nav>
    </div>
  );
}

export default async function HandReviewPage({
  params,
}: {
  readonly params: Promise<RouteParams>;
}): Promise<ReactElement> {
  const { handId } = await params;
  const data = await loadReviewOnce(handId);
  // Next 16 `notFound()` from a page returns empty HTML, and hand ids cannot be enumerated at build
  // time, so the page renders the missing-hand body itself.
  if (data.state === 'missing') return <ReviewNotFoundBody />;
  if (data.state === 'unavailable') {
    return <ReviewUnavailable handId={handId} cause={data.cause} detail={data.detail} />;
  }

  const { review } = data;
  const replay = buildHandReplay(review);
  const net = review.hand.heroNet;
  const ending = endingChipFor(review.hand);
  const actions = pluralise(decisionCount(replay), 'action');

  return (
    <div className="prl-container prl-review-page">
      <header className="prl-page-head prl-replay-head">
        <p className="prl-eyebrow">
          <a className="prl-crumb" href="/review">
            Hand history
          </a>
          {' · '}
          {formatTimestamp(review.hand.startedAt)}
          {data.state === 'sampled' ? ' · Sample hand' : null}
        </p>
        <h1 className="prl-display-2 prl-page-head__title">{`Hand ${review.hand.handNumber}`}</h1>
        <ul className="prl-review-summary">
          <li>
            <span className="prl-label">Pot</span>
            <span className="prl-review-summary__value">{formatUnits(review.hand.potTotal)}</span>
          </li>
          <li>
            <span className="prl-label">Result</span>
            <span
              className="prl-review-summary__value prl-review-net"
              data-sign={net === null ? 'unknown' : net > 0 ? 'positive' : net < 0 ? 'negative' : 'neutral'}
            >
              {net === null ? (
                'not settled'
              ) : (
                <span className="prl-review-net__value">{formatSignedUnits(net)}</span>
              )}
              {net === null ? null : <span className="prl-review-net__word">{netWord(net)}</span>}
            </span>
          </li>
          <li>
            <span className="prl-label">Ending</span>
            <Chip tone={ending.tone} glyph={ending.glyph}>
              {ending.label}
            </Chip>
          </li>
          <li>
            <span className="prl-label">Your decisions</span>
            {/* Counted as the transport's counter counts them: the reader's own, out of every action. */}
            <span className="prl-review-summary__value">
              {String(ownDecisionCount(replay))}
              <span className="prl-review-summary__aside">{` of ${actions}`}</span>
            </span>
          </li>
        </ul>
      </header>

      <HandReplay
        review={review}
        replay={replay}
        sampleNote={
          data.state === 'sampled' ? (
            <p className="prl-source-note prl-note">
              <span className="prl-label prl-label--accent">Fixture data</span>{' '}
              {data.cause === 'signedOut'
                ? 'This browser is not carrying a session, so the hands API had nothing to look your ' +
                  'history up with, and this replay is a sample hand rather than one of yours.'
                : data.cause === 'busy'
                  ? 'Too many hand replays were opened from this session in the last minute, so this ' +
                    'replay is a bundled sample rather than one of your hands. The page can be reloaded ' +
                    'in about a minute.'
                  : 'The hands API is not reachable, so this replay is a bundled sample rather than ' +
                    'one of your hands.'}{' '}
              It comes from{' '}
              <code className="prl-mono">
                <BreakableText>src/fixtures/review.ts</BreakableText>
              </code>
              , which was generated by running the real <code className="prl-mono">buildHandReview</code> over
              hand-shaped rows — so the hole-card rule, the per-decision analysis and the Merkle proofs below
              are the endpoint&rsquo;s own output rather than an imitation of it.
            </p>
          ) : null
        }
      />

      <nav className="prl-page-nav" aria-label="Hand history">
        <a href="/review">All hands</a>
        {/* Only a hand of the reader's own (no sample fallback there) that the Legends review can compare. */}
        {data.state === 'live' && legendsCanCompare(review) ? (
          <a href={legendHandReviewHref(handId)}>{`Review hand ${review.hand.handNumber} in Legends`}</a>
        ) : null}
        <a href="/lab">Scenario Lab</a>
      </nav>
    </div>
  );
}
