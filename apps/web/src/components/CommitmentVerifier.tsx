'use client';

/**
 * The commitment verifier: re-runs the deck proof in the reader's own browser.
 *
 * The server's verdict alone is worthless, because a dishonest server would vouch for itself. So
 * `lib/deck-proof.ts` runs the engine's `verifyDeckReveal` client-side and this shows both answers.
 * `checkDeckProof` first binds the reveal to the published root and context, because a payload's
 * proofs always verify against the root they carry (`test/deck-proof-binding.test.ts`). It then
 * requires the proved cards to be the board and shown hands, where the deal from the button put them.
 *
 * Through `lib/deck-proof.ts` this is the only browser code that hashes, so /review/[handId] is the one
 * route that ships the bundler's `crypto` and `Buffer` polyfills (`scripts/client-bundle-audit.mjs`).
 * They were checked in a real browser on a nine-position proof. A hand-rolled SHA-256 could disagree
 * with the server's.
 *
 * An empty reveal is a result, not a failure, when everybody folded: nothing public is left to prove,
 * and revealing more would publish folded hole cards. An interrupted hand's reveal is empty because
 * its deck was never revealed, so the cards it dealt cannot be proved and the chip is not a tick.
 * The proof shows cards were fixed before the first action. It does not show the deck was chosen
 * fairly, and the screen says so.
 */

import type { HandReviewResponse } from '@prl/contracts';
import { Callout, Chip, PlayingCard, pluralise } from '@prl/ui';
import { type ReactElement, useEffect, useId, useState } from 'react';
import {
  checkDeckProof,
  type DeckProofCheck,
  type DeckProofOutcome,
  OUTCOME_CHIP,
  outcomeOf,
  type PublicDealSource,
  pinnedToButton,
  publicDealOf,
} from '../lib/deck-proof.ts';

/** 52 deck positions. Named so the "9 of 52" copy cannot drift from the engine's deck size. */
const DECK_POSITIONS = 52;

export interface CommitmentVerifierProps {
  readonly commitmentRoot: string;
  readonly commitmentContext: string;
  /** `HandReviewResponse.reveal`, which the contract types as `unknown`. */
  readonly reveal: unknown;
  /** The board and shown hands on the page, which every proved card must be. */
  readonly shown: PublicDealSource;
  /** The server's own verdict, shown beside the browser's so a disagreement is visible. */
  readonly serverVerification: HandReviewResponse['verification'];
  /** Required, so a new caller cannot fall back to telling an interrupted hand everybody folded. */
  readonly interrupted: boolean;
  readonly className?: string;
}

/** The root and context props are what `checkDeckProof` binds the reveal to. */
export function CommitmentVerifier(props: CommitmentVerifierProps): ReactElement {
  const { commitmentRoot, commitmentContext, reveal, serverVerification, interrupted, className } = props;
  const { shown } = props;
  const [check, setCheck] = useState<DeckProofCheck>({ state: 'pending' });
  const headingId = useId();
  const rootId = useId();

  useEffect(() => {
    // In an effect, not a `useState` initialiser, which also runs on the server and would make
    // "checked in your browser" untrue.
    setCheck(checkDeckProof(reveal, commitmentRoot, commitmentContext, publicDealOf(shown)));
  }, [reveal, commitmentRoot, commitmentContext, shown]);

  const outcome = outcomeOf(check, interrupted);
  const chip = OUTCOME_CHIP[outcome];
  const proved = check.state === 'checked' ? check.result.verifiedIndices.length : 0;
  // A review with no button had its hands checked against every rotation, so it claims no positions.
  const where = pinnedToButton(publicDealOf(shown))
    ? ', each where the deal put it from the button shown'
    : '';

  return (
    <section
      className={['prl-verifier', className].filter((p) => p !== undefined).join(' ')}
      aria-labelledby={headingId}
    >
      <header className="prl-verifier__head">
        <span className="prl-eyebrow">Deal verification</span>
        <h2 className="prl-verifier__title" id={headingId}>
          Check the deal yourself
        </h2>
        <Chip tone={chip.tone} glyph={chip.glyph}>
          {chip.label}
        </Chip>
      </header>

      <p className="prl-prose prl-verifier__lead">
        Your browser can check each revealed card against the Merkle root below, a fingerprint of the shuffled
        deck. The server sends that root to the table when a hand begins, before anyone acts.
      </p>

      <dl className="prl-verifier__facts">
        <dt className="prl-label">Merkle root</dt>
        <dd className="prl-mono prl-verifier__hash" id={rootId}>
          {commitmentRoot === '' ? 'not published' : commitmentRoot}
        </dd>
        <dt className="prl-label">Table and hand</dt>
        <dd className="prl-mono prl-verifier__hash">{commitmentContext}</dd>
        <dt className="prl-label">Proved in your browser</dt>
        <dd className="prl-verifier__count">
          {/* "0 of 52" would read as a check that ran, so `other-hand` says nothing was checked. */}
          {check.state === 'pending' ? 'checking…' : null}
          {check.state === 'not-this-hand' ? 'not checked — this proof is for another hand' : null}
          {check.state === 'pending' || check.state === 'not-this-hand'
            ? null
            : `${proved} of ${DECK_POSITIONS} deck ${proved === 1 ? 'position' : 'positions'}`}
        </dd>
        <dt className="prl-label">The server said</dt>
        <dd className="prl-verifier__count">
          {`${serverVerification.ok ? 'verified' : 'not verified'}, ${pluralise(
            serverVerification.verifiedPositions,
            'position',
          )}`}
        </dd>
      </dl>

      {/* The reader's own result, stated before any caveat about it. */}
      {outcome === 'pending' ? (
        <p className="prl-verifier__status">
          <span className="prl-skeleton prl-skeleton--line prl-verifier__skeleton" aria-hidden="true" />
          <span className="prl-visually-hidden">Recomputing the deck proof in your browser.</span>
        </p>
      ) : null}

      {outcome === 'proved' ? (
        <Callout tone="note" title={`${pluralise(proved, 'position')} proved against the published root`}>
          {`Your browser checked ${pluralise(proved, 'revealed card')} against the Merkle root above. They are the board and every hand turned face up here${where}. The other ${DECK_POSITIONS - proved} cards stay sealed.`}
        </Callout>
      ) : null}

      <EmptyReveal outcome={outcome} />

      {/*
        A proof of a different deal, distinct from `mismatch` and `unreadable`. Nothing is established
        or disproved about this hand. `role="alert"` as for `mismatch`, because the page cannot answer
        the reader's question.
      */}
      {outcome === 'other-hand' ? (
        <div className="prl-error" role="alert">
          <p className="prl-error__title">
            <span aria-hidden="true">! </span>
            This proof is for a different hand
          </p>
          <p>{check.state === 'not-this-hand' ? `${check.why}.` : ''}</p>
          <p>
            Your browser stopped there and checked nothing. These proofs would always pass against their own
            root, so they tell you nothing about this hand.
          </p>
          <p>
            This is not a failed proof. An operator can use the root and the table and hand above to find out
            why.
          </p>
        </div>
      ) : null}

      {outcome === 'mismatch' ? (
        <div className="prl-error" role="alert">
          <p className="prl-error__title">
            <span aria-hidden="true">! </span>
            Error — the proof did not check out
          </p>
          <p>
            {check.state === 'checked' && check.result.reason !== undefined
              ? check.result.reason
              : 'The recomputed hashes did not match the published root.'}
          </p>
          <p>
            This is the one result on this screen that should not happen. The cards shown cannot be proved to
            be the ones dealt from the committed deck. This page cannot tell you why. An operator can use the
            root and the table and hand above to look into it.
          </p>
        </div>
      ) : null}

      {outcome === 'unreadable' ? (
        <Callout tone="warning" title="There was no reveal for your browser to check">
          {check.state === 'unreadable' ? check.why : ''}
          {'. '}
          This is not a failed proof, and it is not an empty one. There was nothing to check, so your browser
          makes no claim either way.
        </Callout>
      ) : null}

      {check.state === 'checked' && check.reveal.cards.length > 0 ? (
        <div className="prl-verifier__cards">
          <p className="prl-label">The proved positions</p>
          <ol className="prl-verifier__card-list">
            {check.reveal.cards.map((entry) => (
              <li className="prl-verifier__card" key={entry.index}>
                <span className="prl-index" aria-hidden="true">
                  {formatPosition(entry.index)}
                </span>
                <PlayingCard card={entry.card} size="sm" />
                <span className="prl-visually-hidden">{`at deck position ${entry.index}`}</span>
              </li>
            ))}
          </ol>
          <p className="prl-note">
            The number above each card is its place in the deck. Players&rsquo; cards come first, one at a
            time round the table, then the board.
          </p>
        </div>
      ) : null}

      <details className="prl-disclose">
        <summary className="prl-disclose__summary">What this proves, and what it does not</summary>
        <div className="prl-disclose__body">
          <p className="prl-note">
            <strong>It proves</strong> that the board and every hand turned face up here came from the
            committed deck{where}. Your own cards are in the proof only if you showed them. The deck order was
            fixed when the root was made, so moving a card later would break the proof.
          </p>
          <p className="prl-note">
            <strong>It does not prove</strong> that the deck was <em>chosen</em> fairly. The server picks the
            order, so a dishonest one could try many decks and keep a favourable one. Ruling that out needs
            each player to add randomness of their own, which this app does not do. Nor does it prove where
            the button was, because the button is not in the root.
          </p>
          <p className="prl-note">
            <strong>How the check works.</strong> Your browser first checks that the reveal names the same
            Merkle root and the same table and hand shown above. It stops if they differ. Then, for each card,
            it hashes the card, its salt and its deck position. It combines that with six sibling hashes up
            the tree and must arrive at the same root. Last, it checks that the proved cards are the board and
            the hands turned face up.
          </p>
          <p className="prl-note">
            It uses the same check the server used, against the root printed above. So you need not take the
            server&rsquo;s word for the result, or ours.
          </p>
        </div>
      </details>
    </section>
  );
}

/** The two outcomes of an empty reveal that checks out, which mean different things. */
function EmptyReveal({ outcome }: { readonly outcome: DeckProofOutcome }): ReactElement | null {
  if (outcome === 'nothing-to-prove') {
    // The CORRECT result for a hand everybody folded. See the header.
    return (
      <Callout tone="note" title="Nothing became public in this hand, so there is nothing to prove">
        Everybody folded before any card became public. An empty check is the correct result here, not a
        missing one. Folded cards stay sealed, so nobody learns what was folded. The Merkle root above was
        still set before the first action.
      </Callout>
    );
  }
  if (outcome === 'interrupted') {
    return (
      <Callout tone="note" title="Interrupted before its deck was revealed, so its cards cannot be proved">
        This hand closed before it finished, so its cards were never revealed with their proofs. None of them
        can be proved here, including any board cards shown above. The Merkle root above was still set before
        the first action.
      </Callout>
    );
  }
  return null;
}

/** Deck positions as `00`…`51`, so the column of indexes aligns. */
function formatPosition(index: number): string {
  return String(index).padStart(2, '0');
}
