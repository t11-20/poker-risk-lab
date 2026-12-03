import type { ReactElement } from 'react';
import { BreakableText } from '@/components/BreakableText.tsx';
import type { FallbackReason } from '@/lib/fallback.ts';

export function FallbackText({ reason }: { readonly reason: FallbackReason }): ReactElement {
  return (
    <>
      {reason.text}{' '}
      <span className="prl-fallback-cause">
        (<BreakableText>{reason.cause}</BreakableText>)
      </span>
    </>
  );
}
