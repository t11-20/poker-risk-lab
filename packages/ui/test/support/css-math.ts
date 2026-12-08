/**
 * Enough of a stylesheet for the CSS tests: a selector's declarations, media blocks, a transform's
 * arguments, and the CSS math in them. Anything it cannot read throws rather than guesses.
 */

/**
 * The declarations of the rules naming any of `selectors` in a comment-stripped sheet, later ones winning,
 * as the cascade does for one element carrying those classes when they are of equal specificity.
 */
export function declarationsOf(sheet: string, ...selectors: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, list = '', body = ''] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!list.split(',').some((part) => selectors.includes(part.trim()))) continue;
    for (const declaration of body.split(';')) {
      const [property = '', ...value] = declaration.split(':');
      if (value.length > 0) found.set(property.trim(), value.join(':').replace(/\s+/g, ' ').trim());
    }
  }
  return found;
}

/** Each `@media` block in source order: its prelude, its body, and where the whole block starts and ends. */
export function mediaBlocks(sheet: string): { prelude: string; body: string; start: number; end: number }[] {
  const blocks: { prelude: string; body: string; start: number; end: number }[] = [];
  for (let start = sheet.indexOf('@media'); start >= 0; start = sheet.indexOf('@media', start + 1)) {
    const open = sheet.indexOf('{', start);
    let depth = 1;
    let end = open + 1;
    for (; end < sheet.length && depth > 0; end += 1) {
      if (sheet[end] === '{') depth += 1;
      if (sheet[end] === '}') depth -= 1;
    }
    if (depth !== 0) throw new Error(`${sheet.slice(start, open)} is never closed`);
    blocks.push({
      prelude: sheet.slice(start + 6, open).trim(),
      body: sheet.slice(open + 1, end - 1),
      start,
      end,
    });
    start = end - 1;
  }
  return blocks;
}

/**
 * The sheet as it cascades when exactly the `applying` media queries match: their bodies stay where the
 * block sat, so source order still decides between rules of equal specificity, and every other block goes.
 */
export function withMedia(sheet: string, ...applying: readonly string[]): string {
  let out = '';
  let at = 0;
  for (const block of mediaBlocks(sheet)) {
    out += sheet.slice(at, block.start) + (applying.includes(block.prelude) ? block.body : '');
    at = block.end;
  }
  return out + sheet.slice(at);
}

/** `scale(<expr>)` and `translate(<x>, <y>)`, split at their top-level comma. */
export function argumentsOf(value: string, fn: string): string[] {
  if (!value.startsWith(`${fn}(`) || !value.endsWith(')')) throw new Error(`${value} is not a ${fn}()`);
  const inner = value.slice(fn.length + 1, -1);
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < inner.length; index += 1) {
    if (inner[index] === '(') depth += 1;
    if (inner[index] === ')') depth -= 1;
    if (inner[index] === ',' && depth === 0) {
      parts.push(inner.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts.map((part) => part.trim());
}

/**
 * The CSS math the radar rules use (`calc`, `min`, `max`, `sin`, `cos`, `atan2`, + - * /) with px read as
 * numbers, which inside the SVG they are: viewBox units.
 */
export function evaluateCss(expression: string, vars: ReadonlyMap<string, string>): number {
  let text = expression;
  for (let pass = 0; text.includes('var('); pass += 1) {
    if (pass >= 20) throw new Error(`var() never resolves in ${expression}`);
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
