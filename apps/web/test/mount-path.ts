/**
 * Whether a JSX element is mounted on every render of a component, read from Next's own SWC parse.
 * A region inserted already holding its sentence is announced by nothing, so the walk only steps where
 * React keeps one element for the component's lifetime: intrinsic children, single-return components,
 * and never through a `{...}` child, a ternary, an early return or a `key`.
 */

import { createRequire } from 'node:module';

export interface SwcNode {
  readonly type: string;
  readonly [field: string]: unknown;
}

interface Swc {
  loadBindings(): Promise<void>;
  parse(source: string, options: { filename: string; comments: boolean }): Promise<SwcNode>;
}

const swc = createRequire(import.meta.url)('next/dist/build/swc') as Swc;
await swc.loadBindings();

export const parseTsx = (source: string, filename: string): Promise<SwcNode> =>
  swc.parse(source, { filename, comments: false });

const isNode = (value: unknown): value is SwcNode =>
  typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';

const field = (node: SwcNode, name: string): SwcNode | null => {
  const value = node[name];
  return isNode(value) ? value : null;
};

const list = (node: SwcNode | null, name: string): readonly unknown[] => {
  const value = node?.[name];
  return Array.isArray(value) ? value : [];
};

const NESTED_FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);

/** Every node under `root` that `keep` accepts, not descending into nested functions when `ownBody`. */
export function nodesIn(root: unknown, keep: (node: SwcNode) => boolean, ownBody = false): SwcNode[] {
  const found: SwcNode[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    if (isNode(value)) {
      if (keep(value)) found.push(value);
      if (ownBody && NESTED_FUNCTIONS.has(value.type)) return;
    }
    for (const child of Object.values(value)) visit(child);
  };
  if (isNode(root)) for (const child of Object.values(root)) visit(child);
  else visit(root);
  return found;
}

export const elementName = (node: SwcNode): string => {
  const name = field(field(node, 'opening') ?? node, 'name');
  return typeof name?.['value'] === 'string' ? name['value'] : '';
};

export const attribute = (element: SwcNode, name: string): SwcNode | null => {
  for (const attr of list(field(element, 'opening'), 'attributes')) {
    if (isNode(attr) && attr.type === 'JSXAttribute' && field(attr, 'name')?.['value'] === name) return attr;
  }
  return null;
};

export const stringAttribute = (element: SwcNode, name: string): string | null => {
  const value = field(attribute(element, name) ?? { type: '' }, 'value');
  return value?.type === 'StringLiteral' && typeof value['value'] === 'string' ? value['value'] : null;
};

/** A spread that names `key` anywhere remounts the element as surely as the attribute does. */
function carriesKey(element: SwcNode): boolean {
  if (attribute(element, 'key') !== null) return true;
  return list(field(element, 'opening'), 'attributes').some(
    (attr) =>
      isNode(attr) &&
      attr.type === 'SpreadElement' &&
      nodesIn(attr, (node) => node['value'] === 'key').length > 0,
  );
}

/** Function components declared at the top of a module, by name. */
export function componentsIn(module: SwcNode): Map<string, SwcNode> {
  const found = new Map<string, SwcNode>();
  for (const item of list(module, 'body')) {
    if (!isNode(item)) continue;
    const declaration = item.type === 'ExportDeclaration' ? field(item, 'declaration') : item;
    if (declaration?.type === 'FunctionDeclaration') {
      found.set(String(field(declaration, 'identifier')?.['value']), declaration);
    }
    for (const declarator of list(
      declaration?.type === 'VariableDeclaration' ? declaration : null,
      'declarations',
    )) {
      const init = isNode(declarator) ? field(declarator, 'init') : null;
      if (isNode(declarator) && init !== null && NESTED_FUNCTIONS.has(init.type)) {
        found.set(String(field(declarator, 'id')?.['value']), init);
      }
    }
  }
  for (const name of found.keys()) if (!/^[A-Z]/u.test(name)) found.delete(name);
  return found;
}

/** The one element a component renders, or why it does not always render the same one. */
function rendered(name: string, component: SwcNode): SwcNode | string {
  const body = field(component, 'body');
  let expression: SwcNode | null = body;
  if (body?.type === 'FunctionBody' || body?.type === 'BlockStatement') {
    const returns = nodesIn(body, (node) => node.type === 'ReturnStatement', true);
    if (returns.length !== 1) return `${name} returns from ${String(returns.length)} places`;
    expression = field(returns[0] as SwcNode, 'argument');
  }
  while (expression?.type === 'ParenthesisExpression') expression = field(expression, 'expression');
  if (expression?.type === 'JSXElement' || expression?.type === 'JSXFragment') return expression;
  return `${name} returns a ${expression?.type ?? 'nothing'}, not one element`;
}

/**
 * The elements from `start`'s render down to `target`, each mounted whenever its parent is, or null.
 * `blocked` collects each refused step that led towards `target`, which is what a failure message needs.
 */
export function mountPath(
  start: string,
  target: SwcNode,
  components: ReadonlyMap<string, SwcNode>,
  blocked: string[],
): SwcNode[] | null {
  const entered = new Set<string>();
  const reaching = new Map<SwcNode, boolean>();
  const leadsTo = (node: SwcNode): boolean => {
    const known = reaching.get(node);
    if (known !== undefined) return known;
    reaching.set(node, false);
    const elements = nodesIn(node, (inner) => inner.type === 'JSXElement');
    const reaches =
      node === target ||
      elements.some((inner) => inner === target) ||
      [node, ...elements].some((inner) => {
        const component = components.get(elementName(inner));
        return inner.type === 'JSXElement' && component !== undefined && leadsTo(component);
      });
    reaching.set(node, reaches);
    return reaches;
  };
  const refuse = (towards: SwcNode, reason: string): null => {
    if (leadsTo(towards)) blocked.push(reason);
    return null;
  };
  const walk = (node: SwcNode, trail: readonly SwcNode[]): SwcNode[] | null => {
    const here = [...trail, node];
    if (node.type === 'JSXElement' && carriesKey(node))
      return refuse(node, `<${elementName(node)}> carries a key`);
    if (node === target) return here;
    if (node.type === 'JSXElement') {
      const name = elementName(node);
      const component = components.get(name);
      if (component !== undefined) {
        if (entered.has(name)) return null;
        entered.add(name);
        const root = rendered(name, component);
        return typeof root === 'string' ? refuse(component, root) : walk(root, here);
      }
      // Another package's component may render its children conditionally; this walk cannot see.
      if (!/^[a-z]/u.test(name)) return null;
    } else if (node.type !== 'JSXFragment') {
      return null;
    }
    for (const child of list(node, 'children')) {
      if (!isNode(child)) continue;
      if (child.type === 'JSXElement' || child.type === 'JSXFragment') {
        const path = walk(child, here);
        if (path !== null) return path;
      } else if (child.type === 'JSXExpressionContainer') {
        for (const inner of nodesIn(child, (n) => n.type === 'JSXElement')) {
          refuse(inner, `<${elementName(inner)}> is inside a {...} child, which mounts it only sometimes`);
        }
      }
    }
    return null;
  };
  const component = components.get(start);
  if (component === undefined) {
    blocked.push(`no component named ${start}`);
    return null;
  }
  const root = rendered(start, component);
  if (typeof root === 'string') {
    blocked.push(root);
    return null;
  }
  return walk(root, []);
}

/** The children React mounts as elements, comments and whitespace aside. */
export const childrenOf = (element: SwcNode): SwcNode[] =>
  list(element, 'children').filter(
    (child): child is SwcNode =>
      isNode(child) &&
      !(child.type === 'JSXText' && /^\s*$/u.test(String(child['value']))) &&
      !(child.type === 'JSXExpressionContainer' && field(child, 'expression')?.type === 'JSXEmptyExpression'),
  );
