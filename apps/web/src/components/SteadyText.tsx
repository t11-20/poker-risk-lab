/**
 * Text that may change to one of `alternatives` while something below it holds focus. Every
 * alternative is laid out in the same cell, hidden, so the box is already as tall as the tallest.
 */

import type { ReactElement } from 'react';

export function SteadyText({
  text,
  alternatives,
}: {
  readonly text: string;
  readonly alternatives: readonly string[];
}): ReactElement {
  return (
    <span className="prl-play__steady">
      <span>{text}</span>
      {alternatives
        .filter((other) => other !== text)
        .map((other) => (
          <span aria-hidden="true" key={other}>
            {other}
          </span>
        ))}
    </span>
  );
}
