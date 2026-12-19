'use client';

/**
 * A notice, not a check: it asks nothing, records only that it was closed, and opens after hydration
 * so a reader without scripts gets the page and the footer's sentence. Modal the way `MobileNav` is.
 */

import { type ReactElement, useCallback, useEffect, useId, useRef, useState } from 'react';
import { inertBackgroundOf, tabbableWithin } from '@/lib/dialog-focus.ts';
import { NOTICE_CLOSED_KEY } from '@/lib/entry-notice.ts';
import { ADULT_NOTICE } from '@/lib/legal-config.ts';
import { readStorage, writeStorage } from '@/lib/session-sitting.ts';

/** The attribute `globals.css` uses to lock scrolling while the notice is open. */
const NOTICE_OPEN_ATTRIBUTE = 'data-notice-open';

export function EntryNotice(): ReactElement | null {
  const titleId = useId();
  const bodyId = useId();
  const noticeRef = useRef<HTMLDivElement | null>(null);
  const carryOnRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setOpen(readStorage('sessionStorage', NOTICE_CLOSED_KEY) !== '1');
  }, []);

  // A refused write still closes the notice for this page view.
  const close = useCallback((): void => {
    writeStorage('sessionStorage', NOTICE_CLOSED_KEY, '1');
    setOpen(false);
  }, []);

  useEffect(() => {
    const notice = noticeRef.current;
    const carryOn = carryOnRef.current;
    if (!open || notice === null || carryOn === null) return;
    const root = document.documentElement;
    root.setAttribute(NOTICE_OPEN_ATTRIBUTE, 'true');
    // Focus first, `inert` second, because Chrome blurs a focused element when it becomes inert.
    carryOn.focus();
    const background = inertBackgroundOf(notice).filter((element) => !element.inert);
    for (const element of background) element.inert = true;
    const onFocusIn = (event: FocusEvent): void => {
      if (event.target instanceof Node && notice.contains(event.target)) return;
      carryOn.focus();
    };
    // On the document, so Escape still closes it when a click has left focus on the body.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const stops = tabbableWithin(notice);
      const first = stops[0];
      const last = stops.at(-1);
      if (first === undefined || last === undefined) return;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !notice.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !notice.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onKeyDown);
      for (const element of background) element.inert = false;
      root.removeAttribute(NOTICE_OPEN_ATTRIBUTE);
    };
  }, [open, close]);

  if (!open) return null;

  return (
    <div
      aria-describedby={bodyId}
      aria-labelledby={titleId}
      aria-modal="true"
      className="prl-entry-notice"
      ref={noticeRef}
      role="dialog"
    >
      <div className="prl-entry-notice__inner">
        <h2 className="prl-entry-notice__title" id={titleId}>
          Read this first
        </h2>
        <div className="prl-entry-notice__body" id={bodyId}>
          <p>
            Poker Risk Lab is a play-money learning tool. There is no real money in it, nothing to buy and
            nothing to win.
          </p>
          <p>{ADULT_NOTICE}</p>
          <p>Carry on closes this notice and says nothing about you. Leave opens a blank page.</p>
        </div>
        <div className="prl-entry-notice__actions">
          <button className="prl-entry-notice__action" onClick={close} ref={carryOnRef} type="button">
            Carry on
          </button>
          <a className="prl-entry-notice__action" href="about:blank" rel="noreferrer">
            Leave
          </a>
        </div>
      </div>
    </div>
  );
}
