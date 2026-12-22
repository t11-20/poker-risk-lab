/** The nine kinds of poker hand, strongest first, each drawn with five cards. */

import { type ReactElement, useState } from 'react';
import { parseCardText } from '../cards.ts';
import { cx } from '../cx.ts';
import { HAND_RANKINGS } from '../hand-rankings.ts';
import { PlayingCard } from './PlayingCard.tsx';

export interface HandRankingsProps {
  /** The category the reader holds now. Its row is marked in words, not only by colour. */
  readonly current?: number | null;
  readonly className?: string;
}

export function HandRankings({ current = null, className }: HandRankingsProps): ReactElement {
  // A closed `details` still fetches its images, so the 45 cards are drawn on the first opening.
  const [opened, setOpened] = useState(false);
  return (
    <details
      className={cx('prl-disclose', 'prl-hand-rankings', className)}
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="prl-disclose__summary">What beats what</summary>
      <p className="prl-hand-rankings__order">Strongest first.</p>
      <ol className="prl-hand-rankings__list">
        {HAND_RANKINGS.map((row, index) => {
          const held = row.category === current;
          return (
            <li key={row.name} className="prl-hand-rankings__row" data-held={held ? 'true' : undefined}>
              <span className="prl-hand-rankings__text">
                {/* Written out, because in two columns the order could be read across or down. */}
                <strong>{`${index + 1}. ${row.name}`}</strong>
                {held ? <span className="prl-hand-rankings__held">Your hand now</span> : null}
                <span>{row.meaning}</span>
              </span>
              {/* The words beside it already say what the cards show. */}
              <span className="prl-hand-rankings__cards" aria-hidden="true">
                {opened
                  ? row.example.map((text) => (
                      <PlayingCard key={text} card={parseCardText(text) ?? -1} size="sm" />
                    ))
                  : null}
              </span>
            </li>
          );
        })}
      </ol>
    </details>
  );
}
