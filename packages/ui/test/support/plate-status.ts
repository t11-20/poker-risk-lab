/** What a plate's status line draws and what it says to a screen reader, from server markup. */
export interface StatusText {
  readonly shown: string;
  readonly spoken: string;
}

/** A net line draws one span and speaks another; any other markup inside a status line is a bug here. */
export function statusText(inner: string): StatusText {
  const net =
    /^<span aria-hidden="true">([^<]*)<\/span><span class="prl-visually-hidden">([^<]*)<\/span>$/u.exec(
      inner,
    );
  if (net !== null) return { shown: net[1] ?? '', spoken: net[2] ?? '' };
  if (inner.includes('<')) throw new Error(`a status line this cannot read: ${inner}`);
  return { shown: inner, spoken: inner };
}

/** Each plate's name with its status line, in DOM order. */
export function plateStatuses(markup: string): ReadonlyMap<string, StatusText> {
  const found = [
    ...markup.matchAll(
      /<p class="prl-seat__name">([^<]*)[\s\S]*?<p class="prl-seat__status"[^>]*>([\s\S]*?)<\/p>/gu,
    ),
  ];
  return new Map(found.map((match) => [match[1] ?? '', statusText(match[2] ?? '')]));
}

/** The drawn line of each plate, by name. */
export function shownByName(markup: string): Readonly<Record<string, string>> {
  return Object.fromEntries([...plateStatuses(markup)].map(([name, line]) => [name, line.shown]));
}
