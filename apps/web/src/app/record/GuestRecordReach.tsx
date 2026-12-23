/**
 * Never says that regular visits keep the record. A server render past the halfway point moves the session
 * row but not the browser's cookie, which still ends at 14 days.
 */

import Link from 'next/link';
import type { ReactElement } from 'react';

export function GuestRecordReach(): ReactElement {
  return (
    <p className="prl-record__reach">
      A guest record is tied to this browser. You can come back to it for up to 60 days after it starts. That
      can end sooner: after 14 days at the earliest, or at once if this site’s cookies are cleared.{' '}
      <Link href="/privacy">How long things are kept</Link>
    </p>
  );
}
