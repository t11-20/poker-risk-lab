import { formatChips } from './format.ts';

/** Zero is "broke even", not "level", which read as a setting. One definition for every result view. */
export function netWord(net: number): 'gained' | 'lost' | 'broke even' {
  if (net > 0) return 'gained';
  if (net < 0) return 'lost';
  return 'broke even';
}

/** A seat's net change, keyed by chair, as the engine's `netBySeat` and a review's seats give it. */
export type NetBySeat = Readonly<Record<number, number>>;

/** The net with its size, as a plate says it: "gained 605", "lost 600", "broke even". */
export function netText(net: number): string {
  return net === 0 ? netWord(net) : `${netWord(net)} ${formatChips(Math.abs(net))}`;
}
