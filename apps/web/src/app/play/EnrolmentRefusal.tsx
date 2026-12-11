import { Callout } from '@prl/ui';
import type { ReactElement } from 'react';

export function EnrolmentRefusal({ message }: { readonly message: string }): ReactElement {
  return (
    <div role="alert" className="prl-play__enrolment-refusal">
      <Callout tone="warning" title="A seat at a table is part of a course">
        <p>{message}</p>
        <p>
          Nothing else on this site is affected. The lessons, the Scenario Lab, the glossary and the Legends
          pages are open to everybody, and none of them needs a seat at a table.
        </p>
      </Callout>
    </div>
  );
}
