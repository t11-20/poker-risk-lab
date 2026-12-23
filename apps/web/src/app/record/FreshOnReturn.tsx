'use client';

/**
 * Back shows the router's stored copy of the page, however old, so an item the learner has just matched
 * would still be listed. The same render shown twice is that copy, and only then is it read again.
 */

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { firstShowing } from '@/lib/first-showing.ts';
import { whenOnline } from '@/lib/page-return.ts';

export function FreshOnReturn({ renderId }: { readonly renderId: string }): null {
  const router = useRouter();
  useEffect(() => {
    if (firstShowing(renderId)) return;
    // Offline, a refresh becomes a full page load and fails, where the stored copy can still be read.
    return whenOnline(() => router.refresh());
  }, [renderId, router]);
  return null;
}
