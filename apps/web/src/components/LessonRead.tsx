'use client';

/** A completion is the learner's claim (PROD-028). The curriculum supplies any prior claim. */

import { Button, browserAbandonedFocus } from '@prl/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactElement, type RefObject, useEffect, useRef, useState } from 'react';
import {
  goesOnAfterReading,
  LESSON_READ_CONFIRMATION,
  type LessonReadOutcome,
  lessonReadNote,
  shouldFocusLessonReadStatus,
  submitLessonRead,
} from '@/lib/lesson-reads.ts';
import { RECORD_PATH } from '@/lib/record-data.ts';

export interface LessonReadProps {
  readonly lessonId: string;
  readonly lessonTitle: string;
  readonly completed: boolean;
  /** Where the lesson goes on to. `null` when this page cannot open the next one. */
  readonly next: { readonly href: string; readonly title: string } | null;
}

const IDLE: LessonReadOutcome = { state: 'idle' };

/** A fresh object per press, so the send effect can guard on identity and a retry posts again. */
interface Press {
  readonly lessonId: string;
}

/** The guide's "Show me" opens a page as a link does, from a button. */
const WAYS_OUT = 'a[href], .prl-tour__show';

/**
 * Set once the reader follows a link or goes Back. The lesson stays mounted until the page they chose is
 * ready, so its unmounting comes too late to tell.
 */
function useChoseAnotherWay(): RefObject<boolean> {
  const chose = useRef(false);
  useEffect(() => {
    const note = (event: Event): void => {
      if (event.type === 'popstate' || (event.target instanceof Element && event.target.closest(WAYS_OUT))) {
        chose.current = true;
      }
    };
    document.addEventListener('click', note, true);
    window.addEventListener('popstate', note);
    return () => {
      document.removeEventListener('click', note, true);
      window.removeEventListener('popstate', note);
    };
  }, []);
  return chose;
}

export function LessonRead(props: LessonReadProps): ReactElement {
  const { lessonId, lessonTitle, completed, next } = props;
  const router = useRouter();
  const [press, setPress] = useState<Press | null>(null);
  const [submitted, setSubmitted] = useState<LessonReadOutcome>(IDLE);
  const outcome: LessonReadOutcome =
    completed && submitted.state !== 'recorded' ? { state: 'recorded', completedAt: null } : submitted;

  const posted = useRef(new Map<string, Press>());
  const buttonRef = useRef<HTMLButtonElement>(null);
  const nextLinkRef = useRef<HTMLAnchorElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const restoreFocus = useRef(false);

  /** One controller aborted on unmount. A per-press one would abort the POST on any re-render above. */
  const submissions = useRef<AbortController | null>(null);
  useEffect(() => () => submissions.current?.abort(), []);

  const choseAnotherWay = useChoseAnotherWay();

  useEffect(() => {
    if (press === null) return;
    if (posted.current.get(press.lessonId) === press) return;

    posted.current.set(press.lessonId, press);
    choseAnotherWay.current = false;
    submissions.current ??= new AbortController();
    const signal = submissions.current.signal;
    setSubmitted({ state: 'pending' });
    void (async () => {
      const answer = await submitLessonRead(press.lessonId, signal);
      if (signal.aborted) return;
      restoreFocus.current = shouldFocusLessonReadStatus(
        answer,
        document.activeElement === buttonRef.current,
      );
      setSubmitted(answer);
      if (answer.state !== 'recorded') return;
      const goesOn = goesOnAfterReading(answer, choseAnotherWay.current);
      // Drops the router's stored pages first, or Back would show Learn and this lesson still unread.
      router.refresh();
      // Pressing the link, not `router.push`, so a slow lesson gets the same loading message as any link.
      if (goesOn) nextLinkRef.current?.click();
    })();
  }, [press, router, choseAnotherWay]);

  const working = outcome.state === 'pending';
  const done = outcome.state === 'recorded';

  useEffect(() => {
    if (!done || !restoreFocus.current) return;
    restoreFocus.current = false;
    // A finished action removes its button. Leave focus alone if the reader has already moved on.
    if (browserAbandonedFocus()) statusRef.current?.focus({ preventScroll: true });
  }, [done]);

  return (
    <div className="prl-stack prl-learn-read">
      {done && next === null ? null : (
        <div className="prl-btn-row">
          {done ? null : (
            <Button
              ref={buttonRef}
              variant="primary"
              className="prl-learn-titled-btn"
              onClick={() => {
                if (!working) setPress({ lessonId });
              }}
              aria-disabled={working ? true : undefined}
              aria-busy={working ? true : undefined}
            >
              {working ? 'Recording…' : next === null ? 'Mark as read' : 'Mark as read and continue'}
              {working ? null : (
                <span className="prl-visually-hidden">{`: ${next === null ? lessonTitle : next.title}`}</span>
              )}
            </Button>
          )}
          {/* A plain link while the lesson is unread, because it goes on without marking anything. */}
          {next === null ? null : (
            <Link
              ref={nextLinkRef}
              className={
                done ? 'prl-btn prl-btn--primary prl-btn--md prl-learn-titled-btn' : 'prl-learn-read__skip'
              }
              href={next.href}
            >
              {`Next: ${next.title}`}
            </Link>
          )}
        </div>
      )}
      {/* Keep the region mounted so a subsequent result is announced. */}
      <p className="prl-note prl-learn-read__status" role="status" ref={statusRef} tabIndex={-1}>
        {done ? (
          <>
            {LESSON_READ_CONFIRMATION} <Link href={RECORD_PATH}>See your record</Link>.
          </>
        ) : (
          lessonReadNote(outcome)
        )}
      </p>
    </div>
  );
}
