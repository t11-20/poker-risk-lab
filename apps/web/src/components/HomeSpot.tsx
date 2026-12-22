/**
 * The hand on the home page. The reader folds or calls, then the same call is dealt out twice.
 * The choice is two native radios and `home.css` opens the answer with `:has()`, so it needs no script.
 */

import { formatChips, formatPercent, PlayingCard } from '@prl/ui';
import Link from 'next/link';
import type { CSSProperties, ReactElement } from 'react';
import type { HomeSpot as Spot } from '@/lib/home-spot.ts';
import { lessonHref } from '@/lib/learn-data.ts';

const TO_COME = ['turn', 'river'] as const;

export function HomeSpot({ spot }: { readonly spot: Spot }): ReactElement {
  const pays = spot.have > spot.need;
  const choices = [
    { value: 'fold', label: 'Fold' },
    { value: 'call', label: `Call ${formatChips(spot.toCall)}` },
  ] as const;
  // Custom properties, so the stylesheet owns how a share is drawn.
  const barStyle = {
    '--prl-spot-have': `${(spot.have * 100).toFixed(2)}%`,
    '--prl-spot-need': `${(spot.need * 100).toFixed(2)}%`,
  } as CSSProperties;
  return (
    <div className="prl-spot">
      <div className="prl-spot__table">
        <div className="prl-spot__hand prl-spot__hand--theirs">
          <p className="prl-spot__who">Their hand, face up</p>
          <div className="prl-spot__cards">
            {spot.theirs.map((card) => (
              <PlayingCard card={card} key={card} size="md" />
            ))}
          </div>
        </div>

        <div className="prl-spot__board">
          <p className="prl-spot__who">The flop</p>
          <div className="prl-spot__cards">
            {spot.board.map((card) => (
              <PlayingCard card={card} key={card} size="md" />
            ))}
            {TO_COME.map((street) => (
              <span aria-hidden="true" className="prl-spot__slot" key={street} />
            ))}
          </div>
        </div>

        <div className="prl-spot__hand prl-spot__hand--yours">
          <p className="prl-spot__who">Your hand</p>
          <div className="prl-spot__cards">
            {spot.yours.map((card) => (
              <PlayingCard card={card} key={card} size="lg" />
            ))}
          </div>
        </div>
      </div>

      <fieldset className="prl-spot__choice">
        <legend className="prl-spot__question">
          They bet {formatChips(spot.toCall)}. The pot is now {formatChips(spot.pot)}. What do you do?
        </legend>
        <div className="prl-spot__options">
          {choices.map(({ value, label }) => (
            <label className="prl-spot__option" key={value}>
              <input
                className="prl-spot__radio prl-visually-hidden"
                name="home-spot"
                type="radio"
                value={value}
              />
              <span className="prl-btn prl-btn--secondary prl-spot__button">{label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {/* Always in the page, so a screen reader can announce the line the stylesheet reveals in it. */}
      <div className="prl-spot__picked" role="status">
        <p className="prl-spot__line prl-spot__line--fold">
          You fold. It costs nothing more. See what a call could meet.
        </p>
        <p className="prl-spot__line prl-spot__line--call">You call.</p>
      </div>

      <div className="prl-spot__answer">
        <p className="prl-spot__text">
          You need <strong>{formatPercent(spot.need)}</strong> of the pot to break even. You have{' '}
          <strong>{formatPercent(spot.have)}</strong>, counted over all {formatChips(spot.runouts)} ways the
          last two cards can fall.
        </p>
        {/* Hidden because it repeats the two figures above. */}
        <div aria-hidden="true" className="prl-spot__bar" style={barStyle}>
          <span className="prl-spot__bar-have" />
          <span className="prl-spot__bar-need" />
        </div>
        {/* Equity assumes no more betting to the river (`equity.ts`), so the conclusion states that. */}
        <p className="prl-spot__text">
          If nobody bets again before the river, the call {pays ? 'pays' : 'costs'} at this price.
        </p>

        <h2 className="prl-spot__title">One call, two endings</h2>
        <ul className="prl-spot__endings">
          {spot.endings.map(({ cards, wins, name }) => (
            <li className="prl-spot__ending" key={cards.join()}>
              <div className="prl-spot__cards">
                {cards.map((card) => (
                  <PlayingCard card={card} key={card} size="md" />
                ))}
              </div>
              <p className="prl-spot__text">
                {wins ? `The call wins with ${name}.` : `The call loses to ${name}.`}
              </p>
            </li>
          ))}
        </ul>
        <p className="prl-spot__text">
          Only the cards changed.{' '}
          <Link className="prl-spot__lesson" href={lessonHref('pot-odds')}>
            How to price a call
          </Link>
        </p>
      </div>
    </div>
  );
}
