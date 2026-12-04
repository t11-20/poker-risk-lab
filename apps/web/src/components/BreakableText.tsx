'use client';

import { useMediaQuery } from '@prl/ui';
import type { ReactNode } from 'react';

import { breakEnds } from '../lib/break-ends.ts';

const COMPACT_QUERY = '(width < 22.5em)';
const PHONE_QUERY = '(width < 24em)';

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
  const needsBreaks = useMediaQuery(breakOnPhone ? PHONE_QUERY : COMPACT_QUERY);
  if (!needsBreaks) return children;

  const ends = breakEnds(children);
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
