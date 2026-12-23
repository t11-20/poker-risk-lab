/** The nine kinds of poker hand, strongest first, each with five cards. No state, so a lesson ships no JS. */

import { HAND_RANKINGS } from '@prl/contracts';
import type { ReactElement } from 'react';
import { parseCardText } from '../cards.ts';
import { PlayingCard } from './PlayingCard.tsx';

export interface HandRankingListProps {
  /** The category the reader holds now. Its row is marked in words, not only by colour. */
  readonly current?: number | null;
  /** False while the chart is folded away, so its 45 images are not fetched. */
  readonly drawCards?: boolean;
}

export function HandRankingList({ current = null, drawCards = true }: HandRankingListProps): ReactElement {
  return (
    <div className="prl-hand-rankings">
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
                {drawCards
                  ? row.example.map((text) => (
                      <PlayingCard key={text} card={parseCardText(text) ?? -1} size="sm" lazy />
                    ))
                  : null}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
