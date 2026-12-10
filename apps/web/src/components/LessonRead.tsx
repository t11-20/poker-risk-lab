'use client';

/** A completion is the learner's claim (PROD-028). The curriculum supplies any prior claim. */

import { Button, browserAbandonedFocus, Chip, Panel } from '@prl/ui';
import Link from 'next/link';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import {
  LESSON_READ_GUEST_NOTE,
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
}

const IDLE: LessonReadOutcome = { state: 'idle' };
const [guestNotice, tableAction, tableResult] = LESSON_READ_GUEST_NOTE;

/** A fresh object per press, so the send effect can guard on identity and a retry posts again. */
interface Press {
  readonly lessonId: string;
}

/**
 * The stored row's own timestamp, not this browser's clock. Rendered only after a press, so the
 * locale format cannot cause a hydration mismatch. An unparseable stamp renders no `<time>`.
 */
function RecordedAt({ iso }: { readonly iso: string }): ReactElement | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return (
    <>
      {' '}
      Recorded at <time dateTime={iso}>{at.toLocaleString()}</time>.
    </>
  );
}

export function LessonRead(props: LessonReadProps): ReactElement {
  const { lessonId, lessonTitle, completed } = props;
  const [press, setPress] = useState<Press | null>(null);
  const [submitted, setSubmitted] = useState<LessonReadOutcome>(IDLE);
  const outcome: LessonReadOutcome =
    completed && submitted.state !== 'recorded' ? { state: 'recorded', completedAt: null } : submitted;

  const posted = useRef(new Map<string, Press>());
  const buttonRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const restoreFocus = useRef(false);

  /** One controller aborted on unmount. A per-press one would abort the POST on any re-render above. */
  const submissions = useRef<AbortController | null>(null);
  useEffect(() => () => submissions.current?.abort(), []);

  useEffect(() => {
    if (press === null) return;
    if (posted.current.get(press.lessonId) === press) return;

    posted.current.set(press.lessonId, press);
    submissions.current ??= new AbortController();
    const signal = submissions.current.signal;
    setSubmitted({ state: 'pending' });
    void (async () => {
      const next = await submitLessonRead(press.lessonId, signal);
      if (signal.aborted) return;
      restoreFocus.current = shouldFocusLessonReadStatus(next, document.activeElement === buttonRef.current);
      setSubmitted(next);
    })();
  }, [press]);

  const working = outcome.state === 'pending';
  const done = outcome.state === 'recorded';

  useEffect(() => {
    if (!done || !restoreFocus.current) return;
    restoreFocus.current = false;
    // A finished action removes its button. Leave focus alone if the reader has already moved on.
    if (browserAbandonedFocus()) statusRef.current?.focus({ preventScroll: true });
  }, [done]);

  return (
    <Panel
      className="prl-learn-read"
      eyebrow="When you have finished"
      title="Mark this lesson as read"
      headingLevel={2}
    >
      <p className="prl-prose">
        Nothing on this page decides that for you. Opening a lesson is not the same as reading it, so your
        record only counts the lessons you say you have finished. It is counted, never scored: there is no
        percentage complete.
      </p>
      <div className="prl-stack prl-learn-read__actions">
        <p className="prl-btn-row">
          {done ? (
            <Chip glyph="✓" tone="favourable">
              Read
            </Chip>
          ) : (
            // Secondary, so "Next" stays the one primary action at the end of a lesson.
            <Button
              ref={buttonRef}
              variant="secondary"
              className="prl-learn-titled-btn"
              onClick={() => {
                if (!working) setPress({ lessonId });
              }}
              aria-disabled={working ? true : undefined}
              aria-busy={working ? true : undefined}
            >
              {working ? 'Recording…' : `I have finished “${lessonTitle}”`}
            </Button>
          )}
        </p>
        {/* Keep the region mounted so a subsequent result is announced. */}
        <p className="prl-note prl-learn-read__status" role="status" ref={statusRef} tabIndex={-1}>
          {outcome.state === 'anonymous' ? (
            <>
              {guestNotice}
              <Link href="/play">{tableAction}</Link>
              {tableResult}
            </>
          ) : (
            lessonReadNote(outcome)
          )}
          {outcome.state === 'recorded' ? (
            <>
              {outcome.completedAt === null ? null : <RecordedAt iso={outcome.completedAt} />}{' '}
              <Link href={RECORD_PATH}>See your record</Link>.
            </>
          ) : null}
        </p>
      </div>
    </Panel>
  );
}
