/**
 * Never says that regular visits keep the record. A server render past the halfway point moves the session
 * row but not the browser's cookie, which still ends at 14 days.
 */

import Link from 'next/link';
import type { ReactElement } from 'react';

export function GuestRecordReach(): ReactElement {
  return (
    <p className="prl-record__reach">
      A guest record is tied to this browser. It can end 14 days after it starts, and it always ends by day
      60. Clearing this site’s cookies ends it at once. <Link href="/privacy">How long things are kept</Link>
    </p>
  );
}
