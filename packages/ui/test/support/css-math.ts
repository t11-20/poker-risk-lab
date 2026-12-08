/**
 * Enough of a stylesheet for the CSS tests: a selector's declarations, conditional blocks, a transform's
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

/** Where the block opened by the first `{` after `from` closes, braces balanced. */
function blockEnd(sheet: string, from: number): number {
  let depth = 0;
  for (let index = sheet.indexOf('{', from); index >= 0 && index < sheet.length; index += 1) {
    if (sheet[index] === '{') depth += 1;
    else if (sheet[index] === '}' && --depth === 0) return index;
  }
  throw new Error(`the block after ${from} never closes`);
}

/** The bodies of every block whose head is `head` (an at-rule such as `@media (width < 20em)`), joined. */
export function atRuleBodies(sheet: string, head: string): string {
  const bodies: string[] = [];
  for (let at = sheet.indexOf(`${head} {`); at >= 0; at = sheet.indexOf(`${head} {`, at + 1)) {
    bodies.push(sheet.slice(sheet.indexOf('{', at) + 1, blockEnd(sheet, at)));
  }
  if (bodies.length === 0) throw new Error(`no "${head}" block`);
  return bodies.join('\n');
}

/** `sheet` with every at-rule block removed, so only rules that apply at every size remain. */
export function withoutAtRules(sheet: string): string {
  let out = sheet;
  for (let head = out.indexOf('@'); head >= 0; head = out.indexOf('@')) {
    out = out.slice(0, head) + out.slice(blockEnd(out, head) + 1);
  }
  return out;
}

/** What the rules outside any at-rule set `property` to for `selector`, the last one winning. */
export function ruleValue(sheet: string, selector: string, property: string): string | undefined {
  return declarationsOf(withoutAtRules(sheet), selector).get(property);
}

export interface ConditionalBlock {
  /** A media query's bare prelude, or `@container …` / `@supports …` in full. */
  readonly condition: string;
  readonly prelude: string;
  readonly body: string;
  readonly start: number;
  readonly end: number;
}

const CONDITIONAL = new Set(['media', 'container', 'supports']);
/** At-rules that hold no style rule for an element, so leaving them out changes no cascade. */
const INERT = new Set(['keyframes', 'font-face', 'property', 'counter-style', 'page']);

/**
 * Each top-level conditional group in source order. Any other at-rule with a block throws, because
 * `@layer` or `@scope` would change the cascade in a way `declarationsOf` does not model.
 */
export function conditionalBlocks(sheet: string): ConditionalBlock[] {
  const blocks: ConditionalBlock[] = [];
  let depth = 0;
  for (let at = 0; at < sheet.length; at += 1) {
    if (sheet[at] === '{') depth += 1;
    if (sheet[at] === '}') depth -= 1;
    if (sheet[at] !== '@' || depth !== 0) continue;
    const keyword = /^@([a-z-]+)/u.exec(sheet.slice(at))?.[1] ?? '';
    const open = sheet.indexOf('{', at);
    const semicolon = sheet.indexOf(';', at);
    if (open < 0 || (semicolon >= 0 && semicolon < open)) continue;
    let level = 1;
    let end = open + 1;
    for (; end < sheet.length && level > 0; end += 1) {
      if (sheet[end] === '{') level += 1;
      if (sheet[end] === '}') level -= 1;
    }
    if (level !== 0) throw new Error(`${sheet.slice(at, open)} is never closed`);
    if (CONDITIONAL.has(keyword)) {
      const prelude = sheet.slice(at + keyword.length + 1, open).trim();
      const condition = keyword === 'media' ? prelude : `@${keyword} ${prelude}`;
      blocks.push({ condition, prelude, body: sheet.slice(open + 1, end - 1), start: at, end });
    } else if (INERT.has(keyword)) {
      blocks.push({ condition: `@${keyword}`, prelude: '', body: '', start: at, end });
    } else {
      throw new Error(`cannot read @${keyword}`);
    }
    at = end - 1;
  }
  return blocks;
}

/** Each top-level `@media` block in source order: its prelude, its body, and where the block sits. */
export function mediaBlocks(sheet: string): ConditionalBlock[] {
  return conditionalBlocks(sheet).filter((block) => block.condition === block.prelude);
}

/** Every condition a rule in `sheet` can sit under, with the ones enclosing it first, each path once. */
export function conditionPaths(sheet: string, enclosing: readonly string[] = []): string[][] {
  const found = new Map<string, string[]>();
  for (const block of conditionalBlocks(sheet)) {
    if (block.body === '') continue;
    const path = [...enclosing, block.condition];
    for (const inner of [path, ...conditionPaths(block.body, path)]) found.set(inner.join('\n'), inner);
  }
  return [...found.values()];
}

/** Every condition a rule in `sheet` can sit under, nested ones included, each once. */
export function conditionsOf(sheet: string): string[] {
  return [...new Set(conditionPaths(sheet).flat())];
}

/**
 * The sheet as it cascades when exactly the `applying` conditions hold: their bodies stay where the
 * block sat, so source order still decides between rules of equal specificity, and every other block
 * goes, a container or feature query as much as a media query.
 */
export function withMedia(sheet: string, ...applying: readonly string[]): string {
  let out = '';
  let at = 0;
  for (const block of conditionalBlocks(sheet)) {
    const body = applying.includes(block.condition) ? withMedia(block.body, ...applying) : '';
    out += sheet.slice(at, block.start) + body;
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
