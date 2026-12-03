'use client';

import { Fragment, type ReactElement, useSyncExternalStore } from 'react';
import type { WrappingWord } from '../identifier-breaks.ts';
import { createNarrowTextStore, type NarrowTextStore } from '../narrow-text.ts';

let shared: NarrowTextStore | null = null;

function sharedStore(): NarrowTextStore {
  shared ??= createNarrowTextStore(typeof window === 'undefined' ? undefined : window);
  return shared;
}

const subscribe = (onStoreChange: () => void): (() => void) => sharedStore().subscribe(onStoreChange);
const getSnapshot = (): boolean => sharedStore().getSnapshot();
const getServerSnapshot = (): boolean => false;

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
  const narrow = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return narrow ? <NarrowWords text={text} words={words} /> : <>{text}</>;
}
