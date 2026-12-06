/**
 * Which spot the editor's URL names. The editor reads it from the URL on the client, because Back
 * restores the page Next rendered for the entry's first query, not for the `?id=` a save wrote after it.
 */

import type { SavedSpot } from './spot.ts';
import { editOf } from './spot-storage.ts';

export type EditorTarget =
  | { readonly mode: 'new' }
  | { readonly mode: 'from'; readonly scenarioId: string }
  | { readonly mode: 'id'; readonly id: string };

/** `URLSearchParams`, or Next's read-only copy of it. */
interface Query {
  get(name: string): string | null;
}

function present(value: string | null): string | null {
  return value === null || value === '' ? null : value;
}

/** `id` wins. An unknown `from` still opens the editor, which may hold a saved edit of a built-in now gone. */
export function editorTarget(query: Query): EditorTarget {
  const id = present(query.get('id'));
  if (id !== null) return { mode: 'id', id };
  const from = present(query.get('from'));
  return from === null ? { mode: 'new' } : { mode: 'from', scenarioId: from };
}

export function savedFor(target: EditorTarget, spots: readonly SavedSpot[]): SavedSpot | undefined {
  if (target.mode === 'id') return spots.find((spot) => spot.id === target.id);
  if (target.mode === 'from') return editOf(spots, target.scenarioId);
  return undefined;
}

/** The address of one saved spot: the whole query becomes `?id=`, and the path and fragment stay. */
export function spotAddress(href: string, id: string): string {
  const url = new URL(href);
  url.search = new URLSearchParams({ id }).toString();
  return url.href;
}
