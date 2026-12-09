/**
 * Loads the shared page patterns and the Legends rules once for the section.
 */

import type { ReactElement, ReactNode } from 'react';
import '@/styles/page.css';
import '@/styles/legends.css';

export default function LegendsLayout({ children }: { readonly children: ReactNode }): ReactElement {
  return <>{children}</>;
}
