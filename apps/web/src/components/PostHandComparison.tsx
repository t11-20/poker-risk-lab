/**
 * The post-hand comparison. The chip result and the decision quality are never presented as
 * explaining each other. They sit in two panels with a labelled wall between them at every width,
 * neither one's tone derives from the other, and the chip result is always neutral in tone.
 * Only the per-action EV table may collapse (§6.2). Assumptions and uncertainty stay visible.
 * Emits `h2` sections, `h3` per decision and `h4` inside one. Never an `h1`. Server-render safe.
 */

import type {
  CoachReport,
  ComparedDecision,
  DecisionQuality,
  HandComparison,
  ModelReasoning,
} from '@prl/contracts';
import { readsFromStartingGuide } from '@prl/poker-math';
import {
  AssumptionList,
  Callout,
  CardRow,
  Chip,
  cx,
  Formula,
  formatChips,
  formatHalfWidth,
  formatIndex,
  formatProbability,
  formatSignedUnits,
  formatUnits,
  Metric,
  NOT_A_PROBABILITY,
  Panel,
  SPLIT_POTS,
  StatTile,
  UI_LABELS,
  UncertaintyNote,
  withKeys,
} from '@prl/ui';
import type { ReactElement } from 'react';
import { decisionPotNote } from '../lib/decision-pot-note.ts';
import { equityMethodNote, pricedRowName } from '../lib/post-hand-labels.ts';
import { WEB_TIPS } from '../lib/tips.ts';
import { ActionDistribution, mostLikelyAction } from './ActionDistribution.tsx';
import { LegendSigil } from './LegendSigil.tsx';
import { ProfileDisclaimers } from './ProfileDisclaimers.tsx';
import { ScrollRegion } from './ScrollRegion.tsx';

/** The bands are fractions of a big blind, so at zero decimals a 0.4-unit shortfall reads `0`. */
const EV_DECIMALS = 1;

const BAND_WORD: Readonly<Record<DecisionQuality['band'], string>> = {
  'consistent-with-analysis': 'Consistent with the analysis',
  'slightly-off': 'Slightly off the row the Coach’s reading stands on',
  'materially-off': 'Materially off the row the Coach’s reading stands on',
};

/**
 * `evGivenUp` is zero or negative, and "given up" already says which way, so a sign would read as a gain.
 * The same clamp as `comparison.ts`, so the figure matches the shortfall the note prints.
 */
function shortfall(evGivenUp: number): number {
  return Math.max(0, -evGivenUp);
}

/** The accent means "computed data", not "well done". An off band is information, so never `adverse`. */
const BAND_TONE: Readonly<Record<DecisionQuality['band'], 'accent' | 'caution'>> = {
  'consistent-with-analysis': 'accent',
  'slightly-off': 'caution',
  'materially-off': 'caution',
};

const BAND_GLYPH: Readonly<Record<DecisionQuality['band'], string>> = {
  'consistent-with-analysis': '=',
  'slightly-off': '≠',
  'materially-off': '≠',
};

const ACTION_PAST: Readonly<Record<string, string>> = {
  fold: 'folded',
  check: 'checked',
  call: 'called',
  bet: 'bet',
  raise: 'raised to',
};

function capitalise(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function describeTaken(action: { readonly action: string; readonly to: number | null }): string {
  const verb = ACTION_PAST[action.action] ?? action.action;
  return action.to === null ? verb : `${verb} ${formatUnits(action.to)}`;
}

/** `null` for an exact enumeration. A sampled figure with no half-width gets a sentence in `equityMethodNote`. */
function intervalFor(report: CoachReport): string | null {
  const half = report.equity.confidenceHalfWidthPoints;
  if (half === null) return null;
  return formatHalfWidth(half);
}

const BREAK_EVEN = UI_LABELS.breakEven;

function DecisionMaths({
  report,
  sequence,
}: {
  readonly report: CoachReport;
  readonly sequence: number;
}): ReactElement {
  const interval = intervalFor(report);
  const priced = report.toCall > 0;
  // An opponent all in for less: no single share prices the call, so neither it nor a margin is shown.
  const split = priced && report.potOdds.splitAcrossPots === true;
  const surplus = report.potOdds.equitySurplus;
  const direction = surplus > 0 ? 'up' : surplus < 0 ? 'down' : 'flat';
  const equity = {
    format: 'percent',
    label: UI_LABELS.heroShare,
    note: equityMethodNote(report),
    tip: WEB_TIPS.shareOfPot,
    ...(interval === null ? {} : { interval }),
    value: report.equity.heroEquity,
  } as const;
  return (
    <div className="prl-stack">
      <div className="prl-legend-maths">
        {split ? (
          <Metric {...equity} note={`${equity.note} ${SPLIT_POTS.equity}`} />
        ) : readsFromStartingGuide(report) ? (
          // The guide does not set the share against the price, so no margin is shown for its reading.
          <Metric {...equity} />
        ) : (
          <Metric
            {...equity}
            delta={
              priced
                ? {
                    value: surplus,
                    label: `against the ${formatProbability(report.potOdds.breakEvenEquity) ?? NOT_A_PROBABILITY} this price needs`,
                    direction,
                  }
                : {
                    value: 0,
                    label: 'there is no price to clear on this street',
                    direction: 'flat',
                  }
            }
          />
        )}
        {split ? (
          <StatTile label={BREAK_EVEN} tip={WEB_TIPS.callNeeds} value={SPLIT_POTS.breakEven} />
        ) : (
          <Metric
            format="percent"
            label={BREAK_EVEN}
            note={
              priced
                ? 'The share of the pot a call must win to pay for itself.'
                : 'Nothing to call on this street.'
            }
            tip={WEB_TIPS.callNeeds}
            value={report.potOdds.breakEvenEquity}
          />
        )}
        <Metric
          format="units"
          label="Pot the decision was for"
          note={decisionPotNote(report)}
          value={report.potOdds.pot}
        />
      </div>
      {split ? (
        <p>{report.potOdds.explanation}</p>
      ) : priced ? (
        <Formula
          eyebrow="Price of the call"
          // The share a call needs is a probability, so it goes through the domain formatter.
          expression={`share a call needs = ${formatChips(report.toCall)} / (${formatChips(report.potOdds.pot)} + ${formatChips(report.toCall)}) = ${formatProbability(report.potOdds.breakEvenEquity) ?? NOT_A_PROBABILITY}`}
          explanation={report.potOdds.explanation}
        />
      ) : null}
      {report.equity.ruleOfThumb === null ? null : (
        <Callout tone="misconception" title="What the rule of 2 and 4 says here">
          <p>{ruleOfThumbText(report.equity.ruleOfThumb)}</p>
        </Callout>
      )}
      <details className="prl-disclose">
        <summary className="prl-disclose__summary">Every action the analysis priced</summary>
        <div className="prl-disclose__body">
          <ScrollRegion
            className="prl-legend-table-wrap"
            label={`Every action the analysis priced at decision ${sequence}`}
          >
            <table className="prl-legend-table">
              <caption>Expected value per action, in units, measured against folding at zero</caption>
              <thead>
                <tr>
                  <th scope="col">Action</th>
                  <th className="prl-legend-table__figure" scope="col">
                    Cost
                  </th>
                  <th className="prl-legend-table__figure" scope="col">
                    Expected value
                  </th>
                  <th scope="col">How that figure was reached</th>
                </tr>
              </thead>
              <tbody>
                {report.candidates.map((candidate) => (
                  <tr key={`${candidate.action}:${candidate.to ?? 'none'}`}>
                    <th scope="row">{pricedRowName(candidate)}</th>
                    <td className="prl-legend-table__figure">{formatUnits(candidate.cost)}</td>
                    <td className="prl-legend-table__figure">{formatSignedUnits(candidate.ev)}</td>
                    <td>{candidate.derivation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollRegion>
        </div>
      </details>
      {/* `h4`, not `h5`. A skipped level breaks heading navigation under the decision's `h3`. */}
      <div className="prl-legend-decision__caveats">
        <AssumptionList headingLevel={4} items={report.assumptions} />
        <UncertaintyNote headingLevel={4} note={report.uncertainty} />
      </div>
    </div>
  );
}

function ModelReasoningBlock({
  reasoning,
  modalAction,
}: {
  readonly reasoning: ModelReasoning;
  readonly modalAction: string | undefined;
}): ReactElement {
  return (
    <section className="prl-stack">
      <div className="prl-stack prl-stack--tight">
        <h4>Why this model preferred that</h4>
        <p>{reasoning.modelPreference}</p>
      </div>
      <div className="prl-legend-maths">
        {reasoning.drivingTraits.map((trait) => (
          <Metric
            decimals={2}
            key={trait.key}
            label={trait.label}
            size="sm"
            unit="of 1"
            value={trait.value}
          />
        ))}
      </div>
      <div className="prl-stack prl-stack--tight">
        <span className="prl-label">What would have changed it</span>
        <ul className="prl-prose">
          {withKeys(reasoning.whatChangedIt, 'changed').map((entry) => (
            <li key={entry.key}>{entry.value}</li>
          ))}
        </ul>
      </div>
      <ActionDistribution
        entries={reasoning.actionProbabilities}
        label="The chances it picked its action from"
        {...(modalAction === undefined ? {} : { modalAction })}
      />
      <p className="prl-note">
        It picked its action at random from these chances. The same spot can go differently next time.
      </p>
    </section>
  );
}

function DecisionBlock({ decision }: { readonly decision: ComparedDecision }): ReactElement {
  const actor = decision.userAction !== null ? 'you' : 'model';
  const taken =
    decision.userAction !== null
      ? describeTaken(decision.userAction)
      : decision.modelAction !== null
        ? describeTaken(decision.modelAction)
        : 'no action recorded';
  const quality = decision.userDecisionQuality;

  return (
    <li className="prl-legend-decision" data-actor={actor}>
      <div className="prl-legend-decision__head">
        <span aria-hidden="true" className="prl-index">
          {formatIndex(decision.sequence)}
        </span>
        <h3 className="prl-legend-decision__title">
          {`${capitalise(decision.street)} — ${actor === 'you' ? 'you' : 'this model'} ${taken}`}
        </h3>
        <Chip>{`Pot ${formatUnits(decision.potBefore)}`}</Chip>
        <Chip>{decision.toCall > 0 ? `${formatUnits(decision.toCall)} to call` : 'Nothing to call'}</Chip>
      </div>

      <div className="prl-legend-actions">
        <div className="prl-legend-action">
          <span className="prl-label">Your action</span>
          <span className="prl-legend-action__value">
            {decision.userAction === null ? (
              <span className="prl-legend-action__none">Not your decision</span>
            ) : (
              capitalise(describeTaken(decision.userAction))
            )}
          </span>
        </div>
        <div className="prl-legend-action">
          <span className="prl-label">This model's action</span>
          <span className="prl-legend-action__value">
            {decision.modelAction === null ? (
              <span className="prl-legend-action__none">Not the model's decision</span>
            ) : (
              capitalise(describeTaken(decision.modelAction))
            )}
          </span>
        </div>
      </div>

      {decision.analysis === null ? (
        <p className="prl-note">
          The model's decisions get no analysis, because that would mean showing its hidden cards.
        </p>
      ) : (
        <DecisionMaths report={decision.analysis} sequence={decision.sequence} />
      )}

      {quality === null ? null : (
        <section className="prl-stack prl-stack--tight">
          <h4>How this decision looked on the maths</h4>
          <div className="prl-legend-head__meta">
            <Chip tone={BAND_TONE[quality.band]} glyph={BAND_GLYPH[quality.band]}>
              {BAND_WORD[quality.band]}
            </Chip>
          </div>
          <Metric
            decimals={EV_DECIMALS}
            format="units"
            label="Expected value given up"
            note={
              'Against the Coach’s reading, priced before the run-out was known. ' +
              'The cards that came next cannot change this figure.'
            }
            size="sm"
            value={shortfall(quality.evGivenUp)}
          />
          <p>{quality.note}</p>
        </section>
      )}

      {decision.alternatives.length === 0 ? null : (
        <details className="prl-disclose">
          <summary className="prl-disclose__summary">The actions not taken, and what they were worth</summary>
          <div className="prl-disclose__body">
            <ul className="prl-stack prl-stack--tight">
              {decision.alternatives.map((alternative) => (
                <li key={`${alternative.action}:${alternative.to ?? 'none'}`}>{alternative.note}</li>
              ))}
            </ul>
          </div>
        </details>
      )}

      {decision.modelReasoning === null ? null : (
        /*
          The marked row is chosen from the distribution, never described a second time. A rebuilt
          string grouped digits differently and never matched (action-distribution-marker.test.ts).
        */
        <ModelReasoningBlock
          modalAction={mostLikelyAction(decision.modelReasoning.actionProbabilities)}
          reasoning={decision.modelReasoning}
        />
      )}

      <p className="prl-note">{decision.commentary}</p>
    </li>
  );
}

export interface PostHandComparisonProps {
  readonly comparison: HandComparison;
  /** Absent rather than guessed. `HandComparison` carries no big blind, and a default would be invented. */
  readonly bigBlind?: number;
  readonly className?: string;
}

function bandScaleNote(bigBlind: number | undefined): string {
  const measured = 'Worked out at each decision, without using the result.';
  if (bigBlind === undefined || !Number.isFinite(bigBlind) || bigBlind <= 0) {
    return `${measured} This hand did not come with its blind level, so the bands' scale is not stated.`;
  }
  return `Bands are scaled by the ${formatUnits(bigBlind)} big blind. ${measured}`;
}

/** The note explains the estimate without stating it, so the estimate comes first, as CoachPanel prints it. */
function ruleOfThumbText(rule: NonNullable<CoachReport['equity']['ruleOfThumb']>): string {
  return `The rule of 2 and 4 gives ${formatProbability(rule.estimate) ?? NOT_A_PROBABILITY}. ${rule.note}`;
}

export function PostHandComparison(props: PostHandComparisonProps): ReactElement {
  const { comparison, bigBlind, className } = props;
  const { disclosure, decisionQuality } = comparison;
  const result = comparison.chipResult;
  // With nothing scored, the aggregate is a zero, which would read as a hand played without a mistake.
  const scored = comparison.decisions.some((decision) => decision.userDecisionQuality !== null);
  const resultWord = result < 0 ? 'A loss of' : result > 0 ? 'A gain of' : 'Flat:';
  const communityCards = (
    <CardRow
      cards={comparison.board}
      emptyText="No community cards were dealt"
      label="Community cards"
      size="md"
    />
  );

  return (
    <div className={cx('prl-legend-review', className)}>
      <div className="prl-legend-identity">
        <LegendSigil profileId={comparison.profileId} size="lg" />
        <div className="prl-legend-identity__names">
          <h2 className="prl-legend-identity__archetype">
            {`Hand ${formatChips(comparison.handNumber)} against the ${disclosure.archetypeName}`}
          </h2>
          {disclosure.attributed ? (
            <span className="prl-legend-identity__attributed prl-label">{disclosure.displayName}</span>
          ) : null}
          <p className="prl-legend-identity__tagline">{disclosure.tagline}</p>
        </div>
      </div>

      {comparison.holeCards == null ? (
        communityCards
      ) : (
        <div className="prl-legend-situation">
          <CardRow cards={comparison.holeCards} label="Your cards" size="md" />
          {communityCards}
        </div>
      )}

      <ProfileDisclaimers disclosure={disclosure} />

      <section className="prl-legend-outcome">
        <Panel className="prl-legend-outcome__result" headingLevel={2} title="Chip result" tone="raised">
          {/* Neutral whatever the sign. A colour on a won pot would reward the outcome. */}
          <Metric format="units" label="Net for this hand" size="lg" tone="neutral" value={result} />
          <p>
            {`${resultWord} ${formatUnits(Math.abs(result))} in free practice units. Units are resettable and have no value.`}
          </p>
        </Panel>

        <div className="prl-legend-outcome__wall">
          <p>
            These two figures are not connected. One is what the cards did. The other is what the analysis
            said before the cards were known.
          </p>
        </div>

        <Panel
          className="prl-legend-outcome__quality"
          headingLevel={2}
          title="Decision quality"
          tone="raised"
        >
          {scored ? (
            <>
              <div className="prl-legend-head__meta">
                <Chip tone={BAND_TONE[decisionQuality.band]} glyph={BAND_GLYPH[decisionQuality.band]}>
                  {BAND_WORD[decisionQuality.band]}
                </Chip>
              </div>
              <Metric
                decimals={EV_DECIMALS}
                format="units"
                label="Expected value given up"
                note={`Against the Coach’s reading at each decision. ${bandScaleNote(bigBlind)}`}
                size="lg"
                value={shortfall(decisionQuality.evGivenUp)}
              />
            </>
          ) : null}
          <p>{decisionQuality.note}</p>
        </Panel>
      </section>

      {comparison.outcomeVersusQualityNote === null ? null : (
        <Callout tone="insight" title="The result and the reasoning point in opposite directions">
          <p>{comparison.outcomeVersusQualityNote}</p>
        </Callout>
      )}

      <section className="prl-legend-section">
        <h2>Decision by decision</h2>
        <p className="prl-prose">
          Every decision in the hand, in order. Yours are marked "you" and have a coloured edge. The sample
          hand also shows how likely each of the model's actions was. Your own hands do not record that.
        </p>
        <ol className="prl-legend-decisions">
          {comparison.decisions.map((decision) => (
            <DecisionBlock decision={decision} key={decision.sequence} />
          ))}
        </ol>
      </section>
    </div>
  );
}
