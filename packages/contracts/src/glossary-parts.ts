/**
 * How a glossary entry reads: the short meaning in bold, then what the definition adds. Most
 * definitions open with the short meaning as a sentence or a clause, so it is not printed twice.
 */

export interface GlossaryParts {
  /** Shown in bold, or null when the entry has no short meaning. */
  readonly lead: string | null;
  /** Shown after the lead, or null when the lead already says it all. */
  readonly rest: string | null;
}

function comparable(text: string): string {
  return text.trim().replace(/\.$/u, '').trim().toLowerCase();
}

export function glossaryParts(entry: {
  readonly short?: string;
  readonly definition: string;
}): GlossaryParts {
  const definition = entry.definition.trim();
  const short = typeof entry.short === 'string' ? entry.short.trim() : '';
  if (short === '') return { lead: null, rest: definition };
  const lead = comparable(short);
  if (comparable(definition) === lead) return { lead: short, rest: null };
  // Only a whole first sentence or clause is dropped, so a definition that carries on after a comma keeps it.
  const opening = definition.slice(0, lead.length).toLowerCase();
  const after = definition.slice(lead.length);
  const sentenceEnd = /^[.!?;](?:\s+|$)/u.exec(after);
  if (opening === lead && sentenceEnd !== null) {
    const rest = after.slice(sentenceEnd[0].length).trim();
    return { lead: short, rest: rest === '' ? null : `${rest.charAt(0).toUpperCase()}${rest.slice(1)}` };
  }
  return { lead: short, rest: definition };
}
