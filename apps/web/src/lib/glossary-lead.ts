/**
 * The plain meaning a reader sees first. An older API omits `short`, and the full definition
 * is the meaning then, so a missing field cannot throw or leave the panel blank.
 */
export function glossaryLead(entry: { readonly short?: string; readonly definition: string }): string {
  if (typeof entry.short !== 'string') return entry.definition;
  const short = entry.short.trim();
  return short === '' ? entry.definition : short;
}

/** The longer definition when it adds something the lead does not already say. */
export function glossaryRest(entry: { readonly short?: string; readonly definition: string }): string | null {
  const lead = glossaryLead(entry);
  if (lead === entry.definition.trim()) return null;
  return entry.definition;
}
