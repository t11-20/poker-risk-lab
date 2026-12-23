'use client';

/**
 * The units reset, always available and never penalised (`docs/PRODUCT-GUARDRAILS.md` §1). A client
 * component, because the CSRF token lives in the browser and must not be forwarded into a server POST
 * (`lib/server-session.ts`). No confirmation dialog, because there is nothing to lose.
 */

import { API_PATHS, type ResetUnitsResponse } from '@prl/contracts';
import { Button, Callout, formatUnits } from '@prl/ui';
import Link from 'next/link';
import { type ReactElement, useState } from 'react';
import { SteadyText } from '@/components/SteadyText.tsx';
import { apiSend, failedWrite, fetchSession, safeFetch } from '@/lib/api.ts';

export type ResetState =
  | { readonly state: 'idle' }
  | { readonly state: 'working' }
  | { readonly state: 'done'; readonly units: number }
  | { readonly state: 'failed'; readonly message: string };

/** At the table, `outOfUnits` says whether the reader is still out. Without it, `/record`'s panel. */
export interface TableReset {
  readonly outOfUnits: boolean;
  /** At a Legends match, where being out of units ends the match. Hidden while one is being set up. */
  readonly match?: { readonly ready: boolean; readonly onStartNew: () => void };
}

const OUT_TITLE = 'You are out of units';
const LOST_TITLE = 'You lost the match';
const AFTER_TITLE = 'Practice units';

export function UnitsReset({ table }: { readonly table?: TableReset }): ReactElement | null {
  const [reset, setReset] = useState<ResetState>({ state: 'idle' });

  const run = (): void => {
    if (reset.state === 'working') return;
    setReset({ state: 'working' });
    void (async () => {
      const session = await fetchSession();
      const token = session.ok ? session.data.csrfToken : null;
      if (token === null) {
        setReset({
          state: 'failed',
          // The CSRF token could not be fetched. The learner can act on "reload", not on "token".
          message: 'Nothing changed. Reload the page and try again.',
        });
        return;
      }
      // An empty object, because Fastify refuses a POST with a `content-type` and no body.
      const result = await safeFetch<ResetUnitsResponse>(() =>
        apiSend<ResetUnitsResponse>('POST', API_PATHS.unitsReset(), {}, { csrfToken: token }),
      );
      setReset(
        result.ok
          ? { state: 'done', units: result.data.units }
          : {
              state: 'failed',
              message: failedWrite(
                result.error,
                'Nothing was changed.',
                'No answer came back, so your units may or may not be reset. Reload the page to check.',
              ),
            },
      );
    })();
  };

  return <UnitsResetView table={table} reset={reset} onReset={run} />;
}

export function UnitsResetView({
  table,
  reset,
  onReset,
}: {
  readonly table: TableReset | undefined;
  readonly reset: ResetState;
  readonly onReset: () => void;
}): ReactElement | null {
  // The socket can clear the bust before the HTTP receipt arrives. Keep the button and its focus.
  if (table?.outOfUnits === false && reset.state === 'idle') return null;
  const match = table?.outOfUnits === true ? table.match : undefined;
  const lost = match !== undefined;
  const outTitle = table?.match === undefined ? OUT_TITLE : LOST_TITLE;

  const controls = (
    <div className="prl-stack">
      <p className="prl-btn-row">
        {/* `aria-disabled` with the guard in `run`, not `disabled`, which blurs the focused button to <body>. */}
        <Button
          variant="secondary"
          onClick={onReset}
          aria-disabled={reset.state === 'working' ? true : undefined}
          aria-busy={reset.state === 'working' ? true : undefined}
        >
          {reset.state === 'working' ? 'Resetting…' : 'Reset my units to the starting amount'}
        </Button>
        {/* Secondary like the reset, so starting again is never pushed harder than stopping. */}
        {match?.ready === true ? (
          <Button variant="secondary" onClick={match.onStartNew}>
            Start a new match
          </Button>
        ) : null}
      </p>
      {/* Mounted empty from the first render. Screen readers miss a region that mounts with its text. */}
      <p className="prl-note" role="status">
        {reset.state === 'done'
          ? // `formatUnits`, so this reads "1,000 units" like the footer and the header badge.
            table === undefined
            ? `Done. You are back to ${formatUnits(reset.units)}. Your hand history and counts are unchanged.`
            : `Done. You are back to ${formatUnits(reset.units)}.`
          : reset.state === 'failed'
            ? reset.message
            : ''}
      </p>
      {table === undefined && reset.state === 'done' ? (
        <p className="prl-btn-row">
          <Link className="prl-btn prl-btn--secondary prl-btn--sm" href="/play">
            Back to your table
          </Link>
        </p>
      ) : null}
    </div>
  );

  if (table === undefined) return controls;
  // Both titles hold their height, so the restack's swap cannot move the focused button.
  return (
    <Callout
      tone={table.outOfUnits && !lost ? 'warning' : 'note'}
      title={
        <SteadyText text={table.outOfUnits ? outTitle : AFTER_TITLE} alternatives={[outTitle, AFTER_TITLE]} />
      }
    >
      {controls}
    </Callout>
  );
}
