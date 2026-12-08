/** What a plate's status line draws and what it says to a screen reader, from server markup. */
export interface StatusText {
  readonly shown: string;
  readonly spoken: string;
}

/** A net line is drawn text then visually hidden words; any other markup inside a status line is a bug here. */
export function statusText(inner: string): StatusText {
  const net = /^([^<]+)<span class="prl-visually-hidden">([^<]*)<\/span>$/u.exec(inner);
  if (net !== null) return { shown: net[1] ?? '', spoken: `${net[1] ?? ''}${net[2] ?? ''}` };
  if (inner.includes('<')) throw new Error(`a status line this cannot read: ${inner}`);
  return { shown: inner, spoken: inner };
}

/**
 * Only the blank line may carry an attribute, and only aria-hidden: a line hidden from a screen reader says
 * nothing, and one in a live region is announced on every plate at the end of every hand.
 */
function assertReachable(attributes: string, inner: string): void {
  if (attributes === '') return;
  if (attributes === ' aria-hidden="true"' && inner === ' ') return;
  throw new Error(`a status line with${attributes}: ${inner}`);
}

/** Each plate's name with its status line, in DOM order. */
export function plateStatuses(markup: string): ReadonlyMap<string, StatusText> {
  const found = [
    ...markup.matchAll(
      /<p class="prl-seat__name">([^<]*)[\s\S]*?<p class="prl-seat__status"([^>]*)>([\s\S]*?)<\/p>/gu,
    ),
  ];
  return new Map(
    found.map(([, name = '', attributes = '', inner = '']) => {
      assertReachable(attributes, inner);
      return [name, statusText(inner)];
    }),
  );
}

/** The drawn line of each plate, by name. */
export function shownByName(markup: string): Readonly<Record<string, string>> {
  return Object.fromEntries([...plateStatuses(markup)].map(([name, line]) => [name, line.shown]));
}
