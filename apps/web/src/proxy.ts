/**
 * Puts the Content-Security-Policy on every HTML response and mints the guest session. Next 16 names
 * this file convention `proxy`.
 *
 * The policy needs a per-response nonce for the inline RSC scripts, so it cannot live in `headers()`.
 * It goes on the forwarded REQUEST headers, which Next's renderer reads to stamp its script tags, and
 * on the RESPONSE, which the browser enforces. Setting only the response gives a page that never hydrates.
 */

import { type NextRequest, NextResponse } from 'next/server';
import { CSP_HEADER, contentSecurityPolicy, SECURITY_HEADERS } from '@/lib/csp.ts';
import {
  GUEST_MINT_TIMEOUT_MS,
  hasSessionCookie,
  isDocumentNavigation,
  isPrefetch,
  mintGuestSession,
  pathNeedsGuest,
} from '@/lib/guest-bootstrap.ts';
import { publicOriginFor } from '@/lib/public-origin.ts';

/** 16 bytes from Web Crypto, base64. Never `Math.random`, because a predictable nonce is no nonce. */
function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const nonce = newNonce();
  // `NODE_ENV` is `development` only under `next dev`, so dev allowances cannot reach a built image.
  const policy = contentSecurityPolicy({
    nonce,
    development: process.env.NODE_ENV === 'development',
  });

  // The copy Next's renderer reads.
  const forwarded = new Headers(request.headers);
  // The root layout reads `x-nonce` through `next/headers` to stamp the theme boot script.
  forwarded.set('x-nonce', nonce);
  forwarded.set(CSP_HEADER, policy);

  const minted = await bootstrapGuest(request, forwarded);

  const response = NextResponse.next({ request: { headers: forwarded } });

  // The copy the browser enforces.
  response.headers.set(CSP_HEADER, policy);
  for (const [name, value] of SECURITY_HEADERS) response.headers.set(name, value);
  for (const cookie of minted) response.headers.append('set-cookie', cookie);
  return response;
}

/**
 * Returns the `Set-Cookie` values, usually none. Every failure is swallowed, because the screens tell
 * the truth about what was recorded either way and a reader must not get an error page for this.
 */
async function bootstrapGuest(request: NextRequest, forwarded: Headers): Promise<readonly string[]> {
  if (!pathNeedsGuest(request.nextUrl.pathname)) return [];
  if (hasSessionCookie(request.headers.get('cookie'))) return [];
  // A `<link rel="prefetch">` or a link scanner must not create an account.
  if (isPrefetch(request.headers)) return [];
  if (!isDocumentNavigation(request.headers)) return [];

  try {
    const minted = await mintGuestSession({
      // The PUBLIC origin. The API exact-matches it against its allowlist, so the container's own
      // address makes every mint a 403 behind a proxy (see `lib/public-origin.ts`).
      origin: publicOriginFor({
        env: process.env,
        headers: request.headers,
        requestOrigin: request.nextUrl.origin,
      }),
      signal: AbortSignal.timeout(GUEST_MINT_TIMEOUT_MS),
    });
    if (minted === null) return [];
    const existing = forwarded.get('cookie');
    forwarded.set(
      'cookie',
      [existing, ...minted.requestCookies].filter((part) => part !== null && part !== '').join('; '),
    );
    return minted.setCookies;
  } catch {
    return [];
  }
}

export const config = {
  matcher: [
    /*
     * Everything except static assets, the API rewrite and the favicon, as a negative lookahead so a
     * new page cannot be left out. The API sets its own security headers through helmet.
     */
    /*
     * Only `next-router-prefetch` is excluded. It gets a 264-byte routing stub, while
     * `purpose: prefetch` gets the full 38KB document and so must get the policy.
     */
    {
      source: '/((?!api|_next/static|_next/image|favicon.ico).*)',
      missing: [{ type: 'header', key: 'next-router-prefetch' }],
    },
  ],
};
