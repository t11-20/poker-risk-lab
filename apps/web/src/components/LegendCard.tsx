/**
 * One profile as a card. The reading order is the guardrail. The archetype name is the heading,
 * and the attributed name sits beneath it carrying the "(modelled style)" suffix that
 * `profileDisclosure()` builds. Disclaimers are visible body text via `ProfileDisclaimers`.
 * No image of a person. The visual identity is `LegendSigil`. The traits and chart are on the profile.
 * Actions navigate, so they are links styled `.prl-btn`, each with a visually-hidden profile suffix.
 */

import type { LegendDifficulty, LegendProfileCardDto } from '@prl/contracts';
import { cx, type HeadingLevel } from '@prl/ui';
import type { ReactElement } from 'react';
import { ArchetypeName } from './ArchetypeName.tsx';
import { LegendPlayLink, LegendProfileLink } from './LegendDifficultyScope.tsx';
import { LegendSigil } from './LegendSigil.tsx';
import { ProfileDisclaimers } from './ProfileDisclaimers.tsx';

export interface LegendCardProps {
  readonly profile: LegendProfileCardDto;
  /** The applied setting from the URL. Inside a `LegendDifficultyScope` the links follow the tick. */
  readonly difficulty: LegendDifficulty;
  /** Never 1. The page owns the `h1`. */
  readonly headingLevel?: HeadingLevel;
  readonly className?: string;
  readonly shownAbove?: { readonly text: string; readonly href: string };
}

export function LegendCard(props: LegendCardProps): ReactElement {
  const { profile, difficulty, headingLevel = 3, className, shownAbove } = props;
  const { disclosure } = profile;
  const Heading = `h${headingLevel}` as const;

  return (
    <article className={cx('prl-legend-card', className)}>
      <header className="prl-legend-identity">
        <LegendSigil profileId={profile.id} />
        <div className="prl-legend-identity__names">
          <Heading className="prl-legend-identity__archetype">
            <ArchetypeName name={disclosure.archetypeName} />
          </Heading>
          {disclosure.attributed ? (
            <span className="prl-legend-identity__attributed prl-label">{disclosure.displayName}</span>
          ) : null}
          <p className="prl-legend-identity__tagline">{disclosure.tagline}</p>
        </div>
      </header>

      <ProfileDisclaimers disclosure={disclosure} {...(shownAbove === undefined ? {} : { shownAbove })} />

      <div className="prl-legend-card__actions">
        <LegendPlayLink
          archetypeName={disclosure.archetypeName}
          className="prl-btn prl-btn--primary prl-btn--md"
          difficulty={difficulty}
          profileId={profile.id}
        >
          Play this style
        </LegendPlayLink>
        <LegendProfileLink
          archetypeName={disclosure.archetypeName}
          className="prl-btn prl-btn--secondary prl-btn--md"
          difficulty={difficulty}
          profileId={profile.id}
        >
          Full profile
        </LegendProfileLink>
      </div>
    </article>
  );
}
