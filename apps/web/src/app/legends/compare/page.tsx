/**
 * `/legends/compare`, one spot handed to several styles. One shared analysis shows the situation is
 * identical across columns. The takeaway names the disagreement and never picks a winner. Each weight
 * is sampled, so the interval is printed with its arithmetic. When the columns share a row each one
 * carries its profile's disclaimers in full. When they wrap, a summary above them prints the universal
 * one once and each column points to it, as `/legends` does (ADR 0011).
 */

import type {
  CompareProfilesResponse,
  LegendDifficulty,
  LegendProfileCardDto,
  Scenario,
} from '@prl/contracts';
import {
  Button,
  Callout,
  CardRow,
  Chip,
  CoachPanel,
  Formula,
  formatChips,
  formatPercent,
  formatProbability,
  formatSpread,
  formatUnits,
  NOT_A_PROBABILITY,
  parseCardText,
  withKeys,
} from '@prl/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { cache, Fragment, type ReactElement } from 'react';
import {
  ActionDistribution,
  ActionShareBar,
  ActionSwatch,
  repeatedVerbs,
  SHARE_DECIMALS,
} from '@/components/ActionDistribution.tsx';
import { ArchetypeName } from '@/components/ArchetypeName.tsx';
import { CompareChoiceLimit } from '@/components/CompareChoiceLimit.tsx';
import { Detail } from '@/components/Detail.tsx';
import { DifficultyPicker } from '@/components/DifficultyPicker.tsx';
import { LegendSigil } from '@/components/LegendSigil.tsx';
import { ProfileDisclaimers } from '@/components/ProfileDisclaimers.tsx';
import type { WeightedActionShare } from '@/lib/action-distribution.ts';
import {
  decideScenarioComparison,
  parseCompareTarget,
  SCENARIO_UNAVAILABLE_SENTENCES,
  scenarioCaveats,
} from '@/lib/compare-scenario.ts';
import {
  compareSummaryRows,
  type SampledLead,
  type StyleHabit,
  sampledLead,
  styleHabit,
} from '@/lib/compare-summary.ts';
import { COMPARE_SCENARIO_PARAM } from '@/lib/lab-compare-link.ts';
import {
  LEGENDS_BACK,
  LEGENDS_COMPARE_PATH,
  LEGENDS_HAND_REVIEW_PATH,
  LEGENDS_PATH,
  MATCH_DIFFICULTY_PARAM,
  MAX_COMPARE_PROFILES,
  MIN_COMPARE_PROFILES,
  parseCompareSelection,
  parseDifficulty,
  profileHref,
  type SearchParams,
  selectionNotices,
} from '@/lib/legend-links.ts';
import {
  COMPARE_SITUATION,
  type CompareSituation,
  DEFAULT_COMPARE_PROFILE_IDS,
  type LegendData,
  loadLegendProfiles,
  loadProfileComparison,
  requestComparison,
} from '@/lib/legends-data.ts';
import { NotFoundBody } from '../../not-found.tsx';

const SCENARIO_NOT_FOUND = 'Scenario not found';
const compareMetadata: Metadata = {
  title: 'One spot, several styles',
  description:
    'The same decision handed to several opponent styles, with one shared analysis and a column ' +
    'per modelled style showing how often it chose each action.',
};

const loadProfilesOnce = cache(loadLegendProfiles);

// The title and body share the same comparison, including a 404 from the service.
const compareScenarioOnce = cache((id: string, difficulty: LegendDifficulty, ...profileIds: string[]) =>
  decideScenarioComparison(id, (scenarioId) => requestComparison({ scenarioId }, profileIds, difficulty)),
);

function selectProfiles(query: SearchParams, profiles: Awaited<ReturnType<typeof loadLegendProfiles>>) {
  const selection = parseCompareSelection(
    query['profiles'],
    profiles.data.profiles.map((profile) => profile.id),
  );
  const profileIds = selection.ids.length === 0 ? DEFAULT_COMPARE_PROFILE_IDS : selection.ids;
  return { selection, profileIds };
}

interface ComparePageProps {
  readonly searchParams: Promise<SearchParams>;
}

export async function generateMetadata({ searchParams }: ComparePageProps): Promise<Metadata> {
  const query = await searchParams;
  const target = parseCompareTarget(query[COMPARE_SCENARIO_PARAM]);
  if (target.kind === 'sample') return compareMetadata;
  if (target.kind === 'missing') return { title: SCENARIO_NOT_FOUND };
  const { profileIds } = selectProfiles(query, await loadProfilesOnce());
  const difficulty = parseDifficulty(query[MATCH_DIFFICULTY_PARAM]);
  const outcome = await compareScenarioOnce(target.scenario.id, difficulty, ...profileIds);
  return outcome.state === 'missing' ? { title: SCENARIO_NOT_FOUND } : compareMetadata;
}

/** The 95% normal-approximation multiplier, a convention rather than a measurement. */
const Z_95 = 1.96;

const PICKER_HEADING_ID = 'change-comparison';
const COLUMNS_HEADING_ID = 'what-each-style-does';

const PICKER_NOTE_ID = 'compare-choice-note';
const FRAMING_ID = 'what-these-profiles-are';

/** The widest a 95% interval on a sampled proportion gets, which is at p = 0.5. */
function worstCaseHalfWidthPoints(trials: number): number {
  if (!Number.isFinite(trials) || trials <= 0) return Number.NaN;
  return Z_95 * Math.sqrt(0.25 / trials) * 100;
}

const listFormat = new Intl.ListFormat('en-GB', { type: 'conjunction' });

function leadTag(lead: SampledLead, trials: number): string {
  const sample = `in these ${formatChips(trials)} trials`;
  if (lead.kind === 'tied') return `tied with ${listFormat.format(lead.others)} ${sample}`;
  return lead.kind === 'close' ? `most often ${sample}` : 'most likely';
}

function leadSummary(lead: SampledLead, action: string, trials: number): string {
  const sample = `in these ${formatChips(trials)} trials`;
  if (lead.kind === 'tied') return `Tied ${sample}: ${listFormat.format([action, ...lead.others])}`;
  return lead.kind === 'close' ? `Most often ${sample}: ${action}` : `Most likely: ${action}`;
}

function capitalise(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function cards(text: string): readonly number[] {
  const parsed: number[] = [];
  for (const part of text.trim().split(/\s+/)) {
    // Two-character groups with no separator, e.g. "AhJh", are the wire's hole-card spelling.
    const chunks = part.length > 2 && part.length % 2 === 0 ? (part.match(/.{2}/g) ?? []) : [part];
    for (const chunk of chunks) {
      const card = parseCardText(chunk);
      if (card !== null) parsed.push(card);
    }
  }
  return parsed;
}

interface Shown {
  readonly comparison: CompareProfilesResponse | null;
  readonly spot: CompareSituation | null;
  readonly live: boolean;
  readonly sampleReason: string | null;
  /** A requested scenario that was not compared. The sample is never shown in its place. */
  readonly unavailable: string | null;
}

export default async function ComparePage({ searchParams }: ComparePageProps): Promise<ReactElement> {
  const query = await searchParams;
  // Before any fetch, so an id this build can prove is not a scenario costs nothing.
  const target = parseCompareTarget(query[COMPARE_SCENARIO_PARAM]);
  if (target.kind === 'missing') return <NotFoundBody title={SCENARIO_NOT_FOUND} back={LEGENDS_BACK} />;
  const difficulty = parseDifficulty(query[MATCH_DIFFICULTY_PARAM]);
  // The profile list first, because it decides which requested ids are real.
  const profiles = await loadProfilesOnce();
  const { selection, profileIds } = selectProfiles(query, profiles);
  const nameOf = (id: string): string =>
    profiles.data.profiles.find((profile) => profile.id === id)?.disclosure.archetypeName ?? id;
  let shown: Shown;
  if (target.kind === 'sample') {
    const comparison: LegendData<CompareProfilesResponse> = await loadProfileComparison({
      profileIds,
      difficulty,
      situation: COMPARE_SITUATION,
    });
    shown = {
      comparison: comparison.data,
      spot: COMPARE_SITUATION,
      live: comparison.source === 'api',
      sampleReason: comparison.fallbackReason,
      unavailable: null,
    };
  } else {
    const decided = await compareScenarioOnce(target.scenario.id, difficulty, ...profileIds);
    if (decided.state === 'missing') return <NotFoundBody title={SCENARIO_NOT_FOUND} back={LEGENDS_BACK} />;
    shown =
      decided.state === 'live'
        ? {
            comparison: decided.comparison,
            spot: decided.spot,
            live: true,
            sampleReason: null,
            unavailable: null,
          }
        : {
            comparison: null,
            spot: null,
            live: false,
            sampleReason: null,
            unavailable: SCENARIO_UNAVAILABLE_SENTENCES[decided.cause],
          };
  }
  const notices = selectionNotices(selection, profileIds, nameOf, shown.live);
  const carried =
    target.kind === 'scenario' ? [{ name: COMPARE_SCENARIO_PARAM, value: target.scenario.id }] : [];

  return (
    <div className="prl-legend-page">
      <div className="prl-legend-head">
        <p className="prl-eyebrow">
          <Link className="prl-crumb" href={LEGENDS_PATH}>
            AI Legends
          </Link>
        </p>
        <h1 className="prl-legend-head__title prl-display-2">One spot, several styles</h1>
        <p className="prl-legend-head__standfirst">
          The same cards, pot and price, given to each style in turn.
        </p>
        <div className="prl-legend-head__meta">
          <Chip>{`Setting: ${difficulty}`}</Chip>
        </div>
        <nav aria-label="Legends navigation" className="prl-legend-nav">
          {/* Plain anchors, so fragment navigation scrolls and moves focus. */}
          {shown.comparison === null || shown.spot === null ? null : (
            <a href={`#${COLUMNS_HEADING_ID}`}>What each style does</a>
          )}
          <a href={`#${PICKER_HEADING_ID}`}>Change the styles</a>
          <Link href={LEGENDS_PATH}>All profiles</Link>
          <Link href={LEGENDS_HAND_REVIEW_PATH}>A finished hand, reviewed</Link>
        </nav>
      </div>

      {notices.length === 0 ? null : (
        <Callout tone="warning" title="Not exactly the styles you picked">
          {notices.map((notice) => (
            <p key={notice}>{notice}</p>
          ))}
        </Callout>
      )}

      {shown.sampleReason === null ? null : (
        <Callout tone="warning" title="This comparison is a bundled sample spot">
          <p>{shown.sampleReason}</p>
        </Callout>
      )}

      {shown.unavailable === null || target.kind !== 'scenario' ? null : (
        <Callout tone="warning" title="This scenario could not be compared now">
          <p>{shown.unavailable}</p>
          <p>
            <Link href={`/lab/${encodeURIComponent(target.scenario.id)}`}>
              {`Back to ${target.scenario.title}`}
            </Link>
          </p>
        </Callout>
      )}

      {shown.comparison === null || shown.spot === null ? null : (
        <ComparisonBody
          comparison={shown.comparison}
          difficulty={difficulty}
          profiles={profiles.data.profiles}
          scenario={target.kind === 'scenario' ? target.scenario : null}
          spot={shown.spot}
          universalDisclaimer={profiles.data.universalDisclaimer}
        />
      )}

      <section className="prl-legend-section">
        {/* `tabIndex={-1}` so the link at the top moves focus here as well as scroll. */}
        <h2 id={PICKER_HEADING_ID} tabIndex={-1}>
          Change the comparison
        </h2>
        {/* Named, because this page has two `form` landmarks. */}
        <form
          action={LEGENDS_COMPARE_PATH}
          aria-label="Choose which styles to compare"
          className="prl-legend-difficulty"
          method="get"
        >
          <input name="difficulty" type="hidden" value={difficulty} />
          {carried.map((field) => (
            <input key={field.name} name={field.name} type="hidden" value={field.value} />
          ))}
          <fieldset aria-describedby={PICKER_NOTE_ID}>
            <legend className="prl-legend-difficulty__legend prl-label">Styles to put side by side</legend>
            <CompareChoiceLimit className="prl-legend-picker__options" max={MAX_COMPARE_PROFILES}>
              {profiles.data.profiles.map((profile) => (
                <label className="prl-legend-picker__option" key={profile.id}>
                  <input
                    className="prl-choice__control"
                    defaultChecked={profileIds.includes(profile.id)}
                    name="profiles"
                    type="checkbox"
                    value={profile.id}
                  />
                  {profile.disclosure.archetypeName}
                </label>
              ))}
            </CompareChoiceLimit>
          </fieldset>
          <div className="prl-legend-difficulty__actions">
            <Button type="submit" variant="secondary">
              Compare these styles
            </Button>
            <p className="prl-legend-difficulty__note" id={PICKER_NOTE_ID}>
              Pick two to five styles. Your choice is saved in the page address, so you can share it.
            </p>
          </div>
        </form>

        <DifficultyPicker
          action={LEGENDS_COMPARE_PATH}
          difficulties={profiles.data.difficulties}
          hidden={[{ name: 'profiles', value: profileIds.join(',') }, ...carried]}
          legend="How hard the styles play"
          selected={difficulty}
        />
      </section>
    </div>
  );
}

type HabitOf = (
  profileId: string,
  action: string,
  shares: readonly WeightedActionShare[],
) => StyleHabit | null;

function ComparisonBody({
  comparison,
  difficulty,
  profiles,
  scenario,
  spot,
  universalDisclaimer,
}: {
  readonly comparison: CompareProfilesResponse;
  readonly difficulty: LegendDifficulty;
  readonly profiles: readonly LegendProfileCardDto[];
  readonly scenario: Scenario | null;
  readonly spot: CompareSituation;
  readonly universalDisclaimer: string;
}): ReactElement {
  const { entries, trials, takeaway } = comparison;
  const halfWidth = worstCaseHalfWidthPoints(trials);
  const habitOf: HabitOf = (profileId, action, shares) => {
    const own = profiles.find((profile) => profile.id === profileId);
    // A tie has no one action for a habit to explain.
    if (own === undefined || sampledLead(shares, action, halfWidth).kind === 'tied') return null;
    const others = profiles.filter((profile) => profile !== own).map((profile) => profile.traits);
    return styleHabit(own.traits, others, action, spot.street);
  };
  return (
    <>
      <section className="prl-legend-section">
        <h2>The situation</h2>
        {scenario === null ? null : (
          <div className="prl-prose">
            <p>
              {'This is the Lab scenario '}
              <Link href={`/lab/${encodeURIComponent(scenario.id)}`}>{scenario.title}</Link>
              {'.'}
            </p>
            {scenarioCaveats(scenario).map((caveat) => (
              <p key={caveat}>{caveat}</p>
            ))}
          </div>
        )}
        <div className="prl-legend-situation">
          <CardRow cards={cards(spot.heroCards)} label="Your cards" size="md" />
          <CardRow
            cards={cards(spot.board ?? '')}
            emptyText="No community cards yet"
            label="Community cards"
            size="md"
          />
        </div>
        <div className="prl-legend-head__meta">
          <Chip>{capitalise(spot.street)}</Chip>
          <Chip>{`Pot ${formatUnits(spot.pot)}`}</Chip>
          <Chip>{spot.toCall > 0 ? `${formatUnits(spot.toCall)} to call` : 'Nothing to call'}</Chip>
          <Chip>{`Your stack ${formatUnits(spot.heroStack)}`}</Chip>
          <Chip>{`Their stack ${formatUnits(spot.opponentStack)}`}</Chip>
        </div>
      </section>

      <section className="prl-legend-section">
        <h2 id={COLUMNS_HEADING_ID} tabIndex={-1}>
          What each style does with it
        </h2>
        <p className="prl-prose">
          {`Each style played this spot ${formatChips(trials)} times. These are tendencies, not rules. Each share can be off by chance, usually by less than ±${formatSpread(halfWidth)}. Treat shares closer than that as the same.`}
        </p>
        {/* `data-count` picks the container width at which every column fits one row (legends.css). */}
        <div className="prl-legend-compare" data-count={entries.length}>
          <CompareSummary
            entries={entries}
            habitOf={habitOf}
            halfWidth={halfWidth}
            trials={trials}
            universalDisclaimer={universalDisclaimer}
          />
          <div className="prl-legend-columns">
            {entries.map((entry) => (
              <article className="prl-legend-column" key={entry.profileId}>
                <header className="prl-legend-identity">
                  <LegendSigil profileId={entry.profileId} />
                  <div className="prl-legend-identity__names">
                    <h3 className="prl-legend-identity__archetype prl-legend-profile-name">
                      <Link href={profileHref(entry.profileId, difficulty)}>
                        <ArchetypeName name={entry.disclosure.archetypeName} />
                      </Link>
                    </h3>
                    {entry.disclosure.attributed ? (
                      <span className="prl-legend-identity__attributed prl-label">
                        {entry.disclosure.displayName}
                      </span>
                    ) : null}
                    <p className="prl-legend-identity__tagline">{entry.disclosure.tagline}</p>
                  </div>
                </header>

                {/* One grid item: CSS hides it while the summary above shows the same shares. */}
                <div className="prl-legend-column__result">
                  <ActionDistribution
                    entries={entry.actionDistribution.map(({ action, probability }) => ({
                      action,
                      probability,
                    }))}
                    label={`Share of ${formatChips(trials)} sampled actions`}
                    modalAction={entry.modalAction}
                    modalLabel={leadTag(
                      sampledLead(entry.actionDistribution, entry.modalAction, halfWidth),
                      trials,
                    )}
                  />
                  <HabitSentence
                    habit={habitOf(entry.profileId, entry.modalAction, entry.actionDistribution)}
                  />
                </div>

                {/* One grid item, and above the detail, so opening one never moves the framing away. */}
                <div className="prl-legend-column__framing">
                  <ProfileDisclaimers
                    className="prl-legend-disclaimers--full"
                    disclosure={entry.disclosure}
                  />
                  <ProfileDisclaimers
                    className="prl-legend-disclaimers--pointer"
                    disclosure={entry.disclosure}
                    shownAbove={{ text: universalDisclaimer, href: `#${FRAMING_ID}` }}
                  />
                </div>

                <Detail
                  summary={
                    <>
                      Why, and what would change it
                      <span className="prl-visually-hidden">{`: ${entry.disclosure.archetypeName}`}</span>
                    </>
                  }
                >
                  <p>{entry.reasoning.modelPreference}</p>
                  {entry.actionDistribution.map((share) =>
                    share.medianSizeToPotFraction === null ? null : (
                      <p key={share.action}>
                        {`${capitalise(share.action)}: median size ${formatPercent(share.medianSizeToPotFraction, { decimals: 0 })} of the pot.`}
                      </p>
                    ),
                  )}
                  <div className="prl-stack prl-stack--tight">
                    <span className="prl-label">The traits behind it</span>
                    <dl className="prl-legend-contrast__list">
                      {entry.reasoning.drivingTraits.map((trait) => (
                        <Fragment key={trait.key}>
                          <dt className="prl-legend-contrast__label">{trait.label}</dt>
                          <dd className="prl-legend-contrast__delta">
                            {formatChips(trait.value, { decimals: 2 })}
                            <span className="prl-visually-hidden"> of 1</span>
                          </dd>
                        </Fragment>
                      ))}
                    </dl>
                  </div>
                  <div className="prl-stack prl-stack--tight">
                    <span className="prl-label">What would change it</span>
                    <ul className="prl-prose">
                      {withKeys(entry.reasoning.whatChangedIt, `changed-${entry.profileId}`).map((note) => (
                        <li key={note.key}>{note.value}</li>
                      ))}
                    </ul>
                  </div>
                </Detail>
              </article>
            ))}
          </div>
        </div>
        <Detail summary="How the margin is worked out">
          <Formula
            eyebrow="Sampling interval"
            expression={`half-width = ${Z_95} x sqrt(p(1 - p) / ${formatChips(trials)}) <= ${formatSpread(halfWidth)}`}
            explanation={`Every share above is measured over ${formatChips(trials)} trials, so it carries sampling error. At its widest — a share near 50% — the 95% interval is ${formatSpread(halfWidth)} either side. Two shares closer together than that are not two different answers.`}
          />
        </Detail>
      </section>

      <CoachPanel
        report={comparison.analysis}
        title="The maths for this spot, computed once"
        unnestOnPhone
        uncounted={scenario?.beyondTheCount?.reason}
      />

      {/* One column has no disagreement to describe; `selectionNotices` says so above instead. */}
      {entries.length < MIN_COMPARE_PROFILES ? null : (
        <Callout tone="insight" title="What the disagreement is telling you">
          <p>{takeaway}</p>
        </Callout>
      )}
    </>
  );
}

function HabitSentence({ habit }: { readonly habit: StyleHabit | null }): ReactElement | null {
  if (habit === null) return null;
  return (
    <span className="prl-legend-habit">
      {habit.fits ? `It is set to ${habit.words}.` : `Yet it is set to ${habit.words}.`}
    </span>
  );
}

/** Shown only while the columns wrap, when their bars are a screen or more apart (legends.css). */
function CompareSummary({
  entries,
  habitOf,
  halfWidth,
  trials,
  universalDisclaimer,
}: {
  readonly entries: CompareProfilesResponse['entries'];
  readonly habitOf: HabitOf;
  readonly halfWidth: number;
  readonly trials: number;
  readonly universalDisclaimer: string;
}): ReactElement {
  return (
    <div className="prl-legend-summary">
      <span className="prl-label">
        {`The styles side by side: share of ${formatChips(trials)} sampled actions`}
      </span>
      <ul className="prl-legend-summary__list">
        {compareSummaryRows(entries).map((row) => {
          const repeated = repeatedVerbs(row.shares);
          const keys = withKeys(
            row.shares.map((share) => share.action),
            'share',
          );
          return (
            <li className="prl-legend-summary__row prl-legend-dist" key={row.profileId}>
              <span className="prl-legend-summary__name">
                <ArchetypeName name={row.name} />
              </span>
              <span className="prl-legend-summary__modal">
                {row.mostLikely === undefined
                  ? 'No action reported'
                  : leadSummary(sampledLead(row.shares, row.mostLikely, halfWidth), row.mostLikely, trials)}
              </span>
              <HabitSentence
                habit={
                  row.mostLikely === undefined ? null : habitOf(row.profileId, row.mostLikely, row.shares)
                }
              />
              <ActionShareBar entries={row.shares} />
              <ul className="prl-legend-summary__shares">
                {row.shares.map((share, index) => (
                  <li className="prl-legend-summary__share" key={keys[index]?.key ?? share.action}>
                    <ActionSwatch action={share.action} repeat={repeated[index] === true} />
                    {`${share.action} `}
                    <span className="prl-legend-summary__probability">
                      {formatProbability(share.probability, { decimals: SHARE_DECIMALS }) ??
                        NOT_A_PROBABILITY}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <div className="prl-legend-disclaimers" id={FRAMING_ID}>
        <span className="prl-legend-disclaimers__title prl-label">What these profiles are</span>
        <ul className="prl-legend-disclaimers__list">
          <li className="prl-legend-disclaimers__item">{universalDisclaimer}</li>
        </ul>
      </div>
    </div>
  );
}
