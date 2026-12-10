import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { it, type TestContext } from 'node:test';
import { scenarioFixture } from '../src/fixtures/scenarios.ts';
import type { Spot } from '../src/lib/spot.ts';
import type { SpotReport } from '../src/lib/spot-analysis.ts';
import { draftFromScenario } from '../src/lib/spot-convert.ts';
import { validateDraft } from '../src/lib/spot-validate.ts';
import type { SpotReply, SpotRequest } from '../src/lib/spot-worker.ts';
import type { ReportState } from '../src/lib/use-spot-report.ts';

type Effect = () => (() => void) | undefined;
let state: ReportState | undefined;
let ref: { current: unknown } | undefined;
let effects: { deps: readonly unknown[]; cleanup: (() => void) | undefined }[] = [];
let pending: (() => void)[] = [];
let effectIndex = 0;

export function useState(initial: ReportState): [ReportState, (next: ReportState) => void] {
  return [
    state ?? initial,
    (next) => {
      state = next;
    },
  ];
}

export function useRef(initial: unknown): { current: unknown } {
  ref ??= { current: initial };
  return ref;
}

export function useEffect(effect: Effect, deps: readonly unknown[]): void {
  const index = effectIndex++;
  const previous = effects[index];
  if (previous !== undefined && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
  pending.push(() => {
    previous?.cleanup?.();
    effects[index] = { deps, cleanup: effect() };
  });
}

const hookUrl = new URL('../src/lib/use-spot-report.ts', import.meta.url).href;
const reactStub =
  'data:text/javascript,' +
  encodeURIComponent(`export { useEffect, useRef, useState } from ${JSON.stringify(import.meta.url)};`);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react' && context.parentURL === hookUrl) {
      return { url: reactStub, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

function priceFixture(id: string) {
  const fixture = scenarioFixture(id);
  assert.ok(fixture !== null);
  const draft = draftFromScenario(fixture.scenario);
  assert.ok(draft !== null);
  const valid = validateDraft(draft);
  assert.ok(valid.ok);
  return { spot: valid.spot, report: fixture.analysis };
}

const A = priceFixture('flop-flush-draw-price');
const B = priceFixture('turn-gutshot-price');

function stubGlobal(t: TestContext, name: string, value: unknown): void {
  const prior = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (prior === undefined) Reflect.deleteProperty(globalThis, name);
    else Object.defineProperty(globalThis, name, prior);
  });
}

async function mount(t: TestContext) {
  const { useSpotReport } = await import('../src/lib/use-spot-report.ts');
  state = undefined;
  ref = undefined;
  effects = [];
  pending = [];
  let input: Spot | null = null;
  const timers = new Map<number, () => void>();
  const sent: SpotRequest[] = [];
  let timerId = 0;
  let worker: EventTarget | undefined;
  t.after(() => {
    for (const effect of effects) effect.cleanup?.();
  });
  stubGlobal(t, 'window', {
    setTimeout: (callback: () => void) => {
      timers.set(++timerId, callback);
      return timerId;
    },
    clearTimeout: (id: number) => timers.delete(id),
  });
  stubGlobal(
    t,
    'Worker',
    class extends EventTarget {
      constructor() {
        super();
        worker = this;
      }
      postMessage(request: SpotRequest): void {
        sent.push(request);
      }
      terminate(): void {
        worker = undefined;
      }
    },
  );
  const render = (spot: Spot | null): ReportState => {
    input = spot;
    effectIndex = 0;
    const rendered = useSpotReport(spot);
    const queued = pending;
    pending = [];
    for (const effect of queued) effect();
    return state ?? rendered;
  };
  return {
    render,
    sent,
    settle: () => {
      for (const callback of timers.values()) callback();
      timers.clear();
    },
    reply: (index: number, result: SpotReport) => {
      const request = sent[index];
      assert.ok(worker !== undefined && request !== undefined, 'no worker request to reply to');
      worker.dispatchEvent(new MessageEvent<SpotReply>('message', { data: { seq: request.seq, result } }));
      return render(input);
    },
  };
}

it('keeps the last complete spot after clearing and drops it after a refusal', async (t) => {
  const hook = await mount(t);
  assert.deepEqual(hook.render(null), { kind: 'idle', previous: null });
  hook.render(A.spot);
  hook.settle();
  assert.equal(hook.reply(0, { ok: true, report: A.report }).kind, 'ready');
  assert.deepEqual(hook.render(null), { kind: 'idle', previous: A.report });
  assert.deepEqual(hook.render(B.spot), { kind: 'working', previous: A.report });
  hook.settle();
  const refusal = { ok: false, message: 'These ranges cannot all be dealt at once.' } as const;
  assert.deepEqual(hook.reply(1, refusal), { kind: 'refused', message: refusal.message });
  assert.deepEqual(hook.render(null), { kind: 'idle', previous: null });
  assert.deepEqual(hook.render(A.spot), { kind: 'working', previous: null });
});

it('blanks while the last complete edit is in flight and discards its reply and queued edit', async (t) => {
  const hook = await mount(t);
  hook.render(A.spot);
  hook.settle();
  assert.equal(hook.reply(0, { ok: true, report: A.report }).kind, 'ready');
  assert.deepEqual(hook.render(B.spot), { kind: 'working', previous: A.report });
  hook.settle();
  assert.equal(hook.sent.length, 2, 'the most recent edit must be in flight');
  assert.deepEqual(hook.render(null), { kind: 'idle', previous: null });
  assert.deepEqual(hook.reply(1, { ok: true, report: B.report }), { kind: 'idle', previous: null });

  hook.render(B.spot);
  hook.settle();
  hook.render(A.spot);
  hook.settle();
  assert.equal(hook.sent.length, 3, 'one request is queued behind the worker');
  assert.deepEqual(hook.render(null), { kind: 'idle', previous: null });
  assert.deepEqual(hook.reply(2, { ok: true, report: B.report }), { kind: 'idle', previous: null });
  assert.equal(hook.sent.length, 3, 'a queued request for a cleared field must not be sent');
});
