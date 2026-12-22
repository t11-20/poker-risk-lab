'use client';

/**
 * Shown between hands once the reader has won every bot's last unit. Bots are never topped up, so the
 * server refuses any further deal there and the only way on is a new table or match. The button sits
 * the reader and deals, like "Deal me in".
 */

import { Button, Callout, formatUnits } from '@prl/ui';
import Link from 'next/link';
import type { ReactElement } from 'react';
import type { TableOver } from '@/lib/deal-next.ts';
import { LEGENDS_PATH } from '@/lib/legend-links.ts';
import { BOT_TABLE_REQUEST } from '@/lib/table-rooms.ts';
import { LEGEND_MATCH_STARTING_STACK } from '@/lib/use-live-table.ts';

export interface TableOverNoticeProps {
  readonly over: TableOver | null;
  readonly inLegendMatch: boolean;
  /** False while a table is being set up, so a second press cannot open another. */
  readonly ready: boolean;
  /** A new match on a Legends page, a new bot table on `/play`. */
  readonly onStartFresh: () => void;
}

export function wonSentence(over: Extract<TableOver, { kind: 'won' }>, inLegendMatch: boolean): string {
  if (inLegendMatch) {
    const opponent = over.opponents[0] ?? 'Your opponent';
    return (
      `${opponent} is out of units, so the match is over. A new match starts you both with ` +
      `${formatUnits(LEGEND_MATCH_STARTING_STACK)}.`
    );
  }
  return (
    'Every bot is out of units, so no more hands can be dealt here. A fresh table starts everyone at ' +
    `${formatUnits(BOT_TABLE_REQUEST.startingStack)}.`
  );
}

export function TableOverNotice({
  over,
  inLegendMatch,
  ready,
  onStartFresh,
}: TableOverNoticeProps): ReactElement {
  const won = over !== null && over.kind === 'won';
  const title = inLegendMatch ? 'You won the match' : 'You won the table';
  return (
    <>
      {/*
        Mounted empty, because a region that arrives with its text is missed. Only the title, so the
        button coming and going cannot announce it twice.
      */}
      <p aria-live="polite" className="prl-visually-hidden" role="status">
        {won ? title : ''}
      </p>
      {won ? (
        <Callout tone="note" title={title}>
          <p>{wonSentence(over, inLegendMatch)}</p>
          <p className="prl-btn-row">
            {ready ? (
              <Button variant="primary" onClick={onStartFresh}>
                {inLegendMatch ? 'Start a new match' : 'Start a fresh table'}
              </Button>
            ) : null}
            {inLegendMatch ? (
              <Link className="prl-btn prl-btn--secondary prl-btn--md" href={LEGENDS_PATH}>
                Choose another opponent
              </Link>
            ) : null}
          </p>
        </Callout>
      ) : null}
    </>
  );
}
