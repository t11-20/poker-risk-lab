/**
 * Enough of a stylesheet to evaluate the radar rules: one selector's declarations, a transform's
 * arguments, and the CSS math in them. Anything it cannot read throws rather than guesses.
 */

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
