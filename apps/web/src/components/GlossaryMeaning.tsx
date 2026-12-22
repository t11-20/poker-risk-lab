import { glossaryParts } from '@prl/contracts';
import type { ReactElement } from 'react';

/** The short meaning in bold, then what the definition adds; a payload without one shows the definition. */
export function GlossaryMeaning(props: {
  readonly entry: { readonly short?: string; readonly definition: string };
}): ReactElement {
  const { lead, rest } = glossaryParts(props.entry);
  if (lead === null) return <>{rest}</>;
  return (
    <>
      <strong>{lead}</strong>
      {rest === null ? null : `${/[.!?]$/u.test(lead) ? '' : '.'} ${rest}`}
    </>
  );
}
