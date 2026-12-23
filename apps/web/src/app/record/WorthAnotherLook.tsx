/**
 * The answers and choices nothing has matched yet, under "Up next" (ADR 0016). No count, no caution
 * colour, and no panel at all when there is nothing in it, because "all clear" would read as a pass.
 */

import { Panel } from '@prl/ui';
import Link from 'next/link';
import type { ReactElement } from 'react';
import type { RecordAnotherLook, RecordEntry } from '@/lib/record-links.ts';

const LAB_WHY =
  'Your choice was not the one the analysis leaned towards. ' + 'That is one reading, not the only answer.';

function LookGroup({
  heading,
  why,
  entries,
}: {
  readonly heading: string;
  readonly why: string;
  readonly entries: readonly RecordEntry[];
}): ReactElement | null {
  if (entries.length === 0) return null;
  return (
    <div className="prl-record__look">
      <h3>{heading}</h3>
      <p className="prl-record__why">{why}</p>
      <ul className="prl-record__next">
        {entries.map(({ href, label }) => (
          <li key={href ?? label}>{href === null ? label : <Link href={href}>{label}</Link>}</li>
        ))}
      </ul>
    </div>
  );
}

export function WorthAnotherLook({ look }: { readonly look: RecordAnotherLook }): ReactElement | null {
  if (look.quizQuestions.length === 0 && look.scenarios.length === 0) return null;
  return (
    <Panel title="Worth another look" headingLevel={2}>
      <LookGroup
        heading="Quiz questions"
        why="Your answer did not match the lesson’s."
        entries={look.quizQuestions}
      />
      <LookGroup heading="Lab spots" why={LAB_WHY} entries={look.scenarios} />
      <p className="prl-note">
        Each leaves this list once your answer matches.{look.more ? ' More appear as these leave.' : null}
      </p>
    </Panel>
  );
}
