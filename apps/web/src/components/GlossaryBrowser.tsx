'use client';

/**
 * The glossary, filterable, with every entry addressable as `/learn/glossary#<id>`. Filters start
 * empty so an arriving fragment always has a target. A `seeAlso` is a button, not a fragment link,
 * because a filtered-out target is not rendered. It clears the filters and focuses the target's
 * `tabIndex={-1}` heading.
 */

import type { GlossaryEntry } from '@prl/contracts';
import { TOPICS } from '@prl/contracts';
import { Button, Chip, FormulaExpression, pluralise, SelectWithValue } from '@prl/ui';
import { type ReactElement, useMemo, useRef, useState } from 'react';
import { glossaryLead, glossaryRest } from '@/lib/glossary-lead.ts';
import { topicLabel } from '@/lib/learn-curriculum.ts';

export interface GlossaryBrowserProps {
  readonly entries: readonly GlossaryEntry[];
}

const INDEX_ID = 'glossary-index';

function initialOf(term: string): string {
  const first = term.trim().charAt(0).toUpperCase();
  return /[A-Z]/.test(first) ? first : '#';
}

interface LetterGroup {
  readonly letter: string;
  readonly entries: readonly GlossaryEntry[];
}

function groupByLetter(entries: readonly GlossaryEntry[]): readonly LetterGroup[] {
  const buckets = new Map<string, GlossaryEntry[]>();
  for (const entry of entries) {
    const letter = initialOf(entry.term);
    const bucket = buckets.get(letter);
    if (bucket === undefined) buckets.set(letter, [entry]);
    else bucket.push(entry);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([letter, group]) => ({
      letter,
      entries: [...group].sort((a, b) => a.term.localeCompare(b.term)),
    }));
}

export function searchGlossary(
  entries: readonly GlossaryEntry[],
  query: string,
): { readonly named: readonly GlossaryEntry[]; readonly mentioned: readonly GlossaryEntry[] } {
  const needle = query.trim().toLowerCase();
  if (needle === '') return { named: [], mentioned: entries };

  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const wordStart = new RegExp(`(?:^|[^\\p{L}\\p{N}\\p{M}_])${escaped}`, 'iu');
  const named: { entry: GlossaryEntry; rank: number }[] = [];
  const mentioned: GlossaryEntry[] = [];

  for (const entry of entries) {
    // A merged entry's old id is still a name a reader may search for.
    const names = [entry.term, ...(entry.aliases ?? []).map((alias) => alias.replaceAll('-', ' '))].map(
      (name) => name.toLowerCase(),
    );
    const prose = [entry.short, entry.definition]
      .filter((part): part is string => typeof part === 'string')
      .join(' ');
    if (names.includes(needle)) named.push({ entry, rank: 0 });
    else if (names.some((name) => name.startsWith(needle))) named.push({ entry, rank: 1 });
    else if (names.some((name) => wordStart.test(name))) named.push({ entry, rank: 2 });
    else if (wordStart.test(prose)) mentioned.push(entry);
  }
  named.sort((a, b) => a.rank - b.rank || a.entry.term.localeCompare(b.entry.term));
  return { named: named.map(({ entry }) => entry), mentioned };
}

export function GlossaryBrowser(props: GlossaryBrowserProps): ReactElement {
  const { entries } = props;
  const [query, setQuery] = useState('');
  const [topic, setTopic] = useState('');
  const headings = useRef(new Map<string, HTMLHeadingElement>());
  const search = useRef<HTMLInputElement>(null);

  const byId = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);

  const topicsPresent = useMemo(() => {
    const present = new Set<string>();
    for (const entry of entries) for (const value of entry.topics) present.add(value);
    const ordered = TOPICS.filter((value) => present.has(value));
    const extra = [...present].filter((value) => !(TOPICS as readonly string[]).includes(value));
    return [...ordered, ...extra.sort()];
  }, [entries]);

  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery !== '';
  const { named, mentioned } = useMemo(
    () =>
      searchGlossary(
        entries.filter((entry) => topic === '' || entry.topics.some((value) => value === topic)),
        query,
      ),
    [entries, query, topic],
  );
  const groups = useMemo(() => (isSearching ? [] : groupByLetter(mentioned)), [isSearching, mentioned]);
  const resultCount = named.length + mentioned.length;
  const resultGroups = groups.map((group) => ({
    id: `glossary-letter-${group.letter}`,
    label: group.letter,
    entries: group.entries,
  }));
  if (isSearching && mentioned.length > 0) {
    resultGroups.push({
      id: 'glossary-mentioned',
      label: 'Also mentioned in these definitions',
      entries: [...mentioned].sort((a, b) => a.term.localeCompare(b.term)),
    });
  }
  if (named.length > 0) {
    resultGroups.unshift({
      id: 'glossary-matches',
      label: `Terms matching “${trimmedQuery}”`,
      entries: named,
    });
  }

  const jumpTo = (id: string): void => {
    setQuery('');
    setTopic('');
    // A filtered-out heading mounts once React commits the updates above, before this microtask.
    queueMicrotask(() => headings.current.get(id)?.focus());
  };

  // The button unmounts with the empty state it sits in, so focus goes to the search, not to `<body>`.
  const clearFilters = (): void => {
    setQuery('');
    setTopic('');
    queueMicrotask(() => search.current?.focus());
  };

  return (
    <div className="prl-learn-glossary">
      <div className="prl-learn-glossary__controls">
        <div className="prl-field">
          <label className="prl-field__label" htmlFor="glossary-search">
            Search the glossary
          </label>
          <input
            className="prl-input"
            id="glossary-search"
            ref={search}
            type="search"
            value={query}
            placeholder="equity, alpha, SPR…"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="prl-field">
          <label className="prl-field__label" htmlFor="glossary-topic">
            Filter by topic
          </label>
          <SelectWithValue
            id="glossary-topic"
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
          >
            <option value="">Every topic</option>
            {topicsPresent.map((value) => (
              <option key={value} value={value}>
                {topicLabel(value)}
              </option>
            ))}
          </SelectWithValue>
        </div>
      </div>

      <p className="prl-note" aria-live="polite">
        {resultCount === entries.length
          ? `${pluralise(entries.length, 'term')}, ${pluralise(topicsPresent.length, 'topic')}.`
          : `${pluralise(resultCount, 'term')} of ${entries.length} shown.`}
      </p>

      {resultCount === 0 ? (
        <div className="prl-empty">
          <p>
            Nothing matches that. The glossary covers the vocabulary the lessons use, so a term from somewhere
            else may genuinely not be here.
          </p>
          <Button variant="secondary" onClick={clearFilters}>
            Clear search and topic
          </Button>
        </div>
      ) : (
        <>
          {groups.length === 0 ? null : (
            <nav
              className="prl-learn-glossary__jump"
              aria-label="Jump to a letter"
              id={INDEX_ID}
              tabIndex={-1}
            >
              {groups.map((group) => (
                <a
                  className="prl-learn-glossary__jump-link"
                  href={`#glossary-letter-${group.letter}`}
                  key={group.letter}
                >
                  {group.letter}
                </a>
              ))}
            </nav>
          )}

          {resultGroups.map((group) => (
            <section className="prl-learn-glossary__group" key={group.id}>
              <div className="prl-learn-glossary__group-head">
                <h2 className="prl-learn-glossary__letter" id={group.id}>
                  {group.label}
                </h2>
                {isSearching ? null : (
                  <a
                    className="prl-learn-glossary__to-index"
                    href={`#${INDEX_ID}`}
                    aria-label="Back to the A–Z index"
                  >
                    A–Z
                  </a>
                )}
              </div>
              {/* Not a `<dl>`, because `dt` forbids headings and heading navigation is how readers move. */}
              <div className="prl-learn-glossary__entries">
                {group.entries.map((entry) => (
                  <article className="prl-learn-glossary__entry" id={entry.id} key={entry.id}>
                    {(entry.aliases ?? []).map((alias) => (
                      <span className="prl-learn-glossary__alias" id={alias} key={alias} />
                    ))}
                    <h3
                      className="prl-learn-glossary__term"
                      tabIndex={-1}
                      ref={(node) => {
                        if (node === null) headings.current.delete(entry.id);
                        else headings.current.set(entry.id, node);
                      }}
                    >
                      {entry.term}
                    </h3>
                    <p className="prl-learn-glossary__definition">
                      <strong>{glossaryLead(entry)}</strong>
                      {glossaryRest(entry) === null ? null : ` ${glossaryRest(entry)}`}
                    </p>
                    {entry.formula === undefined ? null : (
                      <FormulaExpression className="prl-learn-glossary__formula" expression={entry.formula} />
                    )}
                    <p className="prl-learn-glossary__topics">
                      {entry.topics.map((value) => (
                        <Chip key={value}>{topicLabel(value)}</Chip>
                      ))}
                    </p>
                    {entry.seeAlso === undefined || entry.seeAlso.length === 0 ? null : (
                      <p className="prl-learn-glossary__related">
                        <span className="prl-label">See also</span>
                        <span className="prl-learn-glossary__related-list">
                          {entry.seeAlso.map((id) => {
                            const related = byId.get(id);
                            if (related === undefined) return null;
                            return (
                              <button
                                className="prl-learn-glossary__related-btn"
                                key={id}
                                type="button"
                                onClick={() => jumpTo(id)}
                              >
                                {related.term}
                              </button>
                            );
                          })}
                        </span>
                      </p>
                    )}
                  </article>
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
