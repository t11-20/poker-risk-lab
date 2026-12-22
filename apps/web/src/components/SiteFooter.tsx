/**
 * The footer. Documents live here, not in `NAV_DESTINATIONS`, whose five entries are a learning order.
 * Every navigation landmark needs a distinct name (`landmark-unique`).
 * Units copy is the footer's own because `UNITS_EXPLANATION` comes from a client module.
 * "Where the numbers come from" claims only that nothing is looked up (honesty-claims.test.ts).
 * That stays true only while the bundled fallback is labelled on the page that shows it.
 */

import Link from 'next/link';
import type { ReactElement } from 'react';
import { CHECKS_PATH } from '@/lib/checks.ts';
import { ADULT_NOTICE } from '@/lib/legal-config.ts';
import { DOCUMENT_DESTINATIONS, NAV_DESTINATIONS, RECORD_DESTINATION } from '@/lib/nav.ts';
import { RECORD_PATH } from '@/lib/record-data.ts';
import { SessionDuration } from './SessionDuration.tsx';

/** A fixed id, not `useId()`, so the name G3 of the screen-reader certification quotes is greppable. */
const FOOTER_HEADING_ID = 'prl-footer-heading';

export function SiteFooter(): ReactElement {
  return (
    <footer aria-labelledby={FOOTER_HEADING_ID} className="prl-footer" role="contentinfo">
      <div className="prl-container prl-footer__inner">
        {/* A nested heading does not name a landmark (Chrome 151), hence `aria-labelledby`. */}
        {/* The explicit role satisfies Biome's `useAriaPropsSupportedByRole` without a suppression. */}
        <h2 className="prl-visually-hidden" id={FOOTER_HEADING_ID}>
          About Poker Risk Lab
        </h2>

        <div className="prl-footer__statement">
          <p className="prl-footer__heading prl-label">What this is</p>
          <p className="prl-footer__prose">
            An educational tool for studying probability, expected value, risk and variance in No-Limit
            Hold’em. It is <strong>not a gambling product</strong>: there is no real money in it, nothing to
            buy, nothing to win and no way to cash anything out.
          </p>
          <p className="prl-footer__prose">{ADULT_NOTICE}</p>
          <p className="prl-footer__prose">
            Chips are <strong>units</strong> — free practice counters with no monetary value, which you can{' '}
            {/* The claim needs this link. Plain, because `prl-footer__link` is an inline-flex box. */}
            <Link href={RECORD_PATH}>reset to the starting amount whenever you like</Link>. Nothing here is a
            recommendation, and no figure is presented as the one correct play.
          </p>
        </div>

        <div className="prl-footer__statement">
          <p className="prl-footer__heading prl-label">Where the numbers come from</p>
          <p className="prl-footer__prose">
            Every number is worked out from the cards, never looked up.{' '}
            <Link href={CHECKS_PATH}>How the numbers are checked</Link> says how, and when you see a stored
            copy instead.
          </p>
        </div>

        <nav aria-label="Documents and record" className="prl-footer__map">
          <ul className="prl-footer__list">
            {[...DOCUMENT_DESTINATIONS, RECORD_DESTINATION].map((destination) => (
              <li className="prl-footer__item" key={destination.href}>
                <Link className="prl-footer__link" href={destination.href}>
                  <span className="prl-footer__link-label">{destination.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        {/* Without scripts the phone menu cannot open, and the bar hides its links there. */}
        <noscript>
          <nav aria-label="Sections">
            <ul className="prl-footer__list">
              {NAV_DESTINATIONS.map((destination) => (
                <li className="prl-footer__item" key={destination.href}>
                  <a className="prl-footer__link" href={destination.href}>
                    <span className="prl-footer__link-label">{destination.label}</span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </noscript>

        <SessionDuration />
      </div>
    </footer>
  );
}
