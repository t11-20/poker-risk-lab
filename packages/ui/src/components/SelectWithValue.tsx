'use client';

import {
  type ComponentPropsWithoutRef,
  type ReactElement,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';

export type SelectWithValueProps = Omit<ComponentPropsWithoutRef<'select'>, 'multiple' | 'size'> & {
  readonly selectRef?: RefObject<HTMLSelectElement | null>;
};

/** The native picker owns focus and form submission. Its closed value can wrap when space runs out. */
export function SelectWithValue({
  children,
  className,
  defaultValue,
  onChange,
  selectRef,
  value,
  ...props
}: SelectWithValueProps): ReactElement {
  const localRef = useRef<HTMLSelectElement>(null);
  const ref = selectRef ?? localRef;
  const [label, setLabel] = useState<string | undefined>();

  useEffect(() => {
    setLabel(ref.current?.selectedOptions[0]?.label);
  });

  useEffect(() => {
    const select = ref.current;
    if (select === null) return;
    const read = (): void => setLabel(select.selectedOptions[0]?.label);
    // Reset dispatches its event before it restores the native selection.
    const readAfterReset = (): void => queueMicrotask(read);
    const form = select.form;
    form?.addEventListener('reset', readAfterReset);
    window.addEventListener('pageshow', read);
    return () => {
      form?.removeEventListener('reset', readAfterReset);
      window.removeEventListener('pageshow', read);
    };
  }, [ref]);

  return (
    <span className="prl-select-wrap">
      <select
        {...props}
        className={className ? `prl-select ${className}` : 'prl-select'}
        defaultValue={defaultValue}
        ref={ref}
        onChange={(event) => {
          if (value === undefined) setLabel(event.currentTarget.selectedOptions[0]?.label);
          onChange?.(event);
        }}
        value={value}
      >
        {children}
      </select>
      {label === undefined ? null : (
        <span className="prl-select-wrap__value" aria-hidden="true">
          {label}
        </span>
      )}
    </span>
  );
}
