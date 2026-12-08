import { formatSignedChips, formatSignedUnits } from './format.ts';

/** Zero is "broke even", not "level", which read as a setting. One definition for every result view. */
export function netWord(net: number): 'gained' | 'lost' | 'broke even' {
  if (net > 0) return 'gained';
  if (net < 0) return 'lost';
  return 'broke even';
}

/** A seat's net change, keyed by chair, as the engine's `netBySeat` and a review's seats give it. */
export type NetBySeat = Readonly<Record<number, number>>;

/**
 * A plate's net, labelled and signed ("net +605", "net -600", "net 0"), because the pot banner and the
 * hand-end note beside it give gross awards: "broke even" beside "side pot 600 to" the same seat read as a
 * contradiction. `spoken` adds the unit and the hand, which the plate leaves to its neighbours.
 */
export function plateNet(net: number): { readonly shown: string; readonly spoken: string } {
  return {
    shown: `net ${formatSignedChips(net)}`,
    spoken: `net result of this hand, ${formatSignedUnits(net)}`,
  };
}
