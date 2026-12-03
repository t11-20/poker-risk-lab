/** A whitespace-delimited word that the narrow layout draws differently from plain text. */
export interface WrappingWord {
  readonly start: number;
  readonly text: string;
  /** Present for a word holding a long camelCase name: a break may fall before each part after the first. */
  readonly parts?: readonly string[];
}

// Names under 12 letters, such as iPhone and toCall, fit the narrow column. A capital start is a proper
// noun (McDonald, JavaScript), not an identifier.
const LONG_IDENTIFIER = /^\p{Ll}\p{L}{11,}$/u;
const NAME = /[\p{L}\p{M}\p{N}_-]+/gu;
const CAMEL_BOUNDARY = /(?<=\p{Ll})(?=\p{Lu})/gu;
// A break after a range's hyphen strands "AA-" at a line end. Chrome never breaks a hyphen before a digit.
const HAND_RANGE = /^[2-9TJQKA]{2}[os]?(?:-[2-9TJQKA]{2}[os]?)+$/u;

/** `word` split before each internal capital of a long camelCase name inside it, otherwise `[word]`. */
export function identifierParts(word: string): readonly string[] {
  const cuts: number[] = [];
  for (const { 0: name, index } of word.matchAll(NAME)) {
    if (!LONG_IDENTIFIER.test(name)) continue;
    for (const boundary of name.matchAll(CAMEL_BOUNDARY)) cuts.push(index + boundary.index);
  }
  return [0, ...cuts].map((cut, position) => word.slice(cut, cuts[position]));
}

export function wrappingWords(text: string): readonly WrappingWord[] {
  const words: WrappingWord[] = [];
  for (const { 0: word, index: start } of text.matchAll(/\S+/gu)) {
    const parts = identifierParts(word);
    if (parts.length > 1) words.push({ start, text: word, parts });
    else if ([...word.matchAll(NAME)].some(({ 0: name }) => HAND_RANGE.test(name)))
      words.push({ start, text: word });
  }
  return words;
}
