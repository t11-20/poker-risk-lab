import { formatSignedChips, formatSignedUnits } from './format.ts';

/** Zero is "broke even", not "level", which read as a setting. For the hand list, summary and result panel. */
export function netWord(net: number): 'gained' | 'lost' | 'broke even' {
  if (net > 0) return 'gained';
  if (net < 0) return 'lost';
  return 'broke even';
}

/** A seat's net change, keyed by chair, as the engine's `netBySeat` and a review's seats give it. */
export type NetBySeat = Readonly<Record<number, number>>;

/**
 * A plate's net, labelled and signed ("net +605", "net 0"), because the pot banner and hand-end note beside it
 * give gross awards. `heard` is what only a screen reader gets after it: " units, this hand".
 */
export function plateNet(net: number): { readonly shown: string; readonly heard: string } {
  const figure = formatSignedChips(net);
  return { shown: `net ${figure}`, heard: `${formatSignedUnits(net).slice(figure.length)}, this hand` };
}
