import { withKeys } from '@prl/ui';
import { Fragment, type ReactElement } from 'react';
import { nameWords } from '@/lib/name-words.ts';

/** One element, so inside an `inline-flex` link the words stay one flex item and keep their spaces. */
export function ArchetypeName({ name }: { readonly name: string }): ReactElement {
  const words = withKeys(nameWords(name), 'word');
  return (
    <span className="prl-legend-name">
      {words.map((word, index) => (
        <Fragment key={word.key}>
          {index > 0 ? ' ' : null}
          {word.value.compound ? (
            <span className="prl-legend-compound">{word.value.text}</span>
          ) : (
            word.value.text
          )}
        </Fragment>
      ))}
    </span>
  );
}
