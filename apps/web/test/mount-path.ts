/**
 * Whether a JSX element is mounted on every render of a component, read from Next's own SWC parse.
 * A region inserted already holding its sentence is announced by nothing, so the walk only steps where
 * React keeps one element for the component's lifetime: intrinsic children, React's fragments and Providers,
 * single-return components and the children they render bare, never a `{...}` child, a ternary, an early
 * return or a `key`.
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

const jsxName = (name: SwcNode | null): string => {
  if (name?.type === 'JSXMemberExpression') {
    return `${jsxName(field(name, 'object'))}.${String(field(name, 'property')?.['value'])}`;
  }
  return typeof name?.['value'] === 'string' ? name['value'] : '';
};

export const elementName = (node: SwcNode): string => jsxName(field(field(node, 'opening') ?? node, 'name'));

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

/** Stands for React's own Fragment or a context's Provider, which always render their children. */
const PASS_THROUGH: SwcNode = { type: 'PassThrough' };

/** The callee's name, `memo` or `React.memo`, as this module wrote it. */
const calleeName = (call: SwcNode): string => {
  const callee = field(call, 'callee');
  if (callee?.type === 'MemberExpression') {
    return `${String(field(callee, 'object')?.['value'])}.${String(field(callee, 'property')?.['value'])}`;
  }
  return String(callee?.['value']);
};

/**
 * Function components declared at the top of a module, by name, through `memo` and `forwardRef`; and
 * React's Fragment and each `createContext()` Provider, bound by this module's own imports, as pass-throughs.
 */
export function componentsIn(module: SwcNode): Map<string, SwcNode> {
  const react = new Map<string, string>();
  for (const item of list(module, 'body')) {
    if (!isNode(item) || item.type !== 'ImportDeclaration') continue;
    if (field(item, 'source')?.['value'] !== 'react' || item['typeOnly'] === true) continue;
    for (const specifier of list(item, 'specifiers')) {
      if (!isNode(specifier) || specifier['isTypeOnly'] === true) continue;
      const local = String(field(specifier, 'local')?.['value']);
      if (specifier.type === 'ImportSpecifier') {
        react.set(local, String((field(specifier, 'imported') ?? field(specifier, 'local'))?.['value']));
      } else {
        for (const name of ['Fragment', 'createContext', 'memo', 'forwardRef'])
          react.set(`${local}.${name}`, name);
      }
    }
  }
  const found = new Map<string, SwcNode>();
  const aliases = new Map<string, string>();
  for (const [local, name] of react) if (name === 'Fragment') found.set(local, PASS_THROUGH);
  const unwrap = (init: SwcNode | null, id: string): void => {
    if (init === null) return;
    if (NESTED_FUNCTIONS.has(init.type)) found.set(id, init);
    else if (init.type === 'Identifier') aliases.set(id, String(init['value']));
    else if (init.type === 'CallExpression') {
      const wrapper = react.get(calleeName(init));
      const argument = list(init, 'arguments')[0] as { expression?: unknown } | undefined;
      const inner = isNode(argument?.expression) ? argument.expression : null;
      if (wrapper === 'createContext') {
        found.set(id, PASS_THROUGH);
        found.set(`${id}.Provider`, PASS_THROUGH);
      } else if (wrapper === 'memo' || wrapper === 'forwardRef') unwrap(inner, id);
    }
  };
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
      if (isNode(declarator)) unwrap(field(declarator, 'init'), String(field(declarator, 'id')?.['value']));
    }
  }
  for (const [id, target] of aliases) {
    const component = found.get(target);
    if (component !== undefined && component !== PASS_THROUGH) found.set(id, component);
  }
  // JSX reads a bare lower-case name as an HTML element, whatever the module binds to it.
  for (const name of found.keys()) if (!name.includes('.') && !/^[A-Z]/u.test(name)) found.delete(name);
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

/** The name `pattern` binds the `children` property to, if it destructures one. */
const childrenBinding = (pattern: SwcNode | null): unknown => {
  const property = list(pattern, 'properties').find(
    (entry) => isNode(entry) && field(entry, 'key')?.['value'] === 'children',
  );
  const local = isNode(property) ? (field(property, 'value') ?? field(property, 'key')) : null;
  return local?.type === 'Identifier' ? local['value'] : undefined;
};

/**
 * Whether `expression` is the `children` prop of `component`: destructured in its parameter or at the top
 * of its body, or read off its props. Only these, because a deeper binding may be conditional.
 */
function isChildrenProp(expression: SwcNode | null, component: SwcNode): boolean {
  const first = list(component, 'params')[0];
  const pattern =
    isNode(first) && first.type === 'Parameter' ? field(first, 'pat') : isNode(first) ? first : null;
  const names = new Set([childrenBinding(pattern)]);
  if (pattern?.type === 'Identifier') {
    if (
      expression?.type === 'MemberExpression' &&
      field(expression, 'object')?.['value'] === pattern['value'] &&
      field(expression, 'property')?.['value'] === 'children'
    ) {
      return true;
    }
    for (const statement of list(field(component, 'body'), 'stmts')) {
      for (const declarator of list(isNode(statement) ? statement : null, 'declarations')) {
        if (!isNode(declarator) || field(declarator, 'init')?.['value'] !== pattern['value']) continue;
        if (field(declarator, 'init')?.type === 'Identifier')
          names.add(childrenBinding(field(declarator, 'id')));
      }
    }
  }
  names.delete(undefined);
  return expression?.type === 'Identifier' && names.has(expression['value']);
}

/** Where a wrapper's `{children}` stands in its own render, in a path: the element that was given them. */
interface ChildrenSlot extends SwcNode {
  readonly type: 'ChildrenSlot';
  readonly container: SwcNode;
  readonly element: SwcNode;
}

/** The JSX children an element was given, and the frame they are walked in, which is the caller's. */
interface Slot {
  readonly element: SwcNode;
  readonly component: SwcNode;
  readonly outer: Frame;
  used: boolean;
}

/** The components whose own source the walk is inside, and the children the innermost one was given. */
interface Frame {
  readonly inside: readonly string[];
  readonly slot: Slot | null;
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
  const reaching = new Map<SwcNode, boolean>();
  const unread: string[] = [];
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
  const walkChildren = (children: readonly unknown[], here: SwcNode[], frame: Frame): SwcNode[] | null => {
    for (const child of children) {
      if (!isNode(child)) continue;
      if (child.type === 'JSXElement' || child.type === 'JSXFragment') {
        const path = walk(child, here, frame);
        if (path !== null) return path;
      } else if (child.type === 'JSXExpressionContainer') {
        const slot = frame.slot;
        if (slot !== null && isChildrenProp(field(child, 'expression'), slot.component)) {
          slot.used = true;
          const hop: ChildrenSlot = { type: 'ChildrenSlot', container: child, element: slot.element };
          const path = walkChildren(list(slot.element, 'children'), [...here, hop], slot.outer);
          if (path !== null) return path;
          continue;
        }
        for (const inner of nodesIn(child, (n) => n.type === 'JSXElement')) {
          refuse(inner, `<${elementName(inner)}> is inside a {...} child, which mounts it only sometimes`);
        }
      }
    }
    return null;
  };
  const walk = (node: SwcNode, trail: readonly SwcNode[], frame: Frame): SwcNode[] | null => {
    const here = [...trail, node];
    const name = elementName(node);
    if (node.type === 'JSXElement' && carriesKey(node)) return refuse(node, `<${name}> carries a key`);
    if (node === target) return here;
    const component = node.type === 'JSXElement' ? components.get(name) : undefined;
    if (component !== undefined && component !== PASS_THROUGH) {
      if (frame.inside.includes(name)) return refuse(node, `<${name}> renders itself`);
      const root = rendered(name, component);
      if (typeof root === 'string') return refuse(node, root);
      const slot: Slot = { element: node, component, outer: frame, used: false };
      const path = walk(root, here, { inside: [...frame.inside, name], slot });
      if (path !== null || slot.used) return path;
      return list(node, 'children').some((child) => isNode(child) && leadsTo(child))
        ? refuse(node, `<${name}> is not seen to render its children on every render`)
        : null;
    }
    // Another package's component may render its children conditionally; this walk cannot see.
    if (component === undefined && node.type === 'JSXElement' && !/^[a-z][^.]*$/u.test(name)) {
      unread.push(`<${name}>`);
      return refuse(
        node,
        `<${name}> is not a component in these files, so it may mount its children only sometimes`,
      );
    }
    return walkChildren(list(node, 'children'), here, frame);
  };
  const component = components.get(start);
  if (component === undefined || component === PASS_THROUGH) {
    blocked.push(`no component named ${start}`);
    return null;
  }
  const root = rendered(start, component);
  if (typeof root === 'string') {
    blocked.push(root);
    return null;
  }
  const path = walk(root, [], { inside: [start], slot: null });
  // A component this walk cannot read hides whether the element is under it, so it is named here.
  if (path === null && blocked.length === 0) {
    blocked.push(`no step from ${start} leads to the element; not read: ${unread.join(', ') || 'nothing'}`);
  }
  return path;
}

/**
 * Why the last element of `path` is not the first thing its nearest HTML parent mounts, or null. A
 * component whose root it is stands in its place, and a fragment or Provider passes the question up.
 */
export function notFirstChild(
  path: readonly SwcNode[],
  components: ReadonlyMap<string, SwcNode>,
): string | null {
  for (let at = path.length - 1; at > 0; at -= 1) {
    const parent = path[at - 1] as SwcNode;
    const child = path[at] as SwcNode;
    const self = child.type === 'ChildrenSlot' ? (child as ChildrenSlot).container : child;
    if (parent.type === 'ChildrenSlot') {
      const given = (parent as ChildrenSlot).element;
      if (childrenOf(given)[0] !== self) return `must be the first child given to <${elementName(given)}>`;
      continue;
    }
    const component = parent.type === 'JSXElement' ? components.get(elementName(parent)) : undefined;
    if (component !== undefined && component !== PASS_THROUGH) continue;
    if (childrenOf(parent)[0] !== self) return `must be the first child of <${elementName(parent)}>`;
    if (component === undefined && parent.type === 'JSXElement') return null;
  }
  return 'has no HTML parent in the path';
}

/** The children React mounts as elements, comments and whitespace aside. */
export const childrenOf = (element: SwcNode): SwcNode[] =>
  list(element, 'children').filter(
    (child): child is SwcNode =>
      isNode(child) &&
      !(child.type === 'JSXText' && /^\s*$/u.test(String(child['value']))) &&
      !(child.type === 'JSXExpressionContainer' && field(child, 'expression')?.type === 'JSXEmptyExpression'),
  );
