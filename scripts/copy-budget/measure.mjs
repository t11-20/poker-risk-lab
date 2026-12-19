/**
 * Counts the words a reader meets. A word is a run of non-space characters that contains a letter or
 * a digit, so a bare dash is not one and "25." is. Sentences split where the lessons' own checker does.
 */

/** A sentence longer than this is the quantity the ceiling limits. 25 itself is allowed. */
export const LONG_SENTENCE_WORDS = 25;

const WORD = /[\p{L}\p{N}]/u;

/** The same split as `sentencesOf` in `packages/content/test/properties/taught-agrees.test.ts`. */
export function sentencesOf(text) {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
}

export function wordsIn(text) {
  if (text === '') return [];
  return text.split(/\s+/).filter((token) => WORD.test(token));
}

/**
 * Joins extracted chunks. A chunk with no ending mark gets one, so two headings cannot become one
 * sentence. A sentence that the source splits across tags is therefore counted as more than one.
 */
export function joinReaderChunks(chunks) {
  const parts = [];
  for (const raw of chunks) {
    const chunk = String(raw).replace(/\s+/g, ' ').trim();
    if (chunk === '') continue;
    parts.push(/[.!?]$/.test(chunk) ? chunk : `${chunk}.`);
  }
  return parts.join('\n');
}

export function measureText(text) {
  const sentences = sentencesOf(text);
  let longestSentence = '';
  let longestWords = 0;
  let longSentences = 0;
  for (const sentence of sentences) {
    const count = wordsIn(sentence).length;
    if (count > longestWords) {
      longestSentence = sentence;
      longestWords = count;
    }
    if (count > LONG_SENTENCE_WORDS) longSentences += 1;
  }
  return {
    words: wordsIn(text).length,
    sentences: sentences.length,
    longSentences,
    longestSentence,
  };
}
