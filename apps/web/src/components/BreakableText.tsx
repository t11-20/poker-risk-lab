'use client';

import { type ReactNode, useSyncExternalStore } from 'react';

function mediaQuery(query: string) {
  return {
    subscribe(onChange: () => void) {
      const media = window.matchMedia(query);
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    },
    matches: () => window.matchMedia(query).matches,
  };
}

const compact = mediaQuery('(width < 22.5em)');
const phone = mediaQuery('(width < 24em)');
const serverMatches = () => false;

interface BreakableTextProps {
  readonly children: string;
  readonly breakOnPhone?: boolean;
  readonly breakAtEnd?: boolean;
}

/** Discretionary breaks can change intact wraps, so add them only when the layout needs them. */
export function BreakableText({
  children,
  breakOnPhone = false,
  breakAtEnd = false,
}: BreakableTextProps): ReactNode {
  const { subscribe, matches } = breakOnPhone ? phone : compact;
  const needsBreaks = useSyncExternalStore(subscribe, matches, serverMatches);
  if (!needsBreaks) return children;

  const ends = Array.from(
    children.matchAll(/[/._:?&=@-](?=[\p{L}\p{N}/._:?&=@-])/gu),
    (mark) => mark.index + 1,
  );
  // A nearly full line may take an emergency break inside the token to fit the following space.
  if (breakAtEnd) ends.push(children.length);

  const parts: ReactNode[] = [];
  let start = 0;
  for (const end of ends) {
    parts.push(
      children.slice(start, end),
      <span aria-hidden="true" key={end}>
        <wbr />
      </span>,
    );
    start = end;
  }
  parts.push(children.slice(start));
  return parts;
}
