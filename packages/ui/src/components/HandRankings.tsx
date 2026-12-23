/** The hand ranking chart folded behind a summary, for the table. */

import { type ReactElement, useState } from 'react';
import { cx } from '../cx.ts';
import { HandRankingList } from './HandRankingList.tsx';

export interface HandRankingsProps {
  /** The category the reader holds now. */
  readonly current?: number | null;
  readonly className?: string;
}

export function HandRankings({ current = null, className }: HandRankingsProps): ReactElement {
  // A closed `details` still fetches its images, so the 45 cards are drawn on the first opening.
  const [opened, setOpened] = useState(false);
  return (
    <details
      className={cx('prl-disclose', className)}
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="prl-disclose__summary">What beats what</summary>
      <HandRankingList current={current} drawCards={opened} />
    </details>
  );
}
