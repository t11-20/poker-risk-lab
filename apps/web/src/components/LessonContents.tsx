'use client';

/**
 * The lesson's sticky in-page contents. Tracked with `IntersectionObserver` and no scroll handler
 * (§5.4); `lib/lesson-contents.ts` has the rule and the root that makes it exact. The header band is
 * read from the root's `scroll-padding-block-start` (nav.css, WCAG 2.4.11).
 * Emits no heading.
 */

import { formatIndex } from '@prl/ui';
import { type ReactElement, useEffect, useId, useMemo, useState } from 'react';
import type { OutlineHeading } from '@/lib/learn-curriculum.ts';
import {
  aboveLineRootMargin,
  activeHeading,
  headingActivationLine,
  LESSON_QUIZ_ID,
} from '@/lib/lesson-contents.ts';

export interface LessonContentsProps {
  readonly headings: readonly OutlineHeading[];
  readonly hasQuiz: boolean;
}

/** The computed value is in px. Unparseable falls back to 0, which is slightly early, never broken. */
function headerOffset(): number {
  if (typeof window === 'undefined') return 0;
  const value = window.getComputedStyle(document.documentElement).scrollPaddingBlockStart;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function LessonContents(props: LessonContentsProps): ReactElement | null {
  const { headings, hasQuiz } = props;
  const entries = useMemo(
    () => [
      ...headings.map((heading, position) => ({ ...heading, index: formatIndex(position + 1) })),
      ...(hasQuiz ? [{ id: LESSON_QUIZ_ID, text: 'Quiz', index: null }] : []),
    ],
    [headings, hasQuiz],
  );
  const [activeId, setActiveId] = useState<string | null>(entries[0]?.id ?? null);
  const labelId = useId();
  useEffect(() => {
    if (entries.length === 0 || typeof IntersectionObserver === 'undefined') return undefined;
    const ids = entries.map((entry) => entry.id);
    let observer: IntersectionObserver | null = null;

    // The margin is in px of this viewport, so a resize needs a new observer.
    const observe = (): void => {
      observer?.disconnect();
      const line = headingActivationLine(headerOffset());
      const root = document.documentElement;
      // The observer is only the trigger. Every heading is re-read, so none is judged on a stale top.
      observer = new IntersectionObserver(
        () => {
          const tops = ids.map((id) => document.getElementById(id)?.getBoundingClientRect().top ?? null);
          setActiveId(activeHeading(ids, tops, line));
        },
        { rootMargin: aboveLineRootMargin(root.clientHeight, root.scrollHeight, line) },
      );
      for (const id of ids) {
        const element = document.getElementById(id);
        if (element !== null) observer.observe(element);
      }
    };

    observe();
    window.addEventListener('resize', observe);
    return () => {
      window.removeEventListener('resize', observe);
      observer?.disconnect();
    };
  }, [entries]);

  if (entries.length === 0) return null;

  return (
    <nav className="prl-learn-contents" aria-labelledby={labelId}>
      <span className="prl-label prl-learn-contents__label" id={labelId}>
        On this page
      </span>
      <ol className="prl-learn-contents__list">
        {entries.map((entry) => (
          <li
            className={entry.index === null ? 'prl-learn-contents__quiz' : 'prl-learn-contents__item'}
            key={entry.id}
          >
            <a
              className="prl-learn-contents__link"
              href={`#${entry.id}`}
              aria-current={activeId === entry.id ? 'true' : undefined}
            >
              {entry.index === null ? null : (
                <span className="prl-index prl-learn-contents__index" aria-hidden="true">
                  {entry.index}
                </span>
              )}
              <span className="prl-learn-contents__text">{entry.text}</span>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
