/**
 * The 404 page. It answers a real 404 only because no `loading.tsx` sits above it. A Suspense
 * boundary sends a 200 shell before the page decides, and its skeleton never clears without
 * JavaScript. `app-shell-streaming.test.ts` refuses a route-level `loading.tsx`. A slow route should
 * put its own `<Suspense>` below its existence check. A `notFound()` thrown inside a page still
 * answers 404 with an empty HTML body in Next 16 (`app-render.js`, errorRecovery), so dynamic pages
 * render `NotFoundBody` instead.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';
import { SuitMark } from '@/components/SuitMark.tsx';
import { NAV_DESTINATIONS, RECORD_DESTINATION } from '@/lib/nav.ts';
import '@/styles/page.css';

const DEFAULT_TITLE = 'Page not found';
export const metadata: Metadata = {
  title: DEFAULT_TITLE,
};

interface NotFoundBodyProps {
  readonly title?: string;
  readonly back?: { readonly href: string; readonly crumb: string; readonly label: string };
}

/** Rendered by dynamic pages so a missing id still ships a real heading and nav. */
export function NotFoundBody({ title = DEFAULT_TITLE, back }: NotFoundBodyProps = {}): ReactElement {
  return (
    <div className="prl-container">
      <header className="prl-page-head">
        {back === undefined ? (
          <p className="prl-label prl-label--strong">404</p>
        ) : (
          <p className="prl-eyebrow">
            <Link className="prl-crumb" href={back.href}>
              {back.crumb}
            </Link>
          </p>
        )}
        <h1 className="prl-display-2 prl-page-head__title">{title}</h1>
        <p className="prl-page-head__standfirst">
          There is nothing at this address. It may have moved, or the link may have been mistyped. These are
          the app's main sections. The documents, and how the numbers are checked, are linked at the foot of
          this page.
        </p>
      </header>

      <p className="prl-btn-row">
        {back === undefined ? null : (
          <Link className="prl-btn prl-btn--primary prl-btn--md" href={back.href}>
            {back.label}
          </Link>
        )}
        <Link
          className={`prl-btn prl-btn--${back === undefined ? 'primary' : 'secondary'} prl-btn--md`}
          href="/"
        >
          Go to the home page
        </Link>
      </p>

      <nav aria-label="All sections">
        <ul className="prl-notfound__list">
          {NAV_DESTINATIONS.map((destination) => (
            <li className="prl-notfound__item" key={destination.href}>
              <Link className="prl-notfound__link" href={destination.href}>
                <SuitMark area={destination.area ?? null} />
                <span>{destination.label}</span>
              </Link>
              <span className="prl-notfound__summary">{destination.summary}</span>
            </li>
          ))}
          {/* After the five and unmarked, at the column's edge: a blank slot indented it under Review. */}
          <li className="prl-notfound__item">
            <Link className="prl-notfound__link" href={RECORD_DESTINATION.href}>
              <span>{RECORD_DESTINATION.label}</span>
            </Link>
            <span className="prl-notfound__summary">{RECORD_DESTINATION.summary}</span>
          </li>
        </ul>
      </nav>
    </div>
  );
}

export default function NotFound(): ReactElement {
  return <NotFoundBody />;
}
