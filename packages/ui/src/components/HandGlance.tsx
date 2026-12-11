/**
 * The reader's own cards and the board, small, passed to `ActionBar` as its `context`. On a phone the
 * follow scroll takes the plate and board off screen while sizing (390x844, plate at -174..46).
 * Inside the bar, not above it, because at 360x640 the price strip would push the number field under the
 * sticky row. One `role="img"` name with the cards `aria-hidden`, so a reader passes one image, not seven.
 * The clock and the latest action ride above the cards for the same reason: the same scroll put the
 * plate's clock at -227..-143 and the street line under the header at 390x844.
 */

import type { ReactElement } from 'react';
import { handAndBoardName } from '../cards.ts';
import { cx } from '../cx.ts';
import { withKeys } from '../keys.ts';
import { PlayingCard } from './PlayingCard.tsx';
import { type TurnClock, TurnTimer } from './TurnTimer.tsx';

export interface HandGlanceProps {
  readonly hole: readonly number[];
  readonly board: readonly number[];
  /** The reader's own clock. Null or absent draws no ring. */
  readonly clock?: TurnClock | null;
  /** One phrase for the latest action, such as "On the river: Calling Station bet 215". */
  readonly latest?: string | null;
  /** The Lab's decision panel has room for visible group labels. */
  readonly labelled?: boolean;
  readonly className?: string;
}

function CardGroup({
  cards,
  kind,
  labelled,
}: {
  readonly cards: readonly number[];
  readonly kind: 'hole' | 'board';
  readonly labelled: boolean;
}): ReactElement {
  const boardClass = kind === 'board' ? 'prl-hand-glance__board' : undefined;
  const faces = withKeys(cards, kind).map((entry) => (
    <PlayingCard key={entry.key} card={entry.value} size="sm" />
  ));
  return labelled ? (
    <span className={cx('prl-hand-glance__group', boardClass)} aria-hidden="true">
      <span className="prl-label">{kind === 'hole' ? 'Your cards' : 'Community cards'}</span>
      <span className="prl-hand-glance__cards">{faces}</span>
    </span>
  ) : (
    <span className={cx('prl-hand-glance__cards', boardClass)} aria-hidden="true">
      {faces}
    </span>
  );
}

export function HandGlance({
  hole,
  board,
  clock = null,
  latest = null,
  labelled = false,
  className,
}: HandGlanceProps): ReactElement {
  return (
    <span className={cx('prl-hand-glance', className)}>
      {clock === null && latest === null ? null : (
        // Hidden from the tree because both are already in it: the plate's timer and the street line.
        <span className="prl-hand-glance__now" aria-hidden="true">
          {clock === null ? null : <TurnTimer clock={clock} />}
          {latest === null ? null : <span className="prl-hand-glance__latest">{latest}</span>}
        </span>
      )}
      <span className="prl-hand-glance__hand" role="img" aria-label={handAndBoardName(hole, board)}>
        <CardGroup cards={hole} kind="hole" labelled={labelled} />
        {board.length === 0 ? null : <CardGroup cards={board} kind="board" labelled={labelled} />}
      </span>
    </span>
  );
}
