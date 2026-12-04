/**
 * Seeded inputs for the view properties. The hands come from the real engine, imported by path as
 * `apps/web/test/seat-plate-short-call.test.ts` does, because `@prl/ui` must not depend on it.
 */

import {
  type Action,
  applyAction,
  createDeterministicRandomForTests,
  type HandState,
  legalActions,
  startHand,
} from '../../../poker-engine/src/index.ts';

/** mulberry32: a uint32 seed to floats in [0, 1), so a failing seed replays exactly. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function intBelow(next: () => number, bound: number): number {
  return Math.floor(next() * bound);
}

/** The neighbouring doubles, so an edge is checked on both sides of its exact bit pattern. */
export function nextUp(value: number): number {
  const bits = new BigInt64Array(new Float64Array([value]).buffer);
  bits[0] = (bits[0] ?? 0n) + (value >= 0 ? 1n : -1n);
  return new Float64Array(bits.buffer)[0] ?? Number.NaN;
}

export function nextDown(value: number): number {
  if (value === 0) return -Number.MIN_VALUE;
  const bits = new BigInt64Array(new Float64Array([value]).buffer);
  bits[0] = (bits[0] ?? 0n) + (value > 0 ? -1n : 1n);
  return new Float64Array(bits.buffer)[0] ?? Number.NaN;
}

/** Every state at which some seat was asked to act, with the hand it belongs to. */
export interface Decision {
  readonly seed: number;
  readonly state: HandState;
  readonly seat: number;
  readonly action: Action;
  readonly after: HandState;
}

/**
 * One hand of 2-6 seats whose stacks straddle the blinds and each other, so short all-in calls, exact
 * all-in calls and ordinary calls all occur. Choices favour calling, because calls are the subject.
 */
export function playHand(seed: number): { readonly decisions: Decision[]; readonly final: HandState } {
  const next = mulberry32(seed);
  const bigBlind = [2, 10, 20][intBelow(next, 3)] ?? 10;
  const dealt = 2 + intBelow(next, 5);
  const seats = Array.from({ length: dealt }, (_, seat) => {
    const roll = intBelow(next, 4);
    const stack =
      roll === 0
        ? 1 + intBelow(next, bigBlind * 2)
        : roll === 1
          ? bigBlind * 2 + intBelow(next, bigBlind * 8)
          : bigBlind * (10 + intBelow(next, 90));
    return { seat, playerId: `p${seat}`, stack };
  });
  let state = startHand({
    handId: `hand-${seed}`,
    roomId: 'room-view-properties',
    handNumber: 1,
    config: { smallBlind: bigBlind / 2, bigBlind, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
    buttonSeat: intBelow(next, dealt),
    seats,
    random: createDeterministicRandomForTests(seed),
  }).state;

  const decisions: Decision[] = [];
  for (let step = 0; step < 200 && state.toAct !== null; step += 1) {
    const seat = state.toAct;
    const offered = legalActions(state, seat);
    const roll = next();
    const has = (type: string) => offered.find((action) => action.type === type);
    let action: Action;
    const sized = has('raise') ?? has('bet');
    if (roll < 0.12 && has('fold') !== undefined) action = { type: 'fold' };
    else if (roll < 0.3 && sized?.minTo !== undefined && sized.maxTo !== undefined) {
      const { minTo, maxTo } = sized;
      const to = next() < 0.4 ? maxTo : minTo + intBelow(next, maxTo - minTo + 1);
      action = { type: sized.type as 'bet' | 'raise', to };
    } else if (has('call') !== undefined) action = { type: 'call' };
    else action = { type: 'check' };
    const after = applyAction(state, seat, action).state;
    decisions.push({ seed, state, seat, action, after });
    state = after;
  }
  if (state.toAct !== null) throw new Error(`seed ${seed}: the hand did not finish in 200 actions`);
  return { decisions, final: state };
}

/**
 * The CSS math in the radar rules (`calc`, `min`, `max`, `sin`, `cos`, `atan2`, + - * /), px read as
 * viewBox units. Written here, not imported from `radar-room.test.ts`, so that file's tests do not rerun.
 */
export function evaluateCss(expression: string, vars: ReadonlyMap<string, string>): number {
  let text = expression;
  for (let pass = 0; text.includes('var('); pass += 1) {
    if (pass > 20) throw new Error(`var() never resolves in ${expression}`);
    text = text.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
      const value = vars.get(name);
      if (value === undefined) throw new Error(`${name} has no value`);
      return `(${value})`;
    });
  }
  const tokens = text.match(/\d*\.?\d+(?:e[-+]?\d+)?(?:px)?|[a-z0-9]+\(|[-+*/(),]/g) ?? [];
  if (tokens.join('') !== text.replace(/\s+/g, '')) throw new Error(`unparsed text in ${text}`);
  let at = 0;
  const take = (): string => tokens[at++] ?? '';
  const calls: Record<string, (args: number[]) => number> = {
    'calc(': ([a = Number.NaN]) => a,
    'min(': (args) => Math.min(...args),
    'max(': (args) => Math.max(...args),
    'sin(': ([a = Number.NaN]) => Math.sin(a),
    'cos(': ([a = Number.NaN]) => Math.cos(a),
    'atan2(': ([y = Number.NaN, x = Number.NaN]) => Math.atan2(y, x),
  };
  const closing = (): void => {
    if (take() !== ')') throw new Error(`expected ) in ${text}`);
  };
  const operand = (): number => {
    const token = take();
    if (token === '(') {
      const value = additive();
      closing();
      return value;
    }
    if (token === '-') return -operand();
    const call = calls[token];
    if (call !== undefined) {
      const args = [additive()];
      while (tokens[at] === ',') {
        at += 1;
        args.push(additive());
      }
      closing();
      return call(args);
    }
    const number = Number.parseFloat(token);
    if (!Number.isFinite(number)) throw new Error(`unexpected ${token} in ${text}`);
    return number;
  };
  const multiplicative = (): number => {
    let value = operand();
    while (tokens[at] === '*' || tokens[at] === '/') {
      const op = take();
      value = op === '*' ? value * operand() : value / operand();
    }
    return value;
  };
  const additive = (): number => {
    let value = multiplicative();
    while (tokens[at] === '+' || tokens[at] === '-') {
      const op = take();
      value = op === '+' ? value + multiplicative() : value - multiplicative();
    }
    return value;
  };
  const result = additive();
  if (at !== tokens.length) throw new Error(`trailing tokens in ${text}`);
  return result;
}

/** The declarations of one selector in a comment-stripped sheet; later ones win, as in the cascade. */
export function declarationsOf(sheet: string, selector: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, list = '', body = ''] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!list.split(',').some((part) => part.trim() === selector)) continue;
    for (const declaration of body.split(';')) {
      const [property = '', ...value] = declaration.split(':');
      if (value.length > 0) found.set(property.trim(), value.join(':').replace(/\s+/g, ' ').trim());
    }
  }
  return found;
}

/** The arguments of `fn(...)`, split at top-level commas. */
export function argumentsOf(value: string, fn: string): string[] {
  if (!value.startsWith(`${fn}(`) || !value.endsWith(')')) throw new Error(`${value} is not ${fn}()`);
  const inner = value.slice(fn.length + 1, -1);
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < inner.length; index += 1) {
    if (inner[index] === '(') depth += 1;
    if (inner[index] === ')') depth -= 1;
    if (inner[index] === ',' && depth === 0) {
      parts.push(inner.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(inner.slice(start).trim());
  return parts;
}
