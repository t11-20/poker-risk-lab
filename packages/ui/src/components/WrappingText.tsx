import type { ReactElement } from 'react';
import { wrappingWords } from '../identifier-breaks.ts';
import { NarrowText } from './NarrowText.tsx';

export function WrappingText({ text }: { readonly text: string }): ReactElement {
  const words = wrappingWords(text);
  return words.length === 0 ? <>{text}</> : <NarrowText text={text} words={words} />;
}
