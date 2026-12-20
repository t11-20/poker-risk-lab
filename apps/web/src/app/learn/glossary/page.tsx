/**
 * The glossary, one page so find-in-page sees every term. Lessons and `seeAlso` link to
 * `/learn/glossary#<id>`, so `GlossaryBrowser` starts unfiltered. A filtered-out entry has no element
 * to scroll to.
 */

import { Callout } from '@prl/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';
import { FallbackText } from '@/components/FallbackText.tsx';
import { GlossaryBrowser } from '@/components/GlossaryBrowser.tsx';
import { LEARN_PATH, loadGlossary } from '@/lib/learn-data.ts';

export const metadata: Metadata = {
  title: 'Glossary',
  description:
    'Every term the lessons use, in plain language first and jargon second, with the formula where ' +
    'there is one and links to related terms.',
};

export default async function GlossaryPage(): Promise<ReactElement> {
  const glossary = await loadGlossary();

  return (
    <div className="prl-learn-page">
      <header className="prl-learn-page__head">
        <p className="prl-learn-page__eyebrow">
          <Link className="prl-learn-lesson__back" href={LEARN_PATH}>
            Curriculum
          </Link>
          <span aria-hidden="true"> / </span>
          <span className="prl-label">Reference</span>
        </p>
        <h1 className="prl-display-2">Glossary</h1>
        <p className="prl-learn-page__lead">
          Each term in plain words first, with its formula where there is one.
        </p>
      </header>

      {glossary.source === 'fixture' && glossary.fallbackReason !== null ? (
        <Callout tone="warning" title="These definitions are the bundled copy">
          <FallbackText reason={glossary.fallbackReason} />
        </Callout>
      ) : null}

      <GlossaryBrowser entries={glossary.data.entries} />
    </div>
  );
}
