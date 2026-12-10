/**
 * The evidence behind the home page's figures (see `lib/checks.ts`), as a `<dl>` of claim and test. The
 * lookup claim is stated once, in its row: read `SiteFooter.tsx`'s header on its scope first.
 */

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { BreakableText } from '@/components/BreakableText.tsx';
import { PROOF } from '@/lib/checks.ts';
import '@/styles/page.css';
import '@/styles/checks.css';

export const metadata: Metadata = {
  title: 'How the numbers are checked',
  description:
    'The tests behind every figure in Poker Risk Lab: every seven-card hand enumerated, hand ordering ' +
    'checked against an independent evaluator, and every teaching claim re-checked on each build.',
};

export default function ChecksPage(): ReactElement {
  return (
    <div className="prl-container prl-checks-page">
      <header className="prl-page-head">
        <h1 className="prl-display-2 prl-page-head__title">How the numbers are checked</h1>
        <p className="prl-page-head__standfirst">
          An educational tool that teaches a wrong number is worse than no tool at all, so this is the part of
          the product with the most work in it. Each claim below names the test or document that backs it, and
          every test runs before a release.
        </p>
      </header>

      <dl className="prl-checks">
        {PROOF.map((entry) => (
          <div className="prl-checks__row" key={entry.claim}>
            <dt className="prl-checks__claim">{entry.claim}</dt>
            <dd className="prl-checks__detail">
              {entry.detail}
              <code className="prl-checks__command">
                <BreakableText>{entry.check}</BreakableText>
              </code>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
