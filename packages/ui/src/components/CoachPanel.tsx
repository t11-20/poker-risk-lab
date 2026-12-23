/**
 * The Coach panel. It renders a `CoachReport`, and every number a learner sees comes through here.
 *
 * Always visible, never collapsible: the equity with its method and interval, the pot odds and
 * break-even equity, the suggestion with its confidence, the assumptions and the uncertainty note.
 * An assumption one click away is an assumption nobody reads. Detail (the EV table, outs card by card,
 * explanatory prose, derivations, teaching notes, what would change the reading, every opponent's
 * share past the second) goes in `<details>`, which works without JavaScript.
 *
 * Rules:
 * 1. The method chip is unconditional, with an `=` or `≈` glyph so it survives without colour.
 * 2. A Monte Carlo figure always carries its interval, or a warning that it has none.
 * 3. The suggestion is never called "correct", "optimal", "best", "GTO" or "solved". Low confidence
 *    is shown as prominently as high, and the disclaimer under it is part of the component.
 * 4. Clean and dirty outs differ by swatch, count and words, never by colour alone.
 * 5. Every figure rendered as a percentage passes a range check (`../probability.ts`) before it reaches
 *    a formatter, independently of the producer, because a report arrives as plain JSON past caches and
 *    fixtures. Prose fields are the producer's job.
 * 6. A count is called "outs" only where `countsAsOuts` (`../outs-count.ts`) says a card could be one.
 *
 * The panel emits `h2` and `h3`, never `h1`. The reading comes first, as one plain sentence with its
 * confidence and disclaimer, and the figures it rests on stay open below it.
 */

import type {
  ActionCandidate,
  CoachReport,
  CoachSuggestion,
  EquitySummary,
  OutsBreakdown,
  PotOddsSummary,
  StackContext,
} from '@prl/contracts';
import {
  callIsAllIn,
  LIVE_COACH_POLICY,
  plainLineOf,
  readsFromStartingGuide,
  suggestedCandidate,
} from '@prl/poker-math';
import { type ReactElement, type ReactNode, useId } from 'react';
import { type SizingContext, sizeButtonsLine } from '../bet-sizing.ts';
import { parseCardText } from '../cards.ts';
import { cx } from '../cx.ts';
/**
 * `formatPercent` is deliberately not imported. Every percentage goes through `formatProbability`,
 * which returns `null` for a value that is not a probability (rule 5).
 */
import {
  describeSpr,
  formatChips,
  formatHalfWidth,
  formatOdds,
  formatPoints,
  formatSignedUnits,
  formatUnits,
  pluralise,
} from '../format.ts';
import { withKeys } from '../keys.ts';
import {
  countsAsOuts,
  type NoOuts,
  noOutsBecause,
  type OutsStanding,
  type OutsWithheld,
  outsStandingOf,
  outsWithheldBecause,
} from '../outs-count.ts';
import {
  formatProbability,
  isProbabilityDifference,
  isProbabilityFraction,
  isProbabilityPoints,
  NOT_A_PROBABILITY,
} from '../probability.ts';
import { SPLIT_POTS, UI_LABELS, UI_TIPS } from '../tips.ts';
import { AssumptionList } from './AssumptionList.tsx';
import { Callout } from './Callout.tsx';
import { Chip } from './Chip.tsx';
import { CoachJumpBar } from './CoachJumpBar.tsx';
import { EquityBar } from './EquityBar.tsx';
import { Formula } from './Formula.tsx';
import { Metric } from './Metric.tsx';
import { PlayingCard } from './PlayingCard.tsx';
import { StatTile } from './StatTile.tsx';
import { Tip } from './Tip.tsx';
import { METHOD_CHIP, UncertaintyNote } from './UncertaintyNote.tsx';

export interface CoachPanelProps {
  readonly report: CoachReport;
  readonly title?: string;
  readonly className?: string;
  readonly unnestOnPhone?: boolean;
  /** What the spot turns on that chips do not count. Set, the reading says it counts chips only. */
  readonly uncounted?: string | undefined;
  /** What the page's `ActionBar` sizes from. Set only beside one, so the reading can name its button. */
  readonly sizing?: SizingContext | undefined;
}

const ACTION_WORD: Readonly<Record<ActionCandidate['action'], string>> = {
  fold: 'Fold',
  check: 'Check',
  call: 'Call',
  bet: 'Bet',
  raise: 'Raise',
};

const CONFIDENCE_WORD: Readonly<Record<CoachSuggestion['confidence'], string>> = {
  low: 'low confidence',
  moderate: 'moderate confidence',
  reasonable: 'reasonable confidence',
};

interface RefusedFigureProps {
  readonly label: string;
  /** The figure as the reader would name it, e.g. "your share of the pot". */
  readonly what: string;
}

/**
 * Stands where a figure that was not a probability would have been. The label stays. The offending
 * value is never printed, not even in an attribute (`test/coach-panel-render.test.ts` scans both).
 * It says "not a probability" rather than a dash, because the figure arrived and was rejected.
 */
function RefusedFigure({ label, what }: RefusedFigureProps): ReactElement {
  return (
    <StatTile
      label={label}
      value={NOT_A_PROBABILITY}
      note={`A probability has to sit between 0% and 100%. The value this report carried for ${what} does not, so it is not shown.`}
    />
  );
}

/** Sign class for an EV. Near-zero is its own case: `+0.0` reads as a win. */
function evSign(ev: number): 'positive' | 'negative' | 'neutral' {
  if (!Number.isFinite(ev) || Math.abs(ev) < 0.005) return 'neutral';
  return ev > 0 ? 'positive' : 'negative';
}

function evTone(ev: number): 'favourable' | 'adverse' | 'neutral' {
  const sign = evSign(ev);
  if (sign === 'positive') return 'favourable';
  if (sign === 'negative') return 'adverse';
  return 'neutral';
}

function OutCard({ text }: { readonly text: string }): ReactElement {
  const card = parseCardText(text);
  if (card === null) return <Chip mono>{text}</Chip>;
  return <PlayingCard card={card} size="sm" />;
}

interface OutsBucketProps {
  readonly kind: 'clean' | 'dirty';
  readonly count: number;
  /** The consequence sentence changes with it, because a blank does not improve two pair. */
  readonly standing: OutsStanding;
  /** On the turn the card counted is the river, so nothing comes after it to take the pot back. */
  readonly street: string;
}

/** What a bucket's cards do. None for a report that does not say whether they are outs. */
function bucketMeaning(kind: 'clean' | 'dirty', standing: OutsStanding, street: string): string | null {
  if (standing === 'unknown') return null;
  if (standing !== 'ahead') {
    return kind === 'clean'
      ? 'After these you are at least a 9-in-10 favourite against the range assumed below.'
      : 'These improve your hand but can still lose — the same card can complete a better hand for an opponent.';
  }
  if (kind === 'clean') return 'After these you are far ahead of the range assumed below.';
  return street === 'turn'
    ? 'After these you are the favourite but not safe — on each, a hand in the range assumed below beats or ties you.'
    : 'After these you are the favourite but not safe. A hand in the range assumed below can still beat ' +
        'or tie you by the river.';
}

/** Rule 4. The card faces are in the collapsible breakdown. The count is what a decision needs. */
function OutsBucket({ kind, count, standing, street }: OutsBucketProps): ReactElement {
  const meaning = bucketMeaning(kind, standing, street);
  return (
    <div className={cx('prl-outs__bucket', `prl-outs__bucket--${kind}`)}>
      <div className="prl-outs__bucket-head">
        <span className="prl-outs__swatch" aria-hidden="true" />
        <span className="prl-outs__bucket-label">{kind === 'clean' ? 'Clean' : 'Dirty'}</span>
      </div>
      <p className="prl-outs__count">{pluralise(count, 'card')}</p>
      {meaning === null ? null : <p className="prl-outs__meaning">{meaning}</p>}
    </div>
  );
}

interface OutsSectionProps {
  readonly outs: OutsBreakdown | null;
  /** What a zero means. Whether there is an outs count at all is `outs.standing` (`../outs-count.ts`). */
  readonly equity: EquitySummary;
  readonly street: string;
  readonly opponents: number;
}

function outsWithheldProse(reason: OutsWithheld | null, opponents: number): string {
  switch (reason) {
    case 'no-board-yet':
      return 'Outs are counted against the board, and no board has been dealt yet.';
    case 'board-complete':
      return 'The board is complete, so no card is still to come that could be an out.';
    case 'several-opponents':
      return (
        `Outs are counted against a single opponent, and ${opponents} opponents are still in this hand. ` +
        'A card that puts you ahead of one of them can still leave you behind another.'
      );
    case null:
      return '';
  }
}

/** A zero read as a count is "Outs — 0 cards in total", which says nothing about why. */
const NO_OUTS_TEXT: Readonly<Record<NoOuts, { readonly heading: string; readonly lead: string }>> = {
  'drawing-dead': {
    heading: 'Outs — none, you are drawing dead',
    lead: 'No card that can come wins or splits this pot for you against the range assumed below.',
  },
  'split-at-best': {
    heading: 'Outs — none, a split is the best you can make',
    lead:
      'No card that can still come puts you ahead of the range assumed below. ' +
      'The most you can win is a share of a split pot.',
  },
  'no-single-card': {
    heading: 'Outs — none, no single card puts you ahead',
    lead:
      'An out has to bring you to more than an even share of this pot on its own, and no card that can ' +
      'come next does that against the range assumed below.',
  },
};

/**
 * Rule 6. `countsAsOuts` picks the heading at the render boundary, whatever the report's own prose
 * claims. The counts survive a refusal because they are true. Only the word and the sum are withheld.
 */
function OutsSection({ outs, equity, street, opponents }: OutsSectionProps): ReactElement {
  if (outs === null) {
    const why = outsWithheldProse(outsWithheldBecause(street, opponents), opponents);
    return (
      <section className="prl-coach__section">
        <h3 className="prl-coach__section-heading">Outs</h3>
        <p className="prl-coach__prose">{`No outs breakdown for this spot. ${why}`.trim()}</p>
      </section>
    );
  }
  const standing = outsStandingOf(outs);
  const areOuts = countsAsOuts(outs);
  const none = areOuts && outs.total === 0 ? NO_OUTS_TEXT[noOutsBecause(equity)] : null;
  // Unknown says only what the report's own explanation below it says, so the two cannot disagree.
  let heading = 'Outs';
  if (none !== null) heading = none.heading;
  else if (areOuts) heading = `Outs — ${pluralise(outs.total, 'card')} in total`;
  else if (standing === 'ahead') heading = 'Outs — no outs count for this spot';
  return (
    <section className="prl-coach__section">
      <h3 className="prl-coach__section-heading">{heading}</h3>
      {none === null ? null : <p className="prl-coach__prose">{none.lead}</p>}
      <div className="prl-outs__buckets">
        <OutsBucket kind="clean" count={outs.clean} standing={standing} street={street} />
        <OutsBucket kind="dirty" count={outs.dirty} standing={standing} street={street} />
      </div>
      <Disclose summary={standing === 'ahead' ? 'Why there is no outs count' : 'Which cards, and why'}>
        {standing === 'ahead' ? (
          <p className="prl-coach__prose">
            Your hand is already ahead, so there are no outs to count. The two numbers above are the cards
            after which you are the favourite.
          </p>
        ) : null}
        <p className="prl-coach__prose">{outs.explanation}</p>
      </Disclose>
    </section>
  );
}

interface EquitySectionProps {
  readonly id: string;
  readonly equity: EquitySummary;
  /** Pre-formatted `± 0.35 points`, or `null` when the report carried no half-width. */
  readonly interval: string | null;
  /** Equity minus break-even, as a fraction (§6.5). */
  readonly surplus: number;
  /** No single break-even, so no margin over it either. */
  readonly splitAcrossPots: boolean;
  /** The guide does not set the share against the price, so no margin is shown for its reading. */
  readonly guided: boolean;
}

/**
 * The delta's preposition, so a call not priced in never reads "▼ −27.0 points over". Decided at
 * `Metric`'s one-decimal precision, so a margin that rounds to 0.0 reads "at".
 */
function surplusPreposition(surplus: number): 'over' | 'under' | 'at' {
  if (Number((Math.abs(surplus) * 100).toFixed(1)) === 0) return 'at';
  return surplus > 0 ? 'over' : 'under';
}

function EquitySection({
  id,
  equity,
  interval,
  surplus,
  splitAcrossPots,
  guided,
}: EquitySectionProps): ReactElement {
  const method = METHOD_CHIP[equity.method];
  const intervalProps = interval === null ? {} : { interval };

  /**
   * Rule 5 for the delta. A difference of probabilities is legitimately negative, so it uses
   * `isProbabilityDifference`. Checked apart from the equity, so one bad delta keeps the headline.
   */
  const deltaProps = splitAcrossPots
    ? { note: SPLIT_POTS.equity }
    : !guided && isProbabilityDifference(surplus)
      ? { delta: { value: surplus, label: `${surplusPreposition(surplus)} break-even` } }
      : {};

  return (
    // The tip in the head explains the share below it, so the whole section is its subject.
    <section
      id={id}
      tabIndex={-1}
      className="prl-coach__section prl-coach__section--equity"
      data-tip-subject=""
    >
      {/* The chip and its tip share a row, so the head keeps two items for `space-between`. */}
      <div className="prl-coach__section-head">
        <h3 className="prl-coach__section-heading">Equity</h3>
        <div className="prl-tip-row">
          <Chip className="prl-coach__method" tone={method.tone} glyph={method.glyph}>
            {method.label}
          </Chip>
          <Tip tip={UI_TIPS.method} />
        </div>
      </div>

      {/* Rule 5. `Metric` formats internally, so the check happens before it gets the value. */}
      {isProbabilityFraction(equity.heroEquity) ? (
        <Metric
          label={UI_LABELS.heroShare}
          tip={UI_TIPS.heroShare}
          value={equity.heroEquity}
          format="percent"
          size="lg"
          countUp
          {...intervalProps}
          {...deltaProps}
        />
      ) : (
        <RefusedFigure label={UI_LABELS.heroShare} what={UI_LABELS.heroShare.toLowerCase()} />
      )}

      <EquityBar players={equity.perPlayer} label="Equity by player" />
    </section>
  );
}

/**
 * `potOdds.pot` is the pot hero can win, below `potTotal` when hero is all-in for less than the bet.
 * The tile names both, so the panel never shows two pot sizes that seem to contradict.
 */
function PriceSection({
  id,
  potOdds,
  potTotal,
  outOfReach,
}: {
  readonly id: string;
  readonly potOdds: PotOddsSummary;
  readonly potTotal: number;
  readonly outOfReach: CoachReport['outOfReach'];
}): ReactElement {
  const beyondReach = potTotal - potOdds.pot;
  return (
    <section id={id} tabIndex={-1} className="prl-coach__section prl-coach__section--price">
      <h3 className="prl-coach__section-heading">The price</h3>

      {/* Side by side when they fit. A tile (a refusal, or nothing to call) takes the whole row. */}
      <div className="prl-price__figures">
        {/*
          No `countUp`. The pot, the equity and the suggested EV already announce a change, and break-even
          moves with the price, so counting it would announce the same event a fourth time. No note: its
          tip and the summary under this section already say what break-even means.
        */}
        {potOdds.splitAcrossPots === true ? (
          <StatTile label={UI_LABELS.breakEven} tip={UI_TIPS.breakEven} value={SPLIT_POTS.breakEven} />
        ) : isProbabilityFraction(potOdds.breakEvenEquity) ? (
          <Metric
            label={UI_LABELS.breakEven}
            tip={UI_TIPS.breakEven}
            value={potOdds.breakEvenEquity}
            format="percent"
            size="md"
          />
        ) : (
          <RefusedFigure label={UI_LABELS.breakEven} what={`the ${UI_LABELS.breakEven.toLowerCase()}`} />
        )}

        {/*
          `oddsRatio` is `number | null`. A price is a `Metric` with no unit, since `formatOdds` already
          says "to 1". With nothing to call it is a sentence in a `StatTile`. Never "0 to 1" or "null".
        */}
        {potOdds.oddsRatio === null ? (
          <StatTile
            label="Price of the call"
            tip={UI_TIPS.potOdds}
            value={formatOdds(potOdds.oddsRatio)}
            note="Nothing to call, so any chance of winning is enough to see the next card."
          />
        ) : (
          <Metric
            label="Price of the call"
            tip={UI_TIPS.potOdds}
            value={potOdds.oddsRatio}
            format="odds"
            size="sm"
          />
        )}
      </div>

      <StatTile
        label="Pot and price"
        value={
          beyondReach > 0
            ? `${formatChips(potOdds.pot)} of the ${formatChips(potTotal)} in the pot, ${formatChips(potOdds.toCall)} to call`
            : `${formatChips(potOdds.pot)} in the pot, ${formatChips(potOdds.toCall)} to call`
        }
        {...(beyondReach > 0
          ? {
              note: `You are all-in for less than the bet, so ${formatUnits(beyondReach)} is ${outOfReach === 'uncalled' ? 'the part of the bet you cannot match, which goes back to the bettor uncalled' : 'a side pot you are not in'}. Every figure on this panel is against the ${formatUnits(potOdds.pot)} you can win.`,
            }
          : {})}
      />

      <p className="prl-coach__prose">{priceSummaryOf(potOdds) ?? potOdds.explanation}</p>
    </section>
  );
}

/** `null` from an API older than the field, and the panel then shows the full working in its place. */
function priceSummaryOf(potOdds: PotOddsSummary): string | null {
  return typeof potOdds.summary === 'string' && potOdds.summary !== '' ? potOdds.summary : null;
}

/** A depth band is untrue once no bet can follow: every opponent is all in, or hero's own call is. */
const NO_MORE_BETTING: Readonly<Record<'opponents' | 'hero', string>> = {
  opponents: 'Every opponent is all in, so no bet can follow this one.',
  hero: 'Calling puts in the rest of your stack, so you cannot bet after it.',
};

function StackSection({
  stack,
  callIsAllIn,
}: {
  readonly stack: StackContext;
  readonly callIsAllIn: boolean;
}): ReactElement {
  const spr = describeSpr(stack.spr);
  const noMoreBetting = stack.effectiveStack === 0 ? 'opponents' : callIsAllIn ? 'hero' : null;
  return (
    <section className="prl-coach__section">
      <h3 className="prl-coach__section-heading">Stack context</h3>
      <Metric
        label="Effective stack"
        tip={UI_TIPS.effectiveStack}
        value={stack.effectiveStack}
        format="units"
        size="md"
      />
      {noMoreBetting !== null ? (
        <StatTile
          label="Stack-to-pot ratio"
          tip={UI_TIPS.stackToPot}
          value="No more betting"
          note={NO_MORE_BETTING[noMoreBetting]}
        />
      ) : (
        // No pot-sized-bet tile: a pot-sized bet asks a caller for a third on every hand.
        <StatTile label="Stack-to-pot ratio" tip={UI_TIPS.stackToPot} value={spr.label} note={spr.meaning} />
      )}
      <Disclose summary="What this depth means for the decision">
        <p className="prl-coach__prose">{stack.explanation}</p>
      </Disclose>
    </section>
  );
}

/**
 * The EV table scrolls sideways on a narrow screen, so its container is a tab stop. axe
 * `scrollable-region-focusable` (WCAG 2.1.1) requires that, and it outranks `noNoninteractiveTabindex`.
 * The `aria-label` names the stop. Block-display rows were rejected, because they drop the table role.
 */
const EV_TABLE_LABEL = 'Expected value of each action. Scrolls sideways on a narrow screen.';

function CandidateTable({ candidates }: { readonly candidates: readonly ActionCandidate[] }): ReactElement {
  const keyed = withKeys(
    candidates.map((candidate) => `${candidate.action}-${candidate.to ?? 'na'}`),
    'candidate',
  );

  if (candidates.length === 0) {
    return <p className="prl-coach__prose">No candidate actions were reported for this spot.</p>;
  }

  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: axe scrollable-region-focusable (WCAG 2.1.1) requires it; see this function's comment
    <section className="prl-candidates" tabIndex={0} aria-label={EV_TABLE_LABEL}>
      <table className="prl-candidates__table">
        <caption>What each choice wins or loses on average, with folding as zero.</caption>
        <thead>
          <tr>
            <th scope="col">Action</th>
            <th scope="col">Costs</th>
            <th scope="col">Worth (EV)</th>
            <th scope="col">Working</th>
          </tr>
        </thead>
        <tbody>
          {candidates.map((candidate, position) => {
            const key = keyed[position]?.key ?? candidate.action;
            // Rule 5. Both extras are assumptions stated as probabilities.
            const extras: string[] = [];
            if (candidate.foldEquityAssumed !== undefined) {
              const folds = formatProbability(candidate.foldEquityAssumed);
              extras.push(
                folds === null
                  ? 'the fold rate is not a probability, so it is not stated'
                  : `assumes opponents ${candidate.foldEquityAssumed === 0 ? 'never fold' : `fold ${folds} of the time`}`,
              );
            }
            if (candidate.potShareIfCalled !== undefined) {
              const share = formatProbability(candidate.potShareIfCalled);
              extras.push(
                share === null
                  ? 'the pot share this line assumes when called is not a probability, so it is not stated'
                  : `wins ${share} of the pot when called`,
              );
            }
            return (
              <tr key={key}>
                <th className="prl-candidates__action" scope="row">
                  {ACTION_WORD[candidate.action]}
                  {/* A call's `to` is the street total; Costs says what it takes, as its button does. */}
                  {candidate.action === 'call'
                    ? allInWords(candidate, ' all in')
                    : candidate.to === undefined
                      ? ''
                      : ` to ${formatUnits(candidate.to)}${allInWords(candidate, ', all in')}`}
                </th>
                <td className="prl-candidates__cost">{formatUnits(candidate.cost)}</td>
                <td className="prl-candidates__ev" data-sign={evSign(candidate.ev)}>
                  {formatSignedUnits(candidate.ev, { decimals: 1 })}
                </td>
                <td className="prl-candidates__derivation">
                  {candidate.derivation}
                  {extras.length === 0 ? '' : ` (${extras.join('; ')})`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** Names an all-in reading as all in, as the table's button does on its second line. */
function allInWords(candidate: ActionCandidate | null, words: string): string {
  return candidate?.allIn === true ? words : '';
}

const WORTH_LABEL = 'What this choice is worth';
const WORTH_TABLE = 'What each choice is worth';

interface SuggestionBlockProps {
  readonly id: string;
  readonly suggestion: CoachSuggestion;
  readonly candidate: ActionCandidate | null;
  readonly uncounted: string | undefined;
  readonly sizing: SizingContext | undefined;
}

function readingLabel(guide: boolean, uncounted: string | undefined): string {
  if (uncounted !== undefined) return 'Counting chips only';
  return guide ? 'Starting guide' : 'One reading of this spot';
}

/** Before the plain line, whose "Call" would otherwise contradict a scenario that folds. */
function UncountedNote({ uncounted }: { readonly uncounted: string | undefined }): ReactElement | null {
  if (uncounted === undefined) return null;
  return (
    <p className="prl-suggestion__plain">
      {`The scenario folds because of ${uncounted}, which this does not count.`}
    </p>
  );
}

function SizeButtonsNote({
  suggestion: { action, sizeRange },
  sizing,
}: Pick<SuggestionBlockProps, 'suggestion' | 'sizing'>): ReactElement | null {
  if (sizing === undefined || sizeRange === undefined || (action !== 'bet' && action !== 'raise'))
    return null;
  const line = sizeButtonsLine(sizeRange, sizing);
  return line === null ? null : <p className="prl-suggestion__reason">{line}</p>;
}

function SuggestionBlock({
  id,
  suggestion,
  candidate,
  uncounted,
  sizing,
}: SuggestionBlockProps): ReactElement {
  const changes = withKeys(suggestion.whatWouldChangeIt, 'change');
  const range = suggestion.sizeRange;
  // A bet or raise range is street totals, so "to"; a bare span reads as a raise from one figure to the other.
  const sized = range !== undefined && (suggestion.action === 'bet' || suggestion.action === 'raise');
  const guide = readsFromStartingGuide({ suggestion });
  const plain = plainLineOf({ suggestion });

  return (
    <div id={id} tabIndex={-1} className="prl-suggestion">
      <div className="prl-suggestion__head">
        {/* Never "the correct play". This wording is a product requirement. */}
        <span className="prl-suggestion__label">{readingLabel(guide, uncounted)}</span>
        <p className="prl-suggestion__action">
          {ACTION_WORD[suggestion.action]}
          {/* A range, because one figure claims false precision. Equal ends (often all-in) print once. */}
          {/* A call reads its cost, as its button does: its range is the street total it reaches. */}
          {suggestion.action === 'call'
            ? candidate === null
              ? ''
              : `${allInWords(candidate, ' all in')} — ${formatUnits(candidate.cost)}`
            : !sized
              ? ''
              : range.min === range.max
                ? ` to ${formatUnits(range.min)}${allInWords(candidate, ', all in')}`
                : ` to ${formatChips(range.min)}–${formatUnits(range.max)}`}
        </p>
        <span className="prl-suggestion__confidence" data-confidence={suggestion.confidence}>
          {`${CONFIDENCE_WORD[suggestion.confidence]}${uncounted === undefined ? '' : ', in chips'}`}
        </span>
      </div>

      <SizeButtonsNote suggestion={suggestion} sizing={sizing} />
      <UncountedNote uncounted={uncounted} />
      {plain === null ? null : <p className="prl-suggestion__plain">{plain}</p>}
      <p className="prl-suggestion__disclaimer">
        A suggestion based on the assumptions below, not a claim about the best play. Different assumptions
        about your opponent give different answers.
      </p>

      {guide ? (
        <StatTile
          className="prl-suggestion__ev"
          label={WORTH_LABEL}
          value="No units figure"
          note={`The figures under "${WORTH_TABLE}" assume nobody bets again and each opponent holds a top ${LIVE_COACH_POLICY.range.percent}% hand. That is too rough here.`}
        />
      ) : candidate === null ? null : (
        <Metric
          className="prl-suggestion__ev"
          label={WORTH_LABEL}
          tip={UI_TIPS.expectedValue}
          value={candidate.ev}
          format="units"
          decimals={1}
          size="md"
          tone={evTone(candidate.ev)}
          countUp
          {...(candidate.action === 'fold'
            ? {}
            : {
                note:
                  `${formatSignedUnits(candidate.ev, { decimals: 1 })} compared with folding, and ` +
                  `${formatUnits(candidate.cost)} to take it.`,
              })}
        />
      )}

      {!guide && sized && range.min !== range.max && candidate?.to !== undefined ? (
        <p className="prl-suggestion__reason">
          {`${suggestion.action === 'bet' ? 'Betting' : 'Raising to'} ${formatChips(candidate.to)} is worth the most of the sizes from ${formatChips(range.min)} to ${formatUnits(range.max)}, and each other size is within one big blind of it.`}
        </p>
      ) : null}

      <p className="prl-suggestion__reason">{suggestion.reason}</p>

      {changes.length === 0 ? null : (
        <Disclose summary={`What would change this (${pluralise(changes.length, 'factor')})`}>
          <ul className="prl-suggestion__changes">
            {changes.map((entry) => (
              <li key={entry.key}>{entry.value}</li>
            ))}
          </ul>
        </Disclose>
      )}
    </div>
  );
}

interface DiscloseProps {
  readonly summary: string;
  readonly children: ReactNode;
}

function Disclose({ summary, children }: DiscloseProps): ReactElement {
  return (
    <details className="prl-disclose">
      <summary className="prl-disclose__summary">{summary}</summary>
      <div className="prl-disclose__body">{children}</div>
    </details>
  );
}

/**
 * The rule-of-2-and-4 line. `rule.estimate` is a fraction and `errorPoints` is already in points, so
 * swapping their formatters is the bug in either direction.
 * Three cases that must not share a sentence: `null` (the engine declined the shortcut), a figure that
 * is not a probability (the panel withholds it), and a real figure. `rule.note` is left out of the
 * second case, because it could restate the impossible percentage.
 */
function RuleOfThumbLine({ rule }: { readonly rule: EquitySummary['ruleOfThumb'] }): ReactElement {
  if (rule === null) {
    return (
      <p className="prl-coach__prose">
        No rule-of-thumb comparison for this spot. The rule of 2 and 4 is a shortcut for a draw with clean
        outs still to come, and it is only shown where all three of those hold — the notes below say which one
        does not.
      </p>
    );
  }

  const estimate = formatProbability(rule.estimate);
  const error = isProbabilityPoints(rule.errorPoints) ? formatPoints(Math.abs(rule.errorPoints)) : null;

  if (estimate === null || error === null) {
    return (
      <p className="prl-coach__prose">
        The rule-of-thumb comparison is being withheld for this spot. A figure arrived for it, but it is not a
        probability — the shortcut cannot estimate a chance below 0% or above 100%, and it cannot be wrong by
        more than the whole range — so this panel is not repeating it. Every figure in this panel is checked
        the same way; this is one that did not pass.
      </p>
    );
  }

  return (
    <p className="prl-coach__prose">
      {`The rule of 2 and 4 estimates ${estimate}, which is off by ${error}. ${rule.note}`}
    </p>
  );
}

export function CoachPanel(props: CoachPanelProps): ReactElement {
  const { report, title = 'Coach analysis', className, unnestOnPhone = false, uncounted, sizing } = props;
  const equity = report.equity;
  const interval = report.uncertainty.confidenceInterval;
  const reportedHalfWidth = equity.confidenceHalfWidthPoints ?? interval?.halfWidthPoints ?? null;
  const isSampled = equity.method === 'monte-carlo';

  /**
   * Rule 5 for the error bar. A half-width is in points, so beyond ±100 it describes nothing. A refused
   * interval becomes `null` and takes the no-error-bar path, and the callout says which absence it is.
   */
  const halfWidth =
    reportedHalfWidth !== null && isProbabilityPoints(reportedHalfWidth) ? reportedHalfWidth : null;
  const intervalWasRefused = reportedHalfWidth !== null && halfWidth === null;

  const intervalText = halfWidth === null ? null : formatHalfWidth(halfWidth);

  const outs = report.outs;
  const notes = withKeys(report.teachingNotes, 'teaching-note');
  const rule = equity.ruleOfThumb;
  const suggested = suggestedCandidate(report);
  // Per instance, because `/legends/compare` and a review can hold more than one panel.
  const idPrefix = `coach-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const ids = {
    equity: `${idPrefix}-equity`,
    price: `${idPrefix}-price`,
    reading: `${idPrefix}-reading`,
    depth: `${idPrefix}-depth`,
    details: `${idPrefix}-details`,
  };

  return (
    <div className={cx('prl-coach', className)} data-unnest-on-phone={unnestOnPhone || undefined}>
      {/*
        A `<div>`, not a `<header>`, which outside a sectioning element maps to a second `banner`
        landmark (axe `landmark-unique`). Pages own landmarks.
      */}
      <div className="prl-coach__header">
        <h2 className="prl-coach__title">{title}</h2>
        {/* The street only: the pot and the price are on the table, the action bar and in The price. */}
        <p className="prl-coach__summary">
          {report.street === 'preflop' ? 'Before the flop' : `On the ${report.street}`}
        </p>
      </div>

      <CoachJumpBar
        items={[
          { id: ids.reading, label: 'Reading' },
          { id: ids.equity, label: 'Equity' },
          { id: ids.price, label: 'Price' },
          { id: ids.depth, label: 'Depth' },
          { id: ids.details, label: 'Details' },
        ]}
      />

      {isSampled && halfWidth === null ? (
        <Callout tone="warning" title="This equity was sampled without an error bar">
          {intervalWasRefused
            ? 'The figure below came from Monte Carlo sampling. Its interval is not shown, because it is wider than 0% to 100%. Read the figure as approximate, by an unknown amount.'
            : 'The figure below came from Monte Carlo sampling, but no confidence interval was reported with it. Read it as approximate: a sampled number without an interval cannot tell you how far from the truth it might be.'}
        </Callout>
      ) : null}

      <SuggestionBlock
        id={ids.reading}
        suggestion={report.suggestion}
        candidate={suggested}
        uncounted={uncounted}
        sizing={sizing}
      />

      <div className="prl-coach__grid">
        <EquitySection
          id={ids.equity}
          equity={equity}
          interval={intervalText}
          surplus={report.potOdds.equitySurplus}
          splitAcrossPots={report.potOdds.splitAcrossPots === true}
          guided={readsFromStartingGuide(report)}
        />
        <PriceSection
          id={ids.price}
          potOdds={report.potOdds}
          potTotal={report.potTotal}
          outOfReach={report.outOfReach}
        />
      </div>

      <div id={ids.depth} tabIndex={-1} className="prl-coach__grid">
        <OutsSection
          outs={outs}
          equity={equity}
          street={report.street}
          opponents={equity.perPlayer.length - 1}
        />
        <StackSection stack={report.stackContext} callIsAllIn={callIsAllIn(report.candidates)} />
      </div>

      <div id={ids.details} tabIndex={-1} className="prl-coach__disclosures">
        <Disclose summary={`${WORTH_TABLE} (${pluralise(report.candidates.length, 'choice')})`}>
          <CandidateTable candidates={report.candidates} />
        </Disclose>

        {/* Rule 6 again. This summary also puts a number next to the word "outs". */}
        {outs === null ? null : (
          <Disclose
            summary={
              countsAsOuts(outs)
                ? `Outs, card by card (${pluralise(outs.total, 'card')})`
                : `Clean and dirty cards, one by one (${pluralise(outs.total, 'card')})`
            }
          >
            <div className="prl-outs__lists">
              <div className="prl-outs__list">
                <span className="prl-label">{`Clean — ${pluralise(outs.clean, 'card')}`}</span>
                <ul className="prl-outs__cards">
                  {withKeys(outs.cleanCards, 'outs-clean').map((entry) => (
                    <li key={entry.key}>
                      <OutCard text={entry.value} />
                    </li>
                  ))}
                </ul>
              </div>
              <div className="prl-outs__list">
                <span className="prl-label">{`Dirty — ${pluralise(outs.dirty, 'card')}`}</span>
                <ul className="prl-outs__cards">
                  {withKeys(outs.dirtyCards, 'outs-dirty').map((entry) => (
                    <li key={entry.key}>
                      <OutCard text={entry.value} />
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </Disclose>
        )}

        <Disclose summary="How these figures are derived">
          {priceSummaryOf(report.potOdds) === null ? null : (
            <p className="prl-coach__prose">{report.potOdds.explanation}</p>
          )}
          <Formula
            expression="break-even equity = call / (pot + call)"
            explanation="Calling costs the call and wins the pot plus the call. Break even is where those balance, which is why a bigger bet demands more equity."
          />
          <Formula
            expression="stack-to-pot ratio = effective stack / pot"
            explanation="How many pots' worth of chips are left to bet. A small number means you may be all in this round."
          />
          <RuleOfThumbLine rule={rule} />
          <p className="prl-coach__prose">
            {`Equity came from ${
              isSampled
                ? `Monte Carlo sampling of ${pluralise(equity.trials, 'run')}`
                : `exact enumeration of ${pluralise(equity.trials, 'showdown')}`
            }. ${
              intervalText === null
                ? 'No interval was reported with it.'
                : `The interval beside the figure, ${intervalText}, is the sampling error at the level stated below.`
            }`}
          </p>
        </Disclose>

        {notes.length === 0 ? null : (
          <Disclose summary={`Worth noticing here (${pluralise(notes.length, 'note')})`}>
            <ul className="prl-coach__list">
              {notes.map((entry) => (
                <li key={entry.key}>{entry.value}</li>
              ))}
            </ul>
          </Disclose>
        )}
      </div>

      {/* Neither can be collapsed. See the top of this file. */}
      <AssumptionList items={report.assumptions} headingLevel={3} tip={UI_TIPS.assumedHands} />
      <UncertaintyNote note={report.uncertainty} headingLevel={3} tip={UI_TIPS.marginOfError} />
    </div>
  );
}
