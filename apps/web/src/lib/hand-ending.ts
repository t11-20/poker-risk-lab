import type { HandSummary } from '@prl/contracts';
import type { ChipTone } from '@prl/ui';

export type HandEnding = 'interrupted' | 'no-showdown' | 'showdown';

/** `interrupted` is tested first: a hand closed unfinished stored `endedByFold` too, and nobody folded it. */
export function handEnding(hand: Pick<HandSummary, 'endedByFold' | 'interrupted'>): HandEnding {
  if (hand.interrupted === true) return 'interrupted';
  return hand.endedByFold ? 'no-showdown' : 'showdown';
}

/** One definition for the history row and the review header, so the two chips cannot disagree. */
export const ENDING_CHIP: Readonly<
  Record<HandEnding, { readonly tone: ChipTone; readonly glyph: string; readonly label: string }>
> = {
  interrupted: { tone: 'caution', glyph: '‖', label: 'interrupted' },
  'no-showdown': { tone: 'neutral', glyph: '⤶', label: 'no showdown' },
  showdown: { tone: 'info', glyph: '⇄', label: 'showdown' },
};

/** The replay's terminal frame. */
export const ENDING_CAPTION: Readonly<Record<HandEnding, string>> = {
  interrupted: 'It was interrupted before it finished, so nobody won the pot and no cards were shown.',
  'no-showdown': 'It ended with everybody folding, so no cards were shown.',
  showdown: 'It went to a showdown, so the hands that were shown are visible above.',
};

/** The timeline's label for the terminal frame of a completed hand. */
export const ENDING_STREET_LABEL: Readonly<Record<HandEnding, string>> = {
  interrupted: 'INTERRUPTED',
  'no-showdown': 'FOLDED OUT',
  showdown: 'SHOWDOWN',
};
