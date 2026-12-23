/**
 * `/record`: what to do next, what is worth another look, the learner's own progress, the units reset
 * the footer promises, and account deletion.
 * Not on `/learn` and not in the main navigation, because a progress count beside the syllabus is the
 * shape `docs/PRODUCT-GUARDRAILS.md` rules out. Counted, never scored: no percentage, rank or streak.
 * A per-reader render, so it is never prerendered or cached.
 */

import { Callout, Metric, Panel, pluralise } from '@prl/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';
import { UnitsReset } from '@/components/UnitsReset.tsx';
import { LEARN_PATH } from '@/lib/learn-data.ts';
import {
  loadRecord,
  RECORD_EXPLANATIONS,
  RECORD_FIGURES,
  RECORD_LABELS,
  type RecordFigureName,
} from '@/lib/record-data.ts';
import {
  type RecordEntry,
  type RecordUpNext,
  recordAnotherLook,
  recordLists,
  recordUpNext,
} from '@/lib/record-links.ts';
import { readerCallOptions } from '@/lib/server-session.ts';
import { AccountDeletion } from './DeleteAccount.tsx';
import { FreshOnReturn } from './FreshOnReturn.tsx';
import { GuestRecordReach } from './GuestRecordReach.tsx';
import { WorthAnotherLook } from './WorthAnotherLook.tsx';
import '../../styles/page.css';

export const metadata: Metadata = {
  title: 'Your record',
  description:
    'What you have read, tried, answered and played. Nothing here is scored. You can reset your units ' +
    'or delete your account.',
};

/** `unitsNetLifetime` is the only signed figure, so only it is formatted as units. */
function formatOf(figure: RecordFigureName): 'number' | 'units' {
  return figure === 'unitsNetLifetime' ? 'units' : 'number';
}

/** A list, not a comma-joined run, because the titles contain commas. */
function RecordList({
  entries,
  empty,
}: {
  readonly entries: readonly RecordEntry[];
  readonly empty: string;
}): ReactElement {
  if (entries.length === 0) return <>{empty}</>;
  return (
    <ul className="prl-record__list">
      {entries.map((entry) => (
        <li key={`${entry.href ?? ''}|${entry.label}`}>
          {entry.href === null ? entry.label : <Link href={entry.href}>{entry.label}</Link>}
        </li>
      ))}
    </ul>
  );
}

function UpNextPanel({ next }: { readonly next: RecordUpNext }): ReactElement {
  const steps = [
    { kind: 'Lesson', entry: next.lesson },
    { kind: 'Scenario', entry: next.scenario },
  ].flatMap(({ kind, entry }) =>
    entry === null || entry.href === null ? [] : [{ href: entry.href, label: `${kind}: ${entry.label}` }],
  );
  return (
    <Panel title="Up next" headingLevel={2}>
      {steps.length === 0 ? (
        <p>
          You have read every lesson. <Link href="/play">Play a hand</Link> or{' '}
          <Link href="/review">replay one</Link>.
        </p>
      ) : (
        <ul className="prl-record__next">
          {steps.map((step) => (
            <li key={step.href}>
              <Link href={step.href}>{step.label}</Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Shown in every state. */
function ResetPanel({ signedOut }: { readonly signedOut: boolean }): ReactElement {
  return (
    <section className="prl-stack" id="reset-units">
      <h3>Reset your units</h3>
      <p className="prl-prose">
        Units are free practice counters with no value of any kind: they cannot be bought, transferred,
        redeemed or cashed out. Resetting them puts your balance back to the starting amount and puts every
        seat you currently hold back to its table’s starting stack. It costs nothing, it is not recorded as
        anything, and you may do it as often as you like.
      </p>
      <p className="prl-prose">
        It does not erase anything. The hands you have played stay in your history, and the net figure on this
        page is a sum over those hands rather than a balance — so it does not move either. A reset that
        quietly rewrote a finished table’s numbers would be editing the record instead of clearing the board.
      </p>
      {signedOut ? (
        <p className="prl-btn-row">
          <Link className="prl-btn prl-btn--secondary" href="/play">
            Open a table
          </Link>
        </p>
      ) : (
        <UnitsReset />
      )}
    </section>
  );
}

export default async function RecordPage(): Promise<ReactElement> {
  const record = await loadRecord(await readerCallOptions());
  const lists = record.state === 'ready' ? recordLists(record.progress) : null;

  return (
    <div className="prl-container prl-record">
      <FreshOnReturn renderId={crypto.randomUUID()} />
      <header className="prl-page-head">
        <p className="prl-label">Your record</p>
        <h1 className="prl-page-head__title prl-display-2">What you have actually done</h1>
        {/* A fact, not a design choice. `prl` has no column a score could be stored in. */}
        <p className="prl-page-head__standfirst">Nothing here is scored.</p>
      </header>

      {record.state === 'signedOut' ? (
        <div className="prl-empty">
          <h2>This browser has no record yet</h2>
          <p>
            Open a table to start a guest session, with no email or password. Everything you do after that is
            counted here.
          </p>
          <div className="prl-btn-row">
            <Link className="prl-btn prl-btn--primary" href="/play">
              Open a table
            </Link>
            <Link className="prl-btn prl-btn--secondary" href={LEARN_PATH}>
              Start reading
            </Link>
          </div>
        </div>
      ) : null}

      {record.state === 'unavailable' ? (
        <Callout tone="warning" title="Your record could not be fetched">
          {/* Its own paragraph, because a transport or status reason ends without a full stop. */}
          <p>{record.reason}</p>
          <p>Your counts are hidden until the record loads, because zeroes would be wrong.</p>
        </Callout>
      ) : null}

      {record.state === 'ready' ? <UpNextPanel next={recordUpNext(record.progress)} /> : null}

      {record.state === 'ready' ? <WorthAnotherLook look={recordAnotherLook(record.progress)} /> : null}

      {record.state === 'ready' ? (
        <Panel title="What you have covered" headingLevel={2}>
          <div className="prl-metric-row prl-record__figures">
            {RECORD_FIGURES.map((name) => (
              <Metric
                key={name}
                label={RECORD_LABELS[name]}
                value={
                  name === 'lessonsCompleted'
                    ? record.progress.lessonsCompleted.length
                    : name === 'scenariosAttempted'
                      ? record.progress.scenariosAttempted.length
                      : record.progress[name]
                }
                format={formatOf(name)}
                size="md"
                note={RECORD_EXPLANATIONS[name]}
              />
            ))}
          </div>

          {record.progress.handsPlayed > 0 ? (
            <p className="prl-btn-row">
              <Link className="prl-btn prl-btn--secondary prl-btn--sm" href="/review">
                Replay your hands
              </Link>
            </p>
          ) : null}

          {lists === null ? null : (
            <dl className="prl-stat__pair prl-record__lists">
              <dt className="prl-label">Topics touched</dt>
              <dd>
                <RecordList
                  entries={lists.topics}
                  empty="None yet — a topic appears here once you finish a lesson or try a scenario in it."
                />
              </dd>
              <dt className="prl-label">Lessons finished</dt>
              <dd>
                <RecordList entries={lists.lessons} empty="None yet." />
              </dd>
              <dt className="prl-label">Scenarios tried</dt>
              <dd>
                <RecordList entries={lists.scenarios} empty="None yet." />
              </dd>
            </dl>
          )}

          <p className="prl-note">
            {`A topic counts once you have finished a lesson or tried a scenario in it. ${pluralise(record.progress.topicsTouched.length, 'topic')} so far.`}
          </p>
        </Panel>
      ) : null}

      <section className="prl-record__data">
        <h2>Your data</h2>
        <GuestRecordReach />
        <ResetPanel signedOut={record.state === 'signedOut'} />
        {/*
          Last, below the reset, so a reader looking for one does not hit the other. Rendered
          unconditionally and kept in this slot, so its receipt survives the refresh after deletion.
        */}
        <AccountDeletion deletable={record.state !== 'signedOut'} />
      </section>

      <p className="prl-page-nav">
        <Link href={LEARN_PATH}>Back to the lessons</Link>
        <Link href="/play">Open a table</Link>
        <Link href="/review">Your hand history</Link>
      </p>
    </div>
  );
}
