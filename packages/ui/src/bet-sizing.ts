/**
 * Bet-sizing arithmetic for `ActionBar`, which promises that no out-of-range amount can leave it.
 * It lives outside the component so `test/bet-sizing.test.ts` can run it (JSX has no renderer here).
 * Pure and total, with no throws and no `NaN` escaping, because a throw mid-render takes out the table.
 */

import {
  type BetBounds,
  clampToBounds,
  presetTo,
  type SizingContext,
  type SizingPreset,
  TABLE_SIZING_PRESETS,
} from '@prl/poker-math';
import { formatChips, formatUnits } from './format.ts';
import type { LegalAction } from './view-types.ts';

/**
 * Re-exported from `@prl/poker-math`, because the Coach must price exactly the sizes this sizer offers
 * and a second copy rounded differently (see `packages/poker-math/src/table-sizing.ts`).
 */
export type { BetBounds, SizingContext, SizingPreset };

export interface SizedAction {
  readonly kind: 'bet' | 'raise';
  readonly bounds: BetBounds;
}

export const SIZING_PRESETS: readonly SizingPreset[] = TABLE_SIZING_PRESETS;

export const clampBetTo: (value: number, bounds: BetBounds) => number = clampToBounds;

/**
 * Digits with an optional sign and decimal part. No exponent, hex, separators or `Infinity`.
 * `parseInt` read `1e3` as 1, and the browser reported no `badInput`, so the button sent the minimum.
 * A bare `Number()` was rejected as the parser, because it reads `0x20` as 32. Unreadable text is invalid.
 * Decimals pass because the clamp rounds to a whole chip and the readout shows the rounded total.
 */
const PLAIN_AMOUNT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u;

/**
 * The one parser. `resolveDraft` and `isDraftMalformed` both use it, so the field cannot be marked
 * invalid while the button offers an amount read from the same text. `NaN` for anything refused.
 */
export function parseAmount(text: string): number {
  const trimmed = text.trim();
  if (!PLAIN_AMOUNT.test(trimmed)) return Number.NaN;
  return Number(trimmed);
}

/** Empty and refused text both resolve to the minimum, so the button never sends `NaN`. */
export function resolveDraft(draft: string | null, bounds: BetBounds): number {
  if (draft === null) return clampBetTo(Number.NaN, bounds);
  return clampBetTo(parseAmount(draft), bounds);
}

export interface BetDraft {
  /** A number input sanitises unparseable text to `''`, so empty does not mean nothing was typed. */
  readonly text: string;
  /** `validity.badInput`, the only signal of unparseable text. Capture it in the change handler. */
  readonly badInput: boolean;
}

/**
 * `badInput`, or non-empty text `parseAmount` refuses (for a browser that keeps it in `value`).
 * An empty field is not malformed, because marking it invalid tells a screen reader clearing was a mistake.
 */
export function isDraftMalformed(draft: BetDraft | null): boolean {
  if (draft === null) return false;
  if (draft.badInput) return true;
  const text = draft.text.trim();
  if (text === '') return false;
  return !Number.isFinite(parseAmount(text));
}

/**
 * A draft carries the bounds it was typed against, because bounds move each street and the text does
 * not. Without it the flop field read `1000` beside a button reading "Bet 980".
 * A stamp, not an effect, keeps this derivable during render with no reset-on-prop-change.
 */
export interface StampedDraft extends BetDraft {
  readonly bounds: BetBounds;
}

export function sameBounds(left: BetBounds, right: BetBounds): boolean {
  return left.min === right.min && left.max === right.max;
}

/**
 * `null` for a draft typed against other bounds. The stale entry stays in state, because clearing it
 * is a write during render.
 */
export function draftForBounds(draft: StampedDraft | null, bounds: BetBounds): BetDraft | null {
  if (draft === null) return null;
  return sameBounds(draft.bounds, bounds) ? draft : null;
}

/**
 * The typed number when it differs from the amount that will be sent, so the bar can say so while the
 * field has focus. Null for no draft, empty, malformed (own message) or already equal.
 */
export function clampedFrom(draft: BetDraft | null, to: number): number | null {
  if (draft === null || isDraftMalformed(draft)) return null;
  const text = draft.text.trim();
  if (text === '') return null;
  const typed = parseAmount(text);
  return Number.isFinite(typed) && typed !== to ? typed : null;
}

/**
 * Clamped presets can share a total, and marking every match pressed reads as two choices.
 * The last match wins, so "All in" beats "Pot" at the same amount.
 */
export function pressedPreset(context: SizingContext, to: number): SizingPreset['id'] | null {
  let pressed: SizingPreset['id'] | null = null;
  for (const preset of SIZING_PRESETS) {
    if (presetTotal(preset, context) === to) pressed = preset.id;
  }
  return pressed;
}

export const presetTotal: (preset: SizingPreset, context: SizingContext) => number = presetTo;

/**
 * One preset per amount, so a "⅓ pot" clamped up to the minimum does not sit beside a "½ pot" at the
 * same total. The last of a group survives, the one `pressedPreset` presses: unclamped, or "All in".
 */
export function offeredPresets(context: SizingContext): readonly SizingPreset[] {
  return SIZING_PRESETS.filter((preset, index) =>
    SIZING_PRESETS.slice(index + 1).every(
      (later) => presetTotal(later, context) !== presetTotal(preset, context),
    ),
  );
}

/** Which size buttons give an amount in this range, in words, or null where none does. */
export function sizeButtonsLine(
  range: { readonly min: number; readonly max: number },
  context: SizingContext,
): string | null {
  const names = offeredPresets(context)
    .filter((preset) => {
      const to = presetTotal(preset, context);
      return to >= range.min && to <= range.max;
    })
    .map((preset) => preset.label);
  if (names.length === 0) return null;
  // Buttons never share an amount, so one figure has one button. "Range" is poker's word for hands.
  if (range.min === range.max) return `The ${names.join('')} button sets this size.`;
  return `Size ${names.length === 1 ? 'button that fits' : 'buttons that fit'}: ${names.join(', ')}.`;
}

/**
 * What an untouched sizer sends: half the pot where that is a legal size, else the minimum. A short
 * stack whose half pot is its whole stack or more starts at the minimum, so all in is never the default.
 */
export function startingBetTo(context: SizingContext): number {
  const { bounds } = context;
  const half = SIZING_PRESETS.find((preset) => preset.id === 'half');
  const unbounded =
    half === undefined
      ? Number.NaN
      : presetTotal(half, { ...context, bounds: { min: 0, max: Number.MAX_SAFE_INTEGER } });
  return unbounded >= bounds.min && unbounded < bounds.max ? unbounded : clampBetTo(bounds.min, bounds);
}

/** `maxTo` is the seat's whole stack, so reaching it is all in even when it is also the minimum. */
export function isAllInAt(to: number, bounds: BetBounds): boolean {
  return to >= bounds.max;
}

/**
 * The primary button's face and spoken name, which say "all in" together or not at all. The second line
 * appears only when it adds something: all in, or a raise whose cost differs from its total.
 */
export function sizedButtonText(
  kind: SizedAction['kind'],
  to: number,
  bounds: BetBounds,
  committedThisStreet: number,
): { readonly label: string; readonly cost: string; readonly spoken: string } {
  const word = kind === 'bet' ? 'Bet' : 'Raise to';
  const label = `${word} ${formatChips(to)}`;
  const spokenHead = `${word.toLowerCase()} ${formatUnits(to)}`;
  const more = to - committedThisStreet;
  if (isAllInAt(to, bounds)) {
    const spoken = more === to ? `${spokenHead}, all in` : `${spokenHead}, all in, ${formatChips(more)} more`;
    return { label, cost: 'All in', spoken };
  }
  if (more === to) return { label, cost: '', spoken: spokenHead };
  return { label, cost: `${formatChips(more)} more`, spoken: `${spokenHead}, ${formatChips(more)} more` };
}

/** An aggressive action missing a bound is dropped, because an invented maximum is an unbounded sizer. */
export function resolveSizedAction(legalActions: readonly LegalAction[]): SizedAction | null {
  for (const action of legalActions) {
    if (action.type !== 'bet' && action.type !== 'raise') continue;
    const { minTo, maxTo } = action;
    if (minTo === undefined || maxTo === undefined) continue;
    if (!Number.isFinite(minTo) || !Number.isFinite(maxTo)) continue;
    return { kind: action.type, bounds: { min: minTo, max: maxTo } };
  }
  return null;
}
