/**
 * The fold-rate hint promises what a blank rate does, and the only judge of that is the analysis itself:
 * each draft is run through `reportForSpot`, and a row priced against a narrowed range is the sign the
 * rate was read from the range. The flat number is read off the report, never restated here.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CardValue } from '@prl/ui/cards';
import { parseCardText } from '@prl/ui/cards';
import { blankDraft, blankOpponent, foldRateHint, type SpotDraft } from '../src/lib/spot.ts';
import { reportForSpot } from '../src/lib/spot-analysis.ts';
import { validateDraft } from '../src/lib/spot-validate.ts';

function card(text: string): CardValue {
  const value = parseCardText(text);
  assert.ok(value !== null, text);
  return value;
}

const HERO = { hole1: card('Ah'), hole2: card('Kd') };
const FLOP = { flop1: card('Qs'), flop2: card('7c'), flop3: card('2d') };
const RANGE = 'QQ+, AKs, 22-66';

function preflop(opponents: number): SpotDraft {
  const base = blankDraft();
  const extra = Array.from({ length: opponents - 1 }, (_, index) => ({
    ...blankOpponent(`x${index}`, index + 1),
    range: RANGE,
  }));
  return {
    ...base,
    cards: { ...base.cards, ...HERO },
    opponents: [...base.opponents.map((seat) => ({ ...seat, range: RANGE })), ...extra],
  };
}

function postflop(hands: readonly SpotDraft['opponents'][number]['handKind'][], river = false): SpotDraft {
  const base = blankDraft();
  return {
    ...base,
    cards: {
      ...base.cards,
      ...HERO,
      ...FLOP,
      ...(river ? { turn: card('9h'), river: card('3s') } : {}),
    },
    heroBet: '0',
    potBefore: '60',
    opponents: hands.map((handKind, index) => ({
      ...blankOpponent(`o${index}`, index),
      handKind,
      range: RANGE,
      cards: handKind === 'cards' ? [card('Jc'), card('Jd')] : [null, null],
    })),
  };
}

const DRAFTS: readonly [string, SpotDraft][] = [
  ['the blank draft, before the flop, heads-up', preflop(1)],
  ['before the flop, two opponents', preflop(2)],
  ['flop, heads-up against a range', postflop(['range'])],
  ['flop, heads-up against exact cards', postflop(['cards'])],
  ['river, heads-up against a range', postflop(['range'], true)],
  ['flop, two opponents with ranges', postflop(['range', 'range'])],
  ['flop, one range and one seat not modelled', postflop(['range', 'none'])],
];

const RANGE_HINT = /Leave blank to let the analysis read it from the range\./u;
const FLAT_HINT = /Leave blank to assume (\d+)%\./u;

describe('the fold-rate hint', () => {
  it('says what a blank rate does in the analysis of the same draft', () => {
    let reachedRange = 0;
    let reachedFlat = 0;
    for (const [name, draft] of DRAFTS) {
      assert.equal(draft.foldRate, '', name);
      const validation = validateDraft(draft);
      assert.ok(validation.ok, `${name}: ${validation.ok ? '' : JSON.stringify(validation.errors)}`);
      const result = reportForSpot(validation.spot);
      assert.ok(result.ok, `${name}: ${result.ok ? '' : result.message}`);
      const rows = result.report.candidates.filter((row) => row.action === 'bet' || row.action === 'raise');
      assert.ok(rows.length > 0, `${name}: no bet or raise row, so the rate prices nothing`);
      const hint = foldRateHint(draft);
      if (rows.some((row) => row.continuingShare !== undefined)) {
        reachedRange += 1;
        assert.match(hint, RANGE_HINT, name);
        assert.doesNotMatch(hint, FLAT_HINT, name);
      } else {
        reachedFlat += 1;
        const stated = FLAT_HINT.exec(hint);
        assert.ok(stated !== null, `${name}: the analysis assumed a flat rate, but the hint says "${hint}"`);
        assert.doesNotMatch(hint, RANGE_HINT, name);
        for (const row of rows) {
          assert.equal(Math.round((row.foldEquityAssumed ?? Number.NaN) * 100), Number(stated[1]), name);
        }
      }
    }
    assert.ok(reachedRange >= 3, `only ${reachedRange} draft(s) read the rate from the range`);
    assert.ok(reachedFlat >= 4, `only ${reachedFlat} draft(s) assumed a flat rate`);
  });

  it('says the rate is unused while the opponent never folds', () => {
    assert.equal(
      foldRateHint({ ...preflop(1), neverFolds: true }),
      'Not used while the opponent never folds.',
    );
  });
});
