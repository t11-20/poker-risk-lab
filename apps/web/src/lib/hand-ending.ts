import type { HandSummary } from '@prl/contracts';
import type { ChipTone } from '@prl/ui';

export type HandEnding = 'interrupted' | 'no-showdown' | 'showdown';

/**
 * `interrupted` is tested first because the API sends `endedByFold: false` for an interrupted hand,
 * which on its own would read as a showdown.
 */
export function handEnding(hand: Pick<HandSummary, 'endedByFold' | 'interrupted'>): HandEnding {
  if (hand.interrupted === true) return 'interrupted';
  return hand.endedByFold ? 'no-showdown' : 'showdown';
}

export interface EndingChip {
  readonly tone: ChipTone;
  readonly glyph: string;
  readonly label: string;
}

/** One definition for the history row and the review header, so the two chips cannot disagree. */
export const ENDING_CHIP: Readonly<Record<HandEnding, EndingChip>> = {
  interrupted: { tone: 'caution', glyph: '‖', label: 'interrupted' },
  'no-showdown': { tone: 'neutral', glyph: '⤶', label: 'no showdown' },
  showdown: { tone: 'info', glyph: '⇄', label: 'showdown' },
};

/** Pages pass their summary whole; tests pin each call site, since `interrupted` is optional in the type. */
export function endingChipFor(hand: Pick<HandSummary, 'endedByFold' | 'interrupted'>): EndingChip {
  return ENDING_CHIP[handEnding(hand)];
}

/** Every string the replay's terminal frame shows. An interrupted hand never settled, so none says so. */
export interface EndingFrame {
  /** The timeline's label for the terminal frame of a completed hand. */
  readonly streetLabel: string;
  /** The transport's value beside "Result". */
  readonly counter: string;
  /** What the marker and the live region announce. */
  readonly announcement: string;
  /** After "Hand N — " in the table's title. */
  readonly tableWord: string;
  readonly caption: string;
  readonly resultTitle: string;
}

export const ENDING_FRAME: Readonly<Record<HandEnding, EndingFrame>> = {
  interrupted: {
    streetLabel: 'INTERRUPTED',
    counter: 'Interrupted',
    announcement: 'End of the hand: it was interrupted before it settled, so nobody won the pot.',
    tableWord: 'interrupted',
    caption: 'It was interrupted before it finished, so nobody won the pot and no cards were shown.',
    resultTitle: 'How the interrupted hand was closed',
  },
  'no-showdown': {
    streetLabel: 'FOLDED OUT',
    counter: 'Settled',
    announcement: 'End of the hand: final stacks and the settled pot.',
    tableWord: 'settled',
    caption: 'It ended with everybody folding, so no cards were shown.',
    resultTitle: 'How the hand settled',
  },
  showdown: {
    streetLabel: 'SHOWDOWN',
    counter: 'Settled',
    announcement: 'End of the hand: final stacks and the settled pot.',
    tableWord: 'settled',
    caption: 'It went to a showdown, so the hands that were shown are visible above.',
    resultTitle: 'How the hand settled',
  },
};
