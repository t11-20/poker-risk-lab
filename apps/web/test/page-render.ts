/**
 * Runs an app page as a server render would, with every fetch answered by the test. Node strips types
 * but not JSX, so `.tsx` goes through Next's own SWC, as mount-path.ts does.
 */

import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { ReactElement } from 'react';

interface Swc {
  loadBindings(): Promise<void>;
  transformSync(source: string, options: object): { readonly code: string };
}

const swc = createRequire(import.meta.url)('next/dist/build/swc') as Swc;
await swc.loadBindings();

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      return nextResolve(new URL(`../src/${specifier.slice(2)}`, import.meta.url).href, context);
    }
    // Next's bare subpath is a CommonJS file with no `exports` map, so ESM resolution needs the extension.
    if (specifier === 'next/link') return nextResolve('next/link.js', context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const filename = fileURLToPath(url);
    const { code } = swc.transformSync(readFileSync(filename, 'utf8'), {
      filename,
      jsc: {
        parser: { syntax: 'typescript', tsx: true },
        target: 'es2022',
        transform: { react: { runtime: 'automatic' } },
      },
      module: { type: 'es6' },
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

const { renderToStaticMarkup } = await import('react-dom/server');

/** A specifier the type checker cannot follow, so the test program does not take in the app's JSX. */
export async function importPage<T>(fromTest: string): Promise<T> {
  const url = new URL(fromTest, import.meta.url).href;
  return (await import(url)) as T;
}

export interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

export type FetchAnswer = (call: FetchCall) => Response | Error;

export async function withStubbedFetch<T>(
  answer: FetchAnswer,
  run: (calls: readonly FetchCall[]) => Promise<T>,
): Promise<T> {
  const calls: FetchCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const call = { url: String(input), method: init?.method ?? 'GET', body };
    calls.push(call);
    const answered = answer(call);
    return answered instanceof Error ? Promise.reject(answered) : Promise.resolve(answered);
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** The anonymous handshake every server-side POST starts with. */
export function sessionAnswer(): Response {
  const response = json(200, { user: null, csrfToken: 'token-abc', protocolVersion: 1, oidcEnabled: false });
  response.headers.append('set-cookie', 'prl_csrf=secret-1; Path=/; HttpOnly; SameSite=Lax');
  return response;
}

export const outage = (): Error => new TypeError('connect ECONNREFUSED');

export const markup = (element: ReactElement): string => renderToStaticMarkup(element);
