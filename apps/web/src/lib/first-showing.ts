const shown = new Set<string>();

/** Whether this render of a page is on screen for the first time. Going Back shows an old one again. */
export function firstShowing(renderId: string): boolean {
  const first = !shown.has(renderId);
  shown.add(renderId);
  return first;
}
