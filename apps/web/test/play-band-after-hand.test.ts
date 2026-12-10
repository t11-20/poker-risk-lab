/**
 * What a phone reader needs at the two moments the follow scroll leaves them in the decision band: the
 * clock and the latest action while sizing a bet, and the next deal and the review once the hand is over.
 * Both components import `@prl/ui`, which this runner cannot load, so the wiring is read from source and
 * each predicate is run against the text it replaced, where it must fail.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type DealNextInput, dealNextState } from '../src/lib/deal-next.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...parts: readonly string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const stage = (): string => read('components', 'TableStage.tsx');
const live = (): string => read('app', 'play', 'LiveTable.tsx');

const SEATED: DealNextInput = {
  live: true,
  dealingIn: false,
  seated: true,
  betweenHands: true,
  outOfUnits: false,
};

describe('dealNextState, shared by the card and the band', () => {
  it('offers an enabled deal to a seated reader between hands', () => {
    assert.deepEqual(dealNextState(SEATED), { disabled: false });
  });

  it('offers it disabled between hands with no units to play', () => {
    assert.deepEqual(dealNextState({ ...SEATED, outOfUnits: true }), { disabled: true });
  });

  // A pale disabled pill led the card for the whole hand. The band offers Deal when the hand ends.
  it('offers nothing while a hand runs, with or without units', () => {
    assert.equal(dealNextState({ ...SEATED, betweenHands: false }), null);
    assert.equal(dealNextState({ ...SEATED, betweenHands: false, outOfUnits: true }), null);
  });

  it('offers nothing off the socket, standing, or while "Deal me in" deals', () => {
    assert.equal(dealNextState({ ...SEATED, live: false }), null);
    assert.equal(dealNextState({ ...SEATED, seated: false }), null);
    assert.equal(dealNextState({ ...SEATED, dealingIn: true }), null);
  });
});

const bandDeals = (source: string): boolean =>
  /const offeringDeal = status === 'complete' && dealNext !== undefined;/u.test(source) &&
  /dealOffer=\{offeringDeal \? dealNext : undefined\}/u.test(source) &&
  /dealOffer === undefined \? \(\s*idleAction\s*\) : \(\s*<Button variant="primary" onClick=\{dealOffer\.onDeal\} disabled=\{dealOffer\.disabled\}>\s*Deal the next hand\s*<\/Button>/u.test(
    source,
  );

const bothFromOneState = (source: string): boolean =>
  /\{deal === null \? null : \(\s*<Button variant="primary" onClick=\{live\.deal\} disabled=\{deal\.disabled\}>\s*\{table\.view === null \? 'Deal a hand' : 'Deal the next hand'\}/u.test(
    source,
  ) &&
  /\{\.\.\.\(deal === null \? \{\} : \{ dealNext: \{ onDeal: live\.deal, disabled: deal\.disabled \} \}\)\}/u.test(
    source,
  );

const rescuesFocus = (source: string): boolean =>
  /const dealt = wasOfferingDeal\.current && !offeringDeal;/u.test(source) &&
  /querySelector<HTMLElement>\('\.prl-action-bar__idle'\)/u.test(source) &&
  /focus\.rescue\(\s*band\.current\?\.querySelector/u.test(source);

/**
 * After a decision the caret waits on the idle line, which unmounts when the next turn arrives, and it fell
 * to <body> (390x844, live and on main). The follow no longer pulls a reader who scrolled away back down.
 */
const rescuesOnTurn = (source: string): boolean =>
  /useEffect\(\(\) => \{\s*if \(turnAnnouncement === ''\) return;\s*focus\.rescue\(\s*band\.current\?\.querySelector<HTMLElement>\('\.prl-sizer button'\) \?\?\s*band\.current\?\.querySelector<HTMLElement>\('\.prl-action-bar__actions button'\),?\s*\);\s*\}, \[turnAnnouncement, focus\]\);/u.test(
    source,
  );

describe('the caret parked on the idle line moves to the controls when the turn arrives', () => {
  it('goes to the first control, through the rescue, which never scrolls', () => {
    assert.ok(rescuesOnTurn(stage()), 'a new turn leaves the caret on <body>');
  });
});

describe('"Deal the next hand" is in the band once the hand is complete', () => {
  it('is drawn by the band, with the card’s action and disabled state', () => {
    assert.ok(bandDeals(stage()), 'DecisionBand does not draw the deal once the hand is complete');
  });

  it('takes both copies from one state, so the card and the band cannot disagree', () => {
    assert.ok(bothFromOneState(live()), 'LiveTable no longer derives both controls from dealNextOf');
  });

  it('puts the caret back in the band when the press deals and the control unmounts', () => {
    assert.ok(rescuesFocus(stage()), 'the band has no rescue for its own unmounting Deal');
  });
});

/** The callout's sentence, with the review offered as a button in the band rather than a link here. */
const cardRecommendsOnly = (source: string): boolean => {
  const card =
    /<Callout tone="note" title="How the hand ended">([\s\S]*?)<\/Callout>/u.exec(source)?.[1] ?? '';
  return card.includes('is where the useful feedback is.') && !card.includes('<Link');
};

const reviewBesideDeal = (source: string): boolean => {
  const controls = /function DecisionControls\([\s\S]*?\n\}\n/u.exec(source)?.[0] ?? '';
  return (
    /status === 'complete' && reviewHref !== undefined \?/u.test(controls) &&
    /<Link className="prl-btn prl-btn--secondary prl-btn--md" href=\{reviewHref\}>\s*Review this hand\s*<\/Link>/u.test(
      controls,
    ) &&
    /<div className="prl-btn-row">\s*\{review\}\s*\{next\}\s*<\/div>/u.test(controls)
  );
};

describe('the review is offered as a button beside the next deal', () => {
  it('draws "Review this hand" before Deal once the hand is complete and there is a review', () => {
    assert.ok(reviewBesideDeal(stage()), 'the band offers only Deal at the end of a hand');
    assert.match(stage(), /reviewHref=\{props\.reviewHref\}\s*\/>\s*<\/div>\s*<CoachSheet/u);
  });

  it('keeps the result card’s sentence and drops its duplicate link', () => {
    assert.ok(cardRecommendsOnly(stage()), 'the "How the hand ended" card still carries its own link');
  });
});

const glanceHasNow = (source: string): boolean => {
  const body = /function handGlanceFor\([\s\S]*?\n\}\n/u.exec(source)?.[0] ?? '';
  return (
    /clock=\{hero\?\.isToAct === true \? turn : null\}/u.test(body) &&
    /latest=\{latestAction\(streetSummary\(view, seatNames\)\)\}/u.test(body)
  );
};

describe('the glance above the sizer carries the clock and the latest action', () => {
  it('hands the reader’s own clock and the newest phrase to HandGlance', () => {
    assert.ok(glanceHasNow(stage()), 'handGlanceFor draws the cards without the clock or the latest action');
    assert.match(stage(), /context=\{handGlanceFor\(view, turn, seatNames\)\}/u);
  });
});

describe('NEGATIVE CONTROLS: each predicate fails the code it replaced', () => {
  it('the band before, which left the caret on <body> at a new turn', () => {
    const old = `  useEffect(() => {
    if (submission !== null) focus.rescue(acknowledgementRef.current);
  }, [submission, focus]);`;
    assert.equal(rescuesOnTurn(old), false);
  });

  it('the band before, which drew no deal', () => {
    const old = `function DecisionBand(props: DecisionBandProps): ReactElement {
  const pending = submission !== null && SUBMISSION_IN_FLIGHT.has(submission.status);
  return (
    <div className="prl-play__decision">
      {props.notice}
    </div>
  );
}
`;
    assert.equal(bandDeals(old), false);
    assert.equal(rescuesFocus(old), false);
  });

  it('the card before, whose deal was gated inline', () => {
    const old = `        {manual && seated ? (
          <Button variant="primary" onClick={live.deal} disabled={!table.betweenHands || live.outOfUnits}>
            Deal the next hand
          </Button>
        ) : null}`;
    assert.equal(bothFromOneState(old), false);
  });

  it('the result card and band before, which offered the review only as a link in the card', () => {
    const old = `        <Callout tone="note" title="How the hand ended">
          <p className="prl-play__summary-note">
            The result of one hand says almost nothing about the decision that produced it. The hand’s review,
            which prices each decision in it, is where the useful feedback is.
          </p>
          {reviewHref === undefined ? null : (
            <p className="prl-play__summary-note">
              <Link href={reviewHref}>Review this hand</Link>
            </p>
          )}
        </Callout>
function DecisionControls({ status, dealOffer, idleAction }: DecisionControlsProps): ReactElement | null {
  return <ActionBar idleAction={idleAction} />;
}
`;
    assert.equal(cardRecommendsOnly(old), false);
    assert.equal(reviewBesideDeal(old), false);
  });

  it('the glance before, which drew only the cards', () => {
    const old = `function handGlanceFor(view: PlayerView): ReactElement | null {
  const hole = view.seats.find((seat) => seat.isSelf)?.holeCards ?? null;
  if (hole === null) return null;
  return <HandGlance hole={hole} board={view.board} />;
}
`;
    assert.equal(glanceHasNow(old), false);
  });
});
