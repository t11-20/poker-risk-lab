/**
 * The lessons index, numbered in reading order so the numbers are the route "Next" takes
 * (`test/learn-index-reading-order.test.ts`). Nothing is locked and nothing is scored: no progress
 * bar, no "3 of 17", no streak.
 */

import { lessonsInReadingOrder } from '@prl/content';
import { Callout, Chip, formatIndex, Panel, pluralise } from '@prl/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';
import { FallbackText } from '@/components/FallbackText.tsx';
import { Onboarding } from '@/components/Onboarding.tsx';
import { SuitMark } from '@/components/SuitMark.tsx';
import {
  asDifficulty,
  buildCurriculum,
  type CurriculumEntry,
  DIFFICULTY_GLYPHS,
  DIFFICULTY_LABELS,
  readerCompletionKnown,
  startHereNote,
} from '@/lib/learn-curriculum.ts';
import { GLOSSARY_PATH, lessonHref, loadLessonList, READABLE_LESSON_IDS } from '@/lib/learn-data.ts';
import { readerCallOptions } from '@/lib/server-session.ts';

export const metadata: Metadata = {
  title: 'Learn',
  description:
    'Numbered lessons on probability, outs, pot odds, expected value, bet sizing, ' +
    'ranges, variance and bankroll. Every figure is computed, never stored.',
};

/** A word and a shape, so it never depends on a colour. */
function DifficultyChip({ difficulty }: { readonly difficulty: string }): ReactElement {
  const known = asDifficulty(difficulty);
  if (known === null) return <Chip>{difficulty}</Chip>;
  return <Chip glyph={DIFFICULTY_GLYPHS[known]}>{DIFFICULTY_LABELS[known]}</Chip>;
}

/** One link per row, named by the number and title, so a list of links reads as the route. */
function EntryRow({ entry }: { readonly entry: CurriculumEntry }): ReactElement {
  const { summary } = entry;
  // `=== true`, because `null` means nobody asked.
  const read = entry.completed === true;
  return (
    <li className="prl-learn-entry">
      <span className="prl-index prl-learn-entry__index" aria-hidden="true">
        {formatIndex(entry.position)}
      </span>
      <div className="prl-learn-entry__body">
        <h3 className="prl-learn-entry__title">
          <Link className="prl-learn-entry__link" href={lessonHref(summary.id)}>
            <span className="prl-visually-hidden">{`Lesson ${entry.position}: `}</span>
            {summary.title}
            {read ? <span className="prl-visually-hidden">, read</span> : null}
          </Link>
        </h3>
        <p className="prl-learn-entry__meta">
          <span>{`${summary.estimatedMinutes} min`}</span>
          {read ? (
            <span className="prl-learn-entry__read" aria-hidden="true">
              ✓ read
            </span>
          ) : null}
        </p>
        <p className="prl-learn-entry__summary">{summary.summary}</p>
        {entry.readable ? null : (
          <p className="prl-learn-entry__pending">
            This lesson's text is not in the bundled copy, so it opens only once the content service answers.
          </p>
        )}
      </div>
    </li>
  );
}

export default async function LearnPage(): Promise<ReactElement> {
  const reader = await readerCallOptions();
  const lessons = await loadLessonList();
  const curriculum = buildCurriculum(lessons.data.lessons, {
    // Fixture coverage, so only for a fixture list. With a live list it flagged nine working lessons.
    ...(lessons.source === 'fixture' ? { readableIds: READABLE_LESSON_IDS } : {}),
    bundledOrder: lessonsInReadingOrder().map((lesson) => lesson.id),
    completionKnown: readerCompletionKnown(lessons.source, reader.cookie),
  });
  const start = curriculum.startHere;
  const everyHasQuiz =
    curriculum.entries.length > 0 && curriculum.entries.every(({ summary }) => summary.quizId !== undefined);

  return (
    <div className="prl-learn-page">
      <header className="prl-learn-page__head">
        <span className="prl-label prl-learn-page__eyebrow">
          <SuitMark area="learn" />
          Learn
        </span>
        <h1 className="prl-display-2">Lessons</h1>
        {start === null ? (
          <Panel className="prl-learn-start" title="Every lesson is marked read">
            <p>
              There is nothing left in the index to suggest. The Scenario Lab is where the same maths gets
              applied to spots you can change one input at a time.
            </p>
          </Panel>
        ) : (
          <Panel
            className="prl-learn-start"
            title={`${curriculum.completionKnown ? 'Read next' : 'Start with'}: ${start.summary.title}`}
            actions={<DifficultyChip difficulty={start.summary.difficulty} />}
          >
            {/* Unknown, the second lead below says this page cannot know what you have read. */}
            {curriculum.completionKnown ? (
              <>
                {/* Lesson 01's own row is in the list below, so its summary would print twice. */}
                {start.position > 1 ? (
                  <p className="prl-learn-start__summary">{start.summary.summary}</p>
                ) : null}
                <p className="prl-note">{startHereNote(start)}</p>
              </>
            ) : null}
            <Link
              className="prl-btn prl-btn--primary prl-btn--md"
              data-tour={start.position === 1 ? 'learn' : undefined}
              href={lessonHref(start.summary.id)}
            >
              {`Read lesson ${formatIndex(start.position)}`}
            </Link>
          </Panel>
        )}
        <p className="prl-learn-page__lead">
          Seventeen lessons, in order. Every lesson is open.
          {everyHasQuiz ? ' Each ends with a quiz.' : null}
        </p>
        {curriculum.completionKnown ? null : (
          // Said once in the lead, rather than hedged on seventeen rows.
          <p className="prl-learn-page__lead">
            This page is the same for everyone, so it does not know which lessons you have already finished.
            With a guest session, lessons you mark as read count on <Link href="/record">your record</Link>.
          </p>
        )}
      </header>

      {lessons.source === 'fixture' && lessons.fallbackReason !== null ? (
        <Callout tone="warning" title="This index is not live">
          <FallbackText reason={lessons.fallbackReason} />
        </Callout>
      ) : null}

      {curriculum.groups.map((group) => (
        <section className="prl-learn-group" key={group.key}>
          <header className="prl-learn-group__head">
            <h2 className="prl-learn-group__title">{group.label}</h2>
            <p className="prl-learn-group__meta">
              {`${pluralise(group.entries.length, 'lesson')} · ${pluralise(group.minutes, 'minute')}`}
            </p>
          </header>
          <ul className="prl-learn-group__entries">
            {group.entries.map((entry) => (
              <EntryRow entry={entry} key={entry.summary.id} />
            ))}
          </ul>
        </section>
      ))}

      <Onboarding />

      <Panel className="prl-learn-glossary-cta" title="The glossary">
        <p>A hundred and two terms in plain words.</p>
        <Link className="prl-btn prl-btn--secondary prl-btn--md" href={GLOSSARY_PATH}>
          Open the glossary
        </Link>
      </Panel>
    </div>
  );
}
