import { registerHooks } from 'node:module';
import { mock, type TestContext } from 'node:test';
import * as react from 'react';
import { importPage } from './page-render.ts';

const {
  useState: renderState,
  useReducer: renderReducer,
  useRef: renderRef,
  useEffect: renderEffect,
  useMemo: renderMemo,
  useCallback: renderCallback,
} = react;
type Effect = react.EffectCallback;
type Deps = readonly unknown[] | undefined;

/** The Node render harness has no commit phase. Tests attach their refs before running effects. */
export class ClientHooks {
  private cursor = 0;
  private readonly slots: unknown[] = [];
  private readonly effects: (() => void)[] = [];
  private readonly cleanups = new Map<number, () => void>();

  render<T>(run: () => T): T {
    this.cursor = 0;
    active = this;
    try {
      return run();
    } finally {
      active = undefined;
    }
  }

  commit(): void {
    for (const run of this.effects.splice(0)) run();
  }

  unmount(): void {
    for (const cleanup of this.cleanups.values()) cleanup();
  }

  slot<T>(initial: () => T): T {
    const index = this.cursor++;
    if (!(index in this.slots)) this.slots[index] = initial();
    return this.slots[index] as T;
  }

  memo<T>(create: () => T, deps: Deps): T {
    const slot = this.slot<{ entry?: { deps: Deps; value: T } }>(() => ({}));
    const previous = slot.entry;
    if (
      deps !== undefined &&
      previous?.deps?.length === deps.length &&
      deps.every((dep, index) => Object.is(dep, previous.deps?.[index]))
    ) {
      return previous.value;
    }
    const value = create();
    slot.entry = { deps, value };
    return value;
  }

  effect(run: Effect, deps: Deps): void {
    const index = this.cursor;
    this.memo(() => {
      this.effects.push(() => {
        this.cleanups.get(index)?.();
        const cleanup = run();
        if (typeof cleanup === 'function') this.cleanups.set(index, cleanup);
        else this.cleanups.delete(index);
      });
    }, deps);
  }
}

let active: ClientHooks | undefined;

export function useState<T>(initial: T | (() => T)): [T, react.Dispatch<react.SetStateAction<T>>] {
  if (active === undefined) return renderState(initial);
  const slot = active.slot(() => ({
    value: typeof initial === 'function' ? (initial as () => T)() : initial,
  }));
  return [
    slot.value,
    (next) => {
      slot.value = typeof next === 'function' ? (next as (value: T) => T)(slot.value) : next;
    },
  ];
}

export function useReducer<State, Action>(reduce: (state: State, action: Action) => State, initial: State) {
  if (active === undefined) return renderReducer(reduce, initial);
  const slot = active.slot(() => ({ value: initial }));
  return [
    slot.value,
    (action: Action) => {
      slot.value = reduce(slot.value, action);
    },
  ] as const;
}

export function useRef<T>(initial: T): { current: T } {
  return active === undefined ? renderRef(initial) : active.slot(() => ({ current: initial }));
}

export function useEffect(run: Effect, deps: Deps): void {
  if (active === undefined) renderEffect(run, deps);
  else active.effect(run, deps);
}

export function useMemo<T>(create: () => T, deps: readonly unknown[]): T {
  return active === undefined ? renderMemo(create, deps) : active.memo(create, deps);
}

export function useCallback<Args extends unknown[], Result>(
  run: (...args: Args) => Result,
  deps: readonly unknown[],
) {
  return active === undefined ? renderCallback(run, deps) : active.memo(() => mock.fn(run), deps);
}

export function importWithClientHooks<T>(path: string, ...dependencies: readonly string[]): Promise<T> {
  const parents = [path, ...dependencies].map((name) => new URL(name, import.meta.url).href);
  const hooks = 'useState, useReducer, useRef, useEffect, useMemo, useCallback';
  const shim = `data:text/javascript,${encodeURIComponent(`
    export * from ${JSON.stringify(import.meta.resolve('react'))};
    export { ${hooks} } from ${JSON.stringify(import.meta.url)};
  `)}`;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'react' && context.parentURL !== undefined && parents.includes(context.parentURL)) {
        return { url: shim, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  return importPage<T>(path).finally(() => hook.deregister());
}

export function stubBrowserGlobal(t: TestContext, name: 'document' | 'window', value: object): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (original === undefined) Reflect.deleteProperty(globalThis, name);
    else Object.defineProperty(globalThis, name, original);
  });
}
