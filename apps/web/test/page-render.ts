/**
 * Runs an app page as a server render would, with every fetch answered by the test. Node strips types
 * but not JSX, so `.tsx` goes through Next's own SWC, as mount-path.ts does.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime.js';
import type { ReactElement } from 'react';

interface Swc {
  loadBindings(): Promise<void>;
  transformSync(source: string, options: object): { readonly code: string };
}

const require = createRequire(import.meta.url);
require('next/dist/server/node-environment-baseline');
const swc = require('next/dist/build/swc') as Swc;
await swc.loadBindings();

interface CacheDispatcher {
  getCacheForType<T>(create: () => T): T;
  cacheSignal(): null;
  getOwner(): null;
}

/**
 * React's own server `cache()`, which memoises only while a request's dispatcher is installed, as Next
 * installs one per request. The default build's `cache()` never memoises, so a page could fetch twice.
 */
const reactServer = require(join(dirname(require.resolve('react')), 'react.react-server.js')) as {
  readonly cache: unknown;
  readonly __SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: object;
};
const request = new AsyncLocalStorage<CacheDispatcher>();
Object.defineProperty(reactServer.__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, 'A', {
  get: () => request.getStore() ?? null,
});
export const serverCache = reactServer.cache as typeof import('react').cache;

const SRC = new URL('../src/', import.meta.url).href;
/** React with the server `cache()`. Generated: TypeScript refuses `export *` from React's types. */
const REACT_WITH_SERVER_CACHE = 'prl-test:react-with-server-cache';
const REACT_WITH_SERVER_CACHE_SOURCE =
  `export * from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)};\n` +
  `export { serverCache as cache } from ${JSON.stringify(import.meta.url)};\n`;

/** One server request: everything `cache()` memoises inside `run` is shared, and nothing outside it. */
export function withRequest<T>(run: () => Promise<T>): Promise<T> {
  const caches = new Map<() => unknown, unknown>();
  const dispatcher: CacheDispatcher = {
    getCacheForType<C>(create: () => C): C {
      if (!caches.has(create)) caches.set(create, create());
      return caches.get(create) as C;
    },
    cacheSignal: () => null,
    getOwner: () => null,
  };
  return request.run(dispatcher, run);
}

/** Next's request stores let pages call cookies() as an anonymous reader. */
export function withAnonymousRequest<T>(route: string, run: () => Promise<T>): Promise<T> {
  return withReaderRequest(route, {}, run);
}

export function withReaderRequest<T>(
  route: string,
  cookies: Readonly<Record<string, string>>,
  run: () => Promise<T>,
): Promise<T> {
  const { workAsyncStorage } = require('next/dist/server/app-render/work-async-storage.external') as {
    workAsyncStorage: AsyncLocalStorage<{ route: string }>;
  };
  const { workUnitAsyncStorage } =
    require('next/dist/server/app-render/work-unit-async-storage.external') as {
      workUnitAsyncStorage: AsyncLocalStorage<object>;
    };
  const get = (name: string) => (cookies[name] === undefined ? undefined : { name, value: cookies[name] });
  return workAsyncStorage.run({ route }, () =>
    workUnitAsyncStorage.run({ type: 'request', phase: 'render', cookies: { get } }, () => withRequest(run)),
  );
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      return nextResolve(new URL(`../src/${specifier.slice(2)}`, import.meta.url).href, context);
    }
    // Next's bare subpaths are CommonJS files with no `exports` map, so ESM resolution needs the extension.
    if (specifier === 'next/link' || specifier === 'next/headers' || specifier === 'next/navigation')
      return nextResolve(`${specifier}.js`, context);
    // App code only: react-dom and the packages keep the React they were built against.
    if (specifier === 'react' && context.parentURL?.startsWith(SRC)) {
      return { url: REACT_WITH_SERVER_CACHE, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === REACT_WITH_SERVER_CACHE) {
      return { format: 'module', source: REACT_WITH_SERVER_CACHE_SOURCE, shortCircuit: true };
    }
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
const { createElement } = await import('react');
// Loaded together: an SWC parse installs Next's require hook, and a later load would get another context.
await import('next/navigation.js');
const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime.js');

/** A specifier the type checker cannot follow, so the test program does not take in the app's JSX. */
export async function importPage<T>(fromTest: string): Promise<T> {
  const url = new URL(fromTest, import.meta.url).href;
  return (await import(url)) as T;
}

export interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
  readonly cookie?: string;
}

/** A promise holds the answer back, so a test can see which requests were sent before any came back. */
export type FetchAnswer = (call: FetchCall) => Response | Error | Promise<Response | Error>;

export async function withStubbedFetch<T>(
  answer: FetchAnswer,
  run: (calls: readonly FetchCall[]) => Promise<T>,
): Promise<T> {
  const calls: FetchCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const cookie = new Headers(init?.headers).get('cookie');
    const call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body,
      ...(cookie === null ? {} : { cookie }),
    };
    calls.push(call);
    return Promise.resolve(answer(call)).then((answered) =>
      answered instanceof Error ? Promise.reject(answered) : answered,
    );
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

/** Next always mounts a router above a page, and `useRouter` throws without one. */
export const markup = (element: ReactElement): string =>
  renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as AppRouterInstance }, element));

const VOID_TAGS = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));

/** Direct element children of a fragment of React's server-rendered markup. */
export function directChildTags(html: string): string[] {
  const children: string[] = [];
  let depth = 0;
  for (const [tag, closing, name = ''] of html.matchAll(
    /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/giu,
  )) {
    if (name === '') continue;
    if (closing === '/') {
      depth -= 1;
    } else {
      if (depth === 0) children.push(name);
      if (!VOID_TAGS.has(name) && !tag.endsWith('/>')) depth += 1;
    }
  }
  if (depth !== 0) throw new Error('unbalanced server-rendered fragment');
  return children;
}
