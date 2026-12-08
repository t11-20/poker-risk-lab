'use client';

import { type ReactElement, type ReactNode, useCallback, useState } from 'react';

interface TopicSelectProps {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  readonly children: ReactNode;
}

/** The native picker handles input and submission. Its closed value needs a wrapping face at narrow widths. */
export function TopicSelect({ id, name, value, children }: TopicSelectProps): ReactElement {
  const [label, setLabel] = useState<string | null>(null);
  const readSelection = useCallback((select: HTMLSelectElement | null): void => {
    if (select !== null) setLabel(select.selectedOptions[0]?.label ?? null);
  }, []);

  return (
    <span className="prl-lab-filters__topic">
      <select
        className="prl-select"
        id={id}
        name={name}
        defaultValue={value}
        ref={readSelection}
        onChange={(event) => readSelection(event.currentTarget)}
      >
        {children}
      </select>
      {label === null ? null : (
        <span className="prl-lab-filters__topic-value" aria-hidden="true">
          {label}
        </span>
      )}
    </span>
  );
}
