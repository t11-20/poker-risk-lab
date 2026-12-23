import type { DeleteAccountResponse } from '@prl/contracts';
import { type ApiRequestError, deleteAccount, fetchSession, isSignedOut } from './api.ts';

export type DeletionAnswer =
  | { readonly kind: 'deleted'; readonly receipt: DeleteAccountResponse }
  /** An earlier press deleted it, and only the answer was lost. */
  | { readonly kind: 'gone' }
  /** The request may have been carried out. Said until another press settles it. */
  | { readonly kind: 'unsure' }
  | { readonly kind: 'refused'; readonly message: string };

/** A 5xx is not a refusal: the API can fail after the erasure has committed. */
function refusedOutright(error: ApiRequestError): boolean {
  return error.requestId !== null && error.status < 500;
}

/**
 * One press. `unsure` is whether the last one went unanswered: then only a session that has ended, a
 * receipt, or the API saying the account is still there settles what that press did. A refusal speaks
 * for its own press only, because a reload forgets that an earlier one went unanswered.
 */
export async function pressDelete(unsure: boolean): Promise<DeletionAnswer> {
  const session = await fetchSession();
  if (unsure && session.ok && session.data.user === null) return { kind: 'gone' };
  const token = session.ok ? session.data.csrfToken : null;
  if (token === null) {
    if (unsure) return { kind: 'unsure' };
    return {
      kind: 'refused',
      message:
        'Something went wrong before anything was sent, so this press deleted nothing. Reload the page ' +
        'and try again.',
    };
  }
  const result = await deleteAccount(token);
  if (result.ok) return { kind: 'deleted', receipt: result.data };
  if (unsure && isSignedOut(result.error)) return { kind: 'gone' };
  // Its own message already says that nothing was removed.
  const blocked = result.error.code === 'account_deletion_blocked';
  if ((unsure && !blocked) || !refusedOutright(result.error)) return { kind: 'unsure' };
  return {
    kind: 'refused',
    message: `${result.error.message}${blocked ? '' : ' This press deleted nothing.'}`,
  };
}
