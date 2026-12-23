import Link from 'next/link';
import type { ReactElement } from 'react';

export function GuestRecordReach(): ReactElement {
  return (
    <p className="prl-record__reach">
      A guest record is tied to this browser. Come back every few days and it lasts up to 60 days from when it
      starts. A gap of more than a week can end it, and 14 days away always does. Clearing this site’s cookies
      ends it at once. <Link href="/privacy">How long things are kept</Link>
    </p>
  );
}
