'use client';

import { Fragment, type ReactElement } from 'react';
import type { WrappingWord } from '../identifier-breaks.ts';
import { useMediaQuery } from '../media-query.ts';
import { NARROW_TEXT_QUERY } from '../narrow-text.ts';

/** `text` with its listed words wrapped for the narrow column. The characters are unchanged, in order. */
export function NarrowWords({
  text,
  words,
}: {
  readonly text: string;
  readonly words: readonly WrappingWord[];
}): ReactElement {
  let end = 0;
  return (
    <>
      {words.map(({ start, text: word, parts }) => {
        const before = text.slice(end, start);
        end = start + word.length;
        let offset = 0;
        return (
          <Fragment key={start}>
            {before}
            {parts === undefined ? (
              <span className="prl-text-keep">{word}</span>
            ) : (
              <span className="prl-text-identifier">
                {parts.map((part) => {
                  const at = offset;
                  offset += part.length;
                  return (
                    <Fragment key={at}>
                      {at === 0 ? null : <wbr />}
                      {part}
                    </Fragment>
                  );
                })}
              </span>
            )}
          </Fragment>
        );
      })}
      {text.slice(end)}
    </>
  );
}

export function NarrowText({
  text,
  words,
}: {
  readonly text: string;
  readonly words: readonly WrappingWord[];
}): ReactElement {
  // Any break opportunity changes where a default-size line ends, so the server and the default size
  // render the one text node main renders.
  const narrow = useMediaQuery(NARROW_TEXT_QUERY);
  return narrow ? <NarrowWords text={text} words={words} /> : <>{text}</>;
}
