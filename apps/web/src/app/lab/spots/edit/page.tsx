/**
 * The spot editor. `?from=<scenario>` opens a copy of a built-in (or the saved edit of it), `?id=<spot>`
 * opens one of the player's own, and no query starts a blank spot. The spot itself lives in browser
 * storage, so the page renders the editor and the client reads storage after hydration.
 */

import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactElement } from 'react';
import { SpotEditor } from '../../../../components/SpotEditor.tsx';
import { builtInOriginals } from '../../../../lib/spot-originals.ts';
import '../../../../styles/page.css';
import '../../../../styles/lab.css';
import '../../../../styles/spot-editor.css';

export const metadata: Metadata = {
  title: 'Spot editor',
  description:
    'Set your own cards, stacks, pot and bet, and see the equity and risk numbers worked out as you go.',
};

export default async function SpotEditorPage(): Promise<ReactElement> {
  // Per request, so the editor reads the query on the server too: a prerendered page would bail the
  // editor out to the client, and a first load would paint no spot until it hydrated.
  await connection();

  return (
    <div className="prl-container prl-lab-page">
      <header className="prl-page-head">
        <p className="prl-eyebrow">
          <a className="prl-crumb" href="/lab">
            Scenario Lab
          </a>
          {' · '}
          <a className="prl-crumb" href="/lab/spots">
            Your spots
          </a>
        </p>
        <h1 className="prl-display-2 prl-page-head__title">Spot editor</h1>
        <p className="prl-page-head__standfirst">
          Pick your cards and the board, set the stacks and the bet you face, and the numbers update as you
          go. Spots save in this browser only.
        </p>
      </header>
      <SpotEditor originals={builtInOriginals()} />
    </div>
  );
}
