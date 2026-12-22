/**
 * The home page. The "not a gambling product" line sits in the hero at full size, never only at the
 * bottom. No testimonials, logos, activity counters or streaks. Nothing on it needs client code, so the
 * page reads, and its hand can be played, with scripting off.
 */

import { lessonsInReadingOrder } from '@prl/content';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';
import { HomeSpot } from '@/components/HomeSpot.tsx';
import { CHECKS_PATH } from '@/lib/checks.ts';
import { homeSpot } from '@/lib/home-spot.ts';
import { firstLesson } from '@/lib/learn-curriculum.ts';
import { LEARN_PATH, lessonHref } from '@/lib/learn-data.ts';
import { RECORD_PATH } from '@/lib/record-data.ts';
import '@/styles/home.css';

export const metadata: Metadata = {
  // `absolute`, so the layout's `%s — Poker Risk Lab` template does not produce the name twice.
  title: { absolute: 'Poker Risk Lab — a decision laboratory for poker' },
  description:
    'Play no-limit hold’em with free practice units. Each choice shows its odds and what it is worth. ' +
    'No real money, and nothing is looked up.',
};

/** The first lesson, not the index, whose first lesson button sat at y=1682 at 360x640. */
const FOUNDATIONS = firstLesson(lessonsInReadingOrder());
const FOUNDATIONS_HREF = FOUNDATIONS === null ? LEARN_PATH : lessonHref(FOUNDATIONS.id);

export default function HomePage(): ReactElement {
  const spot = homeSpot();
  return (
    <>
      <section aria-labelledby="home-title" className="prl-home__hero prl-container">
        <div className="prl-home__pitch">
          <h1 className="prl-home__title" id="home-title">
            Every bet has a price. Learn to read it.
          </h1>

          <p className="prl-home__lede">
            Play poker with free practice units, and see what each choice is worth.
          </p>

          <div className="prl-home__actions">
            {/* A link styled as a button, because `Button` in @prl/ui has no `href` on purpose. */}
            <Link className="prl-btn prl-btn--primary prl-btn--lg" href={FOUNDATIONS_HREF}>
              New to poker? Start here
            </Link>
            <Link className="prl-btn prl-btn--secondary prl-btn--lg" href="/play">
              I know the rules
            </Link>
          </div>

          <p className="prl-home__guardrail">
            <strong>Not a gambling product.</strong> There is no real money in this app. Chips are{' '}
            <strong>units</strong>: free practice counters with no monetary value, which cannot be bought,
            sold, transferred or cashed out, and which you can{' '}
            <Link href={RECORD_PATH}>reset to the starting amount at any time</Link>. Nothing here is a
            recommendation, and no figure is presented as the one correct play.
          </p>
        </div>

        <HomeSpot spot={spot} />
      </section>

      <p className="prl-home__checks prl-container">
        <Link href={CHECKS_PATH}>Every number is worked out from the cards.</Link>
      </p>
    </>
  );
}
