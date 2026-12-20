/**
 * One Legends profile in full. The archetype name is the `h1` and the attributed name a label beneath
 * it, and the counter-strategy section is required. The simulated measurement and the reader's own
 * play are separate sections, so one is never shown under the other's caption. No likeness, no
 * ranking or score, and no first-person commentary.
 */

import type { LearnFromProfileResponse, LegendProfileCardDto, ProfileObservedStats } from '@prl/contracts';
import {
  axisMarker,
  Callout,
  Chip,
  formatChips,
  formatProbability,
  formatSpread,
  Metric,
  NOT_A_PROBABILITY,
  Panel,
  pluralise,
  RadarChart,
  withKeys,
} from '@prl/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { cache, Fragment, type ReactElement } from 'react';
import { NotFoundBody } from '@/app/not-found.tsx';
import { ArchetypeName } from '@/components/ArchetypeName.tsx';
import { FallbackText } from '@/components/FallbackText.tsx';
import { LegendSigil } from '@/components/LegendSigil.tsx';
import { ProfileDisclaimers } from '@/components/ProfileDisclaimers.tsx';
import { ScrollRegion } from '@/components/ScrollRegion.tsx';
import { TraitBars } from '@/components/TraitBars.tsx';
import { isResourceRouteId } from '@/lib/api.ts';
import {
  compareHref,
  LEGENDS_BACK,
  LEGENDS_HAND_REVIEW_PATH,
  LEGENDS_PATH,
  legendMatchHref,
  MATCH_DIFFICULTY_PARAM,
  parseDifficulty,
  profileHref,
  type SearchParams,
} from '@/lib/legend-links.ts';
import {
  findProfile,
  loadLearnFromProfile,
  loadLegendProfiles,
  loadProfileStats,
} from '@/lib/legends-data.ts';

const TRAIT_DECIMALS = 2;

interface RouteParams {
  readonly profileId: string;
}

/** One list read per request, so the title and the page name a profile from the same answer. */
const loadProfilesOnce = cache(loadLegendProfiles);
const loadLearnOnce = cache(loadLearnFromProfile);
const PROFILE_NOT_FOUND = 'Profile not found';

// No generateStaticParams: it changes the build's static-page count, not the response or the route table.
const BEST_FOR_WORD: Readonly<Record<LegendProfileCardDto['bestFor'], string>> = {
  'heads-up': 'Best met heads-up',
  'six-max': 'Best met six-max',
  both: 'Heads-up or six-max',
};

/**
 * The archetype, never the attributed name. A tab title truncates the "(modelled style)" framing, and
 * a bare attributed name there reads as a claim about a person.
 */
export async function generateMetadata({
  params,
}: {
  readonly params: Promise<RouteParams>;
}): Promise<Metadata> {
  const { profileId } = await params;
  const [profiles, learn] = await Promise.all([loadProfilesOnce(), loadLearnOnce(profileId)]);
  const profile = findProfile(profiles.data.profiles, profileId);
  if (profile === null || learn === null) return { title: PROFILE_NOT_FOUND };
  return {
    title: profile.disclosure.archetypeName,
    description: `${profile.disclosure.tagline} An educational strategy simulation described by sixteen trait values.`,
  };
}

/**
 * Seven rows are frequencies. `averageBetSizeAsPotFraction` is a mean of pot fractions, legitimately
 * above 1 (1.0685 for old-school-pressure), so it must not go through the probability domain, and the
 * binomial `confidenceHalfWidth` does not describe it.
 */
type ObservedKind = 'frequency' | 'potFraction';

/** Words, not a dash, because a bare dash reads as a missing measurement. */
const NO_INTERVAL = 'not a frequency';

interface ObservedRow {
  readonly label: string;
  readonly value: number;
  readonly note: string;
  readonly kind: ObservedKind;
}

type ObservedKey = Exclude<keyof ProfileObservedStats, 'handsObserved' | 'confidenceHalfWidth'>;

const OBSERVED_ROWS: readonly (Omit<ObservedRow, 'value'> & { readonly key: ObservedKey })[] = [
  {
    label: 'Hands entered voluntarily',
    key: 'vpip',
    note: 'How often it chose to play, per preflop decision (VPIP).',
    kind: 'frequency',
  },
  {
    label: 'Hands raised preflop',
    key: 'pfr',
    note: 'How often it raised, per preflop decision (PFR). Never above the row above.',
    kind: 'frequency',
  },
  {
    label: 'Re-raised preflop',
    key: 'threeBetFrequency',
    note: 'How often it re-raised when facing a raise before the flop.',
    kind: 'frequency',
  },
  {
    label: 'Aggression',
    key: 'aggressionFrequency',
    note: 'Bets and raises as a share of its actions.',
    kind: 'frequency',
  },
  {
    label: 'Bluffing',
    key: 'bluffFrequency',
    note: 'Bets with a hand that could not win at showdown.',
    kind: 'frequency',
  },
  {
    label: 'Reached showdown',
    key: 'wentToShowdown',
    note: 'Of the hands that saw a flop, how often the cards were shown at the end.',
    kind: 'frequency',
  },
  {
    label: 'Folded to a bet',
    key: 'foldToBetFrequency',
    // The trait is a weight on folding, not this rate. Pairing them makes calling-station look fifteen
    // intervals off its own card (`stats.ts`).
    note: 'How often it folded facing a bet, on any street. Not the "Folds under pressure" trait, which is a weight on folding.',
    kind: 'frequency',
  },
  {
    label: 'Average bet size',
    key: 'averageBetSizeAsPotFraction',
    note: 'As a fraction of the pot, across its bets and raises after the flop. A pot-sized bet is 1.00.',
    kind: 'potFraction',
  },
];

function observedRows(observed: ProfileObservedStats): readonly ObservedRow[] {
  return OBSERVED_ROWS.map(({ key, ...row }) => ({ ...row, value: observed[key] }));
}

const FREQUENCY_COUNT = OBSERVED_ROWS.filter((row) => row.kind === 'frequency').length;
/** Said in a sentence that explains an empty table, so it is counted from the rows that table would show. */
const FREQUENCY_COUNT_WORD =
  ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][FREQUENCY_COUNT] ??
  String(FREQUENCY_COUNT);

/** Most rows count fewer trials than hands. `quoted-figures.test.ts` in poker-ai recomputes the 4.46. */
const STORED_RUN_WIDEST_NOTE =
  'Most rows count fewer, so their real margin is wider: up to ±4.46 points across the twelve styles. ' +
  'Treat smaller gaps between styles as chance.';

const YOUR_PLAY_WIDEST_NOTE = 'Rows that count rarer events, such as showdowns, are less certain than that.';

function observedFigure(row: ObservedRow): string {
  if (row.kind === 'frequency') return formatProbability(row.value) ?? NOT_A_PROBABILITY;
  // `formatChips` still refuses a non-finite value.
  return `${formatChips(row.value, { decimals: 2 })} × pot`;
}

/**
 * `caption`, `note` and `widestNote` are props, so the provenance comes from the caller that knows it.
 * The response carries one half-width, worked out as if every hand counted on every row.
 */
function ObservedTable({
  observed,
  caption,
  note,
  widestNote,
}: {
  readonly observed: ProfileObservedStats;
  readonly caption: string;
  readonly note: string;
  readonly widestNote: string;
}): ReactElement {
  // The same binomial interval /legends/compare prints for its weights, so at the same two decimals.
  const halfWidth = formatSpread(observed.confidenceHalfWidth * 100);
  return (
    <div className="prl-stack">
      <p className="prl-prose">
        {`${note} The interval shown, ±${halfWidth}, would hold if every hand counted on every row. ${widestNote} The average bet size is not a frequency, so it has no interval.`}
      </p>
      <ScrollRegion className="prl-legend-table-wrap" label={caption}>
        <table className="prl-legend-table prl-legend-table--stack">
          <caption>{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Frequency</th>
              <th className="prl-legend-table__figure" scope="col">
                Observed
              </th>
              <th className="prl-legend-table__figure" scope="col">
                Interval
              </th>
              <th scope="col">What it counts</th>
            </tr>
          </thead>
          <tbody>
            {observedRows(observed).map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                <td className="prl-legend-table__figure">{observedFigure(row)}</td>
                <td className="prl-legend-table__figure">
                  {row.kind === 'frequency' ? `± ${halfWidth}` : NO_INTERVAL}
                </td>
                <td>{row.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
    </div>
  );
}

function ContrastSection({
  contrasts,
}: {
  readonly contrasts: LearnFromProfileResponse['contrasts'];
}): ReactElement {
  return (
    <div className="prl-legend-contrast">
      {contrasts.map((contrast) => (
        <div className="prl-legend-contrast__group" key={contrast.otherProfileId}>
          <h3 className="prl-legend-contrast__title prl-legend-profile-name">
            <Link href={profileHref(contrast.otherProfileId)}>
              <ArchetypeName name={contrast.otherDisplayName} />
            </Link>
          </h3>
          <dl className="prl-legend-contrast__list">
            {contrast.differences.map((difference) => {
              const direction = difference.delta > 0 ? 'higher' : difference.delta < 0 ? 'lower' : 'level';
              const sign = difference.delta > 0 ? '+' : '';
              return (
                <Fragment key={difference.key}>
                  <dt className="prl-legend-contrast__label">{difference.label}</dt>
                  {/* Sign in the text and direction in the name, so colour is never the only cue. */}
                  <dd className="prl-legend-contrast__delta" data-direction={direction}>
                    {`${sign}${formatChips(difference.delta, { decimals: TRAIT_DECIMALS })}`}
                    <span className="prl-visually-hidden">{` ${direction} on this axis`}</span>
                  </dd>
                </Fragment>
              );
            })}
          </dl>
        </div>
      ))}
    </div>
  );
}

export default async function ProfilePage({
  params,
  searchParams,
}: {
  readonly params: Promise<RouteParams>;
  readonly searchParams: Promise<SearchParams>;
}): Promise<ReactElement> {
  const { profileId } = await params;
  const query = await searchParams;
  const difficulty = parseDifficulty(query[MATCH_DIFFICULTY_PARAM]);

  // Started together, awaited in dependency order: the same failure wins, and nothing from stats can reach
  // a missing profile. A malformed id is never asked for stats, which would answer 400 (learn returns null).
  const pendingProfiles = loadProfilesOnce();
  const pendingLearn = loadLearnOnce(profileId);
  const pendingStats = isResourceRouteId(profileId) ? loadProfileStats(profileId) : null;
  // Handled here, or an earlier read failing or a missing profile would leave these rejections unhandled.
  pendingLearn.catch(() => undefined);
  pendingStats?.catch(() => undefined);

  const profiles = await pendingProfiles;
  const profile = findProfile(profiles.data.profiles, profileId);
  const learn = await pendingLearn;
  if (profile === null || learn === null || pendingStats === null)
    return <NotFoundBody title={PROFILE_NOT_FOUND} back={LEGENDS_BACK} />;

  const stats = await pendingStats;

  const { disclosure } = profile;
  const signature = profile.axes.filter((axis) => profile.signatureTraits.includes(axis.key));

  return (
    <div className="prl-legend-page">
      <div className="prl-legend-head">
        <p className="prl-eyebrow">
          <Link className="prl-crumb" href={LEGENDS_PATH}>
            AI Legends
          </Link>
        </p>
        <div className="prl-legend-identity">
          <LegendSigil profileId={profile.id} size="lg" />
          <div className="prl-legend-identity__names">
            <h1 className="prl-legend-head__title prl-display-2">{disclosure.archetypeName}</h1>
            {/* Beneath the `h1`, at label size. The server's string carries "(modelled style)". */}
            {disclosure.attributed ? (
              <span className="prl-legend-identity__attributed prl-label">{disclosure.displayName}</span>
            ) : null}
            <p className="prl-legend-head__standfirst">{disclosure.tagline}</p>
          </div>
        </div>
        <div className="prl-legend-head__meta">
          <Chip>{BEST_FOR_WORD[profile.bestFor]}</Chip>
          <Chip>{`Setting: ${difficulty}`}</Chip>
        </div>
        {/* Also in the masthead, because the bottom copy is at y=11,328 of 13,883px at 360px. */}
        <div className="prl-legend-card__actions">
          <Link
            className="prl-btn prl-btn--primary prl-btn--md"
            href={legendMatchHref(profile.id, difficulty)}
          >
            Play this style
            <span className="prl-visually-hidden">
              {`: ${disclosure.archetypeName}, ${difficulty} setting`}
            </span>
          </Link>
        </div>
        <nav className="prl-legend-nav" aria-label="Legends navigation">
          <Link href={LEGENDS_PATH}>All profiles</Link>
          <Link href={compareHref([profile.id], difficulty)}>Compare this style with others</Link>
          <Link href={LEGENDS_HAND_REVIEW_PATH}>A finished hand, reviewed</Link>
        </nav>
      </div>

      {profiles.fallbackReason === null ? null : (
        <Callout tone="warning" title="This profile is bundled sample data">
          <p>
            <FallbackText reason={profiles.fallbackReason} />
          </p>
        </Callout>
      )}

      {/* `--wide` is layout only, two capped columns above 900px, so it waits for a second item. */}
      <ProfileDisclaimers
        {...(disclosure.disclaimers.length > 1 ? { className: 'prl-legend-disclaimers--wide' } : {})}
        disclosure={disclosure}
      />

      <section className="prl-legend-section">
        <h2>At a glance</h2>
        <div className="prl-legend-card__metrics">
          {signature.map((axis) => (
            <Metric
              decimals={TRAIT_DECIMALS}
              key={axis.key}
              label={axis.label}
              note={axis.description}
              size="md"
              unit="of 1"
              value={axis.value}
            />
          ))}
        </div>
        <div className="prl-legend-glance">
          <RadarChart
            axes={profile.axes}
            axisLabels="index"
            className="prl-legend-radar prl-legend-radar--lg"
            label={`${disclosure.archetypeName}, sixteen trait axes`}
          />
          {/* What the markers mean, in sight of them. Hidden from a screen reader, which the chart's own
              table already gives the same sixteen values. */}
          <ol aria-hidden="true" className="prl-legend-key">
            {profile.axes.map((axis, index) => (
              <li className="prl-legend-key__row" key={axis.key}>
                <span className="prl-index">{axisMarker(index)}</span>
                <span className="prl-legend-key__label">{axis.label}</span>
                <span className="prl-legend-key__value">
                  {formatChips(axis.value, { decimals: TRAIT_DECIMALS })}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="prl-legend-section">
        <h2>All sixteen traits</h2>
        <p className="prl-prose">
          Every trait runs from 0 to 1. There is no ranking and no total. A high value is a different
          opponent, not a better one.
        </p>
        <TraitBars axes={profile.axes} signature={profile.signatureTraits} />
      </section>

      <div className="prl-legend-trio">
        <section className="prl-legend-section">
          <h2>What can I learn from this style?</h2>
          <ul className="prl-prose">
            {withKeys(learn.data.learnFrom, 'learn').map((entry) => (
              <li key={entry.key}>{entry.value}</li>
            ))}
          </ul>
        </section>

        <section className="prl-legend-section">
          <h2>How the style shows up at the table</h2>
          <ul className="prl-prose">
            {withKeys(profile.styleNotes, 'style').map((entry) => (
              <li key={entry.key}>{entry.value}</li>
            ))}
          </ul>
        </section>

        <section className="prl-legend-section">
          <h2>How to play against it</h2>
          {/* The note follows the list, so all three lists start on one line in the three-up row. */}
          <div className="prl-legend-trio__body">
            <ul className="prl-prose">
              {withKeys(learn.data.counterStrategy, 'counter').map((entry) => (
                <li key={entry.key}>{entry.value}</li>
              ))}
            </ul>
            <p className="prl-prose">Try one idea for a few hands.</p>
          </div>
        </section>
      </div>

      <Panel
        className="prl-legend-provenance"
        eyebrow="Provenance"
        title="Where these numbers came from"
        tone="inset"
      >
        <p>{profile.modelBasis}</p>
        <p>
          They are design parameters chosen to produce a specific, contrasting teaching style. They are not
          measurements: nobody's statistics are in them, and no claim is made that they reproduce how any
          individual plays.
        </p>
      </Panel>

      <section className="prl-legend-section">
        <h2>Its card against its play</h2>
        {stats.stats === null ? (
          <p className="prl-prose">
            <FallbackText reason={stats.unavailableReason} />
          </p>
        ) : (
          <>
            <ObservedTable
              observed={stats.stats.simulated}
              caption={`Frequencies measured over ${pluralise(stats.stats.simulationHands, 'simulated hand')}, with their sampling interval`}
              note={`Measured by playing this model, not your own play: ${pluralise(stats.stats.simulationHands, 'hand')} heads-up against the ${stats.stats.referenceName} at the ${stats.stats.simulationDifficulty} setting.`}
              widestNote={STORED_RUN_WIDEST_NOTE}
            />
            <p className="prl-prose">
              A trait is a dial from 0 to 1, not a rate, so a row here can differ from the trait of the same
              name. The check below compares the two.
            </p>
            <Callout
              tone={stats.stats.divergences.length === 0 ? 'note' : 'warning'}
              title={
                stats.stats.divergences.length === 0
                  ? 'The card and the play agree'
                  : `${stats.stats.divergences.length} axis or axes where the model does not match its own card`
              }
            >
              {stats.stats.divergences.length === 0 ? (
                <p>
                  A run can check seven of the sixteen traits. All seven came out inside their tolerance,
                  though the check on “Folds under pressure” is loose. The other nine change decisions, with
                  no single rate to check.
                </p>
              ) : (
                <ul className="prl-prose">
                  {stats.stats.divergences.map((divergence) => (
                    <li key={divergence.key}>{divergence.note}</li>
                  ))}
                </ul>
              )}
            </Callout>
            {/* The check's quantities are not in this response, so it is described rather than paired. */}
            <details className="prl-disclose">
              <summary className="prl-disclose__summary">How this was measured</summary>
              <div className="prl-disclose__body prl-prose">
                <p>
                  {`The run starts from seed ${stats.stats.simulationSeed}. It is deterministic, so it gives the same figures every time and anyone can repeat it.`}
                </p>
                <p>
                  The check compares seven of those traits with what the run measured. It reads four of them
                  through a different quantity from the row that shares their name. Each has a tolerance of
                  its own.
                </p>
                <p>
                  Re-raises preflop is compared as the share of opening raises it re-raises rather than calls,
                  worked out from two traits.
                </p>
              </div>
            </details>
          </>
        )}
      </section>

      <section className="prl-legend-section">
        <h2>Its card against your play</h2>
        {learn.data.observed === null || learn.data.observedBasis?.kind !== 'your-play' ? (
          <div className="prl-empty prl-legend-seen">
            <p>
              Nothing to compare yet. Your own hands are not recorded per style
              {stats.stats === null ? '.' : ', so the table above is the only measurement for now.'}
            </p>
            <details className="prl-disclose">
              <summary className="prl-disclose__summary">Why this is empty</summary>
              <div className="prl-disclose__body prl-prose">
                <p>
                  This section would measure the style against <em>you</em>
                  {stats.stats === null
                    ? ', a more useful number than a measurement against a fixed reference opponent.'
                    : ', a more useful number than the table above.'}
                  {' It cannot be measured yet, for three reasons:'}
                </p>
                <ul>
                  <li>No count of your hands is kept per style yet.</li>
                  <li>
                    One of the {FREQUENCY_COUNT_WORD} frequencies needs to know what a bet was made with.
                  </li>
                  <li>The action log does not record whether raising was legal on each turn.</li>
                </ul>
                <p>A guessed number would mislead, so none is shown.</p>
              </div>
            </details>
          </div>
        ) : (
          <ObservedTable
            observed={learn.data.observed}
            caption="Observed frequencies from your session, with their sampling interval"
            note={`Measured over ${pluralise(learn.data.observedBasis.handsObserved, 'hand')} of your own play against this style, not declared by the profile.`}
            widestNote={YOUR_PLAY_WIDEST_NOTE}
          />
        )}
        {learn.fallbackReason === null ? null : (
          <p className="prl-note">
            <FallbackText reason={learn.fallbackReason} />
          </p>
        )}
      </section>

      <section className="prl-legend-section">
        <h2>Most different styles</h2>
        <p className="prl-prose">
          The three styles least like this one, and the traits with the biggest gaps. A plus sign means this
          style sits higher, not that it is better. Play two very different styles back to back to feel the
          gap.
        </p>
        {learn.data.contrasts.length === 0 ? (
          <p className="prl-prose">No other style was available to compare.</p>
        ) : (
          <ContrastSection contrasts={learn.data.contrasts} />
        )}
      </section>

      <div className="prl-legend-card__actions">
        <Link className="prl-btn prl-btn--primary prl-btn--md" href={legendMatchHref(profile.id, difficulty)}>
          Play this style
          <span className="prl-visually-hidden">
            {`: ${disclosure.archetypeName}, ${difficulty} setting`}
          </span>
        </Link>
        <Link className="prl-btn prl-btn--secondary prl-btn--md" href={compareHref([profile.id], difficulty)}>
          Put it against other styles
        </Link>
      </div>
    </div>
  );
}
