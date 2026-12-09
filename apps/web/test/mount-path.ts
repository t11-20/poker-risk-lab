/**
 * Whether a JSX element is mounted on every render of a component, read from Next's own SWC parse.
 * A region inserted already holding its sentence is announced by nothing, so the walk only steps where
 * React keeps one element for the component's lifetime: intrinsic children, React's fragments and Providers,
 * single-return components and the children they render bare, never a `{...}` child, a ternary, an early
 * return or a `key`. Whatever it cannot prove is one of these it refuses, with the reason.
 */

import { createRequire } from 'node:module';
import { posix } from 'node:path';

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
// Types bind and render nothing, and `{ children: ReactNode }` in one must not read as a second binding.
const TYPES = new Set(['TsTypeAnnotation', 'TsTypeParameterDeclaration', 'TsTypeParameterInstantiation']);

/** Every node under `root` that `keep` accepts, outside types and, when `ownBody`, nested functions. */
export function nodesIn(root: unknown, keep: (node: SwcNode) => boolean, ownBody = false): SwcNode[] {
  const found: SwcNode[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    if (isNode(value)) {
      if (TYPES.has(value.type)) return;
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

/** Why a spread may hold a `key`, unless its possible object literals can all be checked. */
function spreadKey(
  spread: SwcNode | null,
  localFunction?: (name: string) => SwcNode | undefined,
): string | null {
  let value = spread;
  while (value?.type === 'ParenthesisExpression') value = field(value, 'expression');
  if (value?.type === 'ConditionalExpression') {
    return (
      spreadKey(field(value, 'consequent'), localFunction) ??
      spreadKey(field(value, 'alternate'), localFunction)
    );
  }
  if (value?.type === 'CallExpression') {
    const callee = field(value, 'callee');
    const fn = callee?.type === 'Identifier' ? localFunction?.(String(callee['value'])) : undefined;
    if (fn !== undefined) {
      for (const statement of nodesIn(field(fn, 'body'), (node) => node.type === 'ReturnStatement', true)) {
        const why = spreadKey(field(statement, 'argument'));
        if (why !== null) return why;
      }
      return null;
    }
  }
  if (value?.type !== 'ObjectExpression') {
    const what = value?.type === 'Identifier' ? String(value['value']) : `a ${value?.type ?? 'nothing'}`;
    return `spreads ${what}, which may carry a key`;
  }
  for (const property of list(value, 'properties')) {
    const key = isNode(property) && property.type === 'KeyValueProperty' ? field(property, 'key') : property;
    if (!isNode(key) || (key.type !== 'Identifier' && key.type !== 'StringLiteral')) {
      return 'spreads an object it cannot read every key of, which may carry a key';
    }
    if (key['value'] === 'key') return 'carries a key';
  }
  return null;
}

/** Why `element` may be remounted by a `key`, which inserts its subtree afresh, or null. */
function keyRefusal(element: SwcNode, scope: Scope): string | null {
  const name = elementName(element);
  if (attribute(element, 'key') !== null) return `<${name}> carries a key`;
  for (const attr of list(field(element, 'opening'), 'attributes')) {
    if (!isNode(attr) || attr.type !== 'SpreadElement') continue;
    const why = spreadKey(field(attr, 'arguments'), (name) => scope.localFunction(element, name));
    if (why !== null) return `<${name}> ${why}`;
  }
  return null;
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
function componentsIn(module: SwcNode): Map<string, SwcNode> {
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
  // A binding assigned anywhere may hold another component by the time it renders.
  const assigned = new Set(
    nodesIn(module, (node) => ASSIGNMENTS.has(node.type)).flatMap((node) =>
      nodesIn([node[ASSIGNMENTS.get(node.type) ?? '']], (inner) => inner.type === 'Identifier').map(
        (inner) => inner['value'],
      ),
    ),
  );
  for (const name of found.keys()) if (assigned.has(name.split('.')[0])) found.delete(name);
  return found;
}

/** What a module's JSX names resolve to: its own components, and those it imports from the other files. */
export interface Scope {
  readonly at: (element: SwcNode) => SwcNode | undefined;
  readonly named: (name: string) => SwcNode | undefined;
  readonly localFunction: (element: SwcNode, name: string) => SwcNode | undefined;
}

/**
 * The scope of `modules`, keyed by the specifier the others import them by (`@/components/X.tsx`). A name
 * resolves only in the module that wrote it, so one file's `react` import never vouches for another's.
 */
export function scopeOf(modules: ReadonlyMap<string, SwcNode>): Scope {
  const own = new Map<string, Map<string, SwcNode>>();
  const exported = new Map<string, Set<string>>();
  const moduleOf = new Map<SwcNode, string>();
  for (const [file, module] of modules) {
    own.set(file, componentsIn(module));
    // Only `export function X` or `export const X`: an `export { A as X }` list may rename another binding.
    const declared = list(module, 'body').map((item) => (isNode(item) ? field(item, 'declaration') : null));
    exported.set(
      file,
      new Set(
        [
          ...declared.map(
            (declaration) => declaration?.type === 'FunctionDeclaration' && declaration['identifier'],
          ),
          ...declared.flatMap((declaration) =>
            list(declaration?.type === 'VariableDeclaration' ? declaration : null, 'declarations').map(
              (declarator) => isNode(declarator) && field(declarator, 'id'),
            ),
          ),
        ].flatMap((id) => (isNode(id) && id.type === 'Identifier' ? [String(id['value'])] : [])),
      ),
    );
    for (const element of nodesIn(module, (node) => node.type === 'JSXElement')) moduleOf.set(element, file);
  }
  const imported = (file: string, name: string): SwcNode | undefined => {
    for (const item of list(modules.get(file) ?? null, 'body')) {
      if (!isNode(item) || item.type !== 'ImportDeclaration' || item['typeOnly'] === true) continue;
      const source = String(field(item, 'source')?.['value']);
      const from = source.startsWith('.') ? posix.join(posix.dirname(file), source) : source;
      for (const specifier of list(item, 'specifiers')) {
        if (!isNode(specifier) || specifier.type !== 'ImportSpecifier' || specifier['isTypeOnly'] === true)
          continue;
        if (field(specifier, 'local')?.['value'] !== name) continue;
        const given = String((field(specifier, 'imported') ?? field(specifier, 'local'))?.['value']);
        const component = exported.get(from)?.has(given) ? own.get(from)?.get(given) : undefined;
        // A pass-through stands for React's own; another module's is not this module's import of React.
        return component === PASS_THROUGH ? undefined : component;
      }
    }
    return undefined;
  };
  return {
    localFunction: (element, name) => {
      const file = moduleOf.get(element);
      const module = file === undefined ? undefined : modules.get(file);
      if (module === undefined) return undefined;
      for (const item of list(module, 'body')) {
        if (!isNode(item)) continue;
        const fn = item.type === 'ExportDeclaration' ? field(item, 'declaration') : item;
        if (fn?.type !== 'FunctionDeclaration' || field(fn, 'identifier')?.['value'] !== name) continue;
        if (fn['async'] !== false || fn['generator'] !== false || writesOf(module, name) !== 1) return;
        return fn;
      }
      return undefined;
    },
    at: (element) => {
      const file = moduleOf.get(element);
      if (file === undefined) return undefined;
      const name = elementName(element);
      return own.get(file)?.get(name) ?? (name.includes('.') ? undefined : imported(file, name));
    },
    named: (name) => {
      const found = [...own.values()]
        .map((components) => components.get(name))
        .filter((c) => c !== undefined);
      return found.length === 1 && found[0] !== PASS_THROUGH ? found[0] : undefined;
    },
  };
}

/** The one element a component renders, or why it does not always render the same one. */
function rendered(name: string, component: SwcNode): SwcNode | string {
  const body = field(component, 'body');
  let expression: SwcNode | null = body;
  if (body?.type === 'FunctionBody' || body?.type === 'BlockStatement') {
    if (nodesIn(body, (node) => node.type === 'ThrowStatement', true).length > 0) {
      return `${name} throws from its render`;
    }
    const returns = nodesIn(body, (node) => node.type === 'ReturnStatement', true);
    if (returns.length !== 1) return `${name} returns from ${String(returns.length)} places`;
    // Any other place it can stand lets the function fall off its end and render nothing.
    if (list(body, 'stmts').at(-1) !== returns[0]) {
      return `${name} may finish without returning: its one return is not its last statement`;
    }
    expression = field(returns[0] as SwcNode, 'argument');
  }
  while (expression?.type === 'ParenthesisExpression') expression = field(expression, 'expression');
  if (expression?.type === 'JSXElement' || expression?.type === 'JSXFragment') return expression;
  return `${name} returns a ${expression?.type ?? 'nothing'}, not one element`;
}

/** The name `pattern` binds the `children` property to, if it destructures one. */
const childrenBinding = (pattern: SwcNode | null): string | undefined => {
  const property = list(pattern, 'properties').find(
    (entry) => isNode(entry) && field(entry, 'key')?.['value'] === 'children',
  );
  const local = isNode(property) ? (field(property, 'value') ?? field(property, 'key')) : null;
  return local?.type === 'Identifier' ? String(local['value']) : undefined;
};

const ASSIGNMENTS = new Map([
  ['AssignmentExpression', 'left'],
  ['UpdateExpression', 'argument'],
  ['ForInStatement', 'left'],
  ['ForOfStatement', 'left'],
]);

/** Where a name can be bound or written: each such place in `fn`, nested functions included. */
const BINDING_SITES: Record<string, string> = {
  Parameter: 'pat',
  FunctionDeclaration: 'identifier',
  FunctionExpression: 'identifier',
  ClassDeclaration: 'identifier',
  ClassExpression: 'identifier',
  VariableDeclarator: 'id',
  AssignmentExpression: 'left',
  UpdateExpression: 'argument',
  ForInStatement: 'left',
  ForOfStatement: 'left',
  CatchClause: 'param',
};

/** How many times `fn` binds, assigns, deletes from or redeclares `name`, its own parameters included. */
function writesOf(fn: SwcNode, name: string): number {
  const sites: unknown[] = fn.type === 'ArrowFunctionExpression' ? [fn['params']] : [];
  for (const node of nodesIn(fn, () => true)) {
    const site = BINDING_SITES[node.type];
    if (site !== undefined) sites.push(node[site]);
    if (node.type === 'ArrowFunctionExpression') sites.push(node['params']);
    if (node.type === 'UnaryExpression' && node['operator'] === 'delete') sites.push(node['argument']);
  }
  return nodesIn(sites, (node) => node.type === 'Identifier' && node['value'] === name).length;
}

/**
 * Whether `expression` is the `children` prop of `component`, or why it cannot be shown to be. Only a
 * binding written once, in the parameter or a `const` at the top of the body from props read only as
 * `props.x`, because any other may hold something else by the time it renders.
 */
function childrenRead(expression: SwcNode | null, component: SwcNode, name: string): boolean | string {
  const first = list(component, 'params')[0];
  const param =
    isNode(first) && first.type === 'Parameter' ? field(first, 'pat') : isNode(first) ? first : null;
  const once = (local: string, shown: string): true | string =>
    writesOf(component, local) === 1 ||
    `${name} assigns or redeclares ${local}, so {${shown}} may not be what it was given`;
  const local = childrenBinding(param);
  if (local !== undefined && expression?.type === 'Identifier' && expression['value'] === local) {
    return once(local, local);
  }
  if (param?.type !== 'Identifier' || expression === null) return false;
  const props = String(param['value']);
  const top = list(field(component, 'body'), 'stmts').filter(
    (statement): statement is SwcNode => isNode(statement) && statement.type === 'VariableDeclaration',
  );
  const propsOnlyRead = (shown: string): true | string => {
    const written = once(props, shown);
    if (written !== true) return written;
    const reads = new Set<unknown>([param]);
    for (const member of nodesIn(component, (node) => node.type === 'MemberExpression')) {
      reads.add(field(member, 'object'));
    }
    // Only a `const` destructure: an alias such as `const p = props` could be written through.
    for (const statement of top.filter((declaration) => declaration['kind'] === 'const')) {
      for (const declarator of list(statement, 'declarations')) {
        if (isNode(declarator) && field(declarator, 'id')?.type === 'ObjectPattern') {
          reads.add(field(declarator, 'init'));
        }
      }
    }
    const all = nodesIn(component, (node) => node.type === 'Identifier' && node['value'] === props);
    return (
      all.every((node) => reads.has(node)) ||
      `${name} reads ${props} other than as ${props}.x, so {${shown}} may not be what it was given`
    );
  };
  if (
    expression.type === 'MemberExpression' &&
    field(expression, 'object')?.['value'] === props &&
    field(expression, 'property')?.['value'] === 'children'
  ) {
    return propsOnlyRead(`${props}.children`);
  }
  if (expression.type !== 'Identifier') return false;
  for (const statement of top) {
    for (const declarator of list(statement, 'declarations')) {
      if (!isNode(declarator) || field(declarator, 'init')?.['value'] !== props) continue;
      const bound = childrenBinding(field(declarator, 'id'));
      if (field(declarator, 'init')?.type !== 'Identifier' || bound === undefined) continue;
      if (bound !== expression['value']) continue;
      if (statement['kind'] !== 'const') {
        return `${name} binds ${bound} with ${String(statement['kind'])}, not const`;
      }
      const written = once(bound, bound);
      return written === true ? propsOnlyRead(bound) : written;
    }
  }
  return false;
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
  readonly within: SwcNode;
  readonly slot: Slot | null;
}

/**
 * The elements from `start`'s render down to `target`, each mounted whenever its parent is, or null.
 * `blocked` collects each refused step that led towards `target`, which is what a failure message needs.
 */
export function mountPath(start: string, target: SwcNode, scope: Scope, blocked: string[]): SwcNode[] | null {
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
        const component = inner.type === 'JSXElement' ? scope.at(inner) : undefined;
        return component !== undefined && leadsTo(component);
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
        const read =
          slot && childrenRead(field(child, 'expression'), slot.component, frame.inside.at(-1) ?? '');
        if (slot !== null && typeof read === 'string') {
          slot.used = true;
          refuse(slot.element, read);
          continue;
        }
        if (slot !== null && read === true) {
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
    const keyed = node.type === 'JSXElement' ? keyRefusal(node, scope) : null;
    if (keyed !== null) return refuse(node, keyed);
    if (node === target) return here;
    // A name bound inside the rendering function is not the module's component of that name.
    if (node.type === 'JSXElement' && writesOf(frame.within, name.split('.')[0] ?? name) > 0) {
      return refuse(node, `<${name}> is bound inside ${frame.inside.at(-1) ?? ''}, so may be any component`);
    }
    const component = node.type === 'JSXElement' ? scope.at(node) : undefined;
    if (component !== undefined && component !== PASS_THROUGH) {
      if (frame.inside.includes(name)) return refuse(node, `<${name}> renders itself`);
      const root = rendered(name, component);
      if (typeof root === 'string') return refuse(node, root);
      const slot: Slot = { element: node, component, outer: frame, used: false };
      const path = walk(root, here, { inside: [...frame.inside, name], within: component, slot });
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
  const component = scope.named(start);
  if (component === undefined) {
    blocked.push(`no component named ${start}`);
    return null;
  }
  const root = rendered(start, component);
  if (typeof root === 'string') {
    blocked.push(root);
    return null;
  }
  const path = walk(root, [], { inside: [start], within: component, slot: null });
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
export function notFirstChild(path: readonly SwcNode[], scope: Scope): string | null {
  for (let at = path.length - 1; at > 0; at -= 1) {
    const parent = path[at - 1] as SwcNode;
    const child = path[at] as SwcNode;
    const self = child.type === 'ChildrenSlot' ? (child as ChildrenSlot).container : child;
    if (parent.type === 'ChildrenSlot') {
      const given = (parent as ChildrenSlot).element;
      if (childrenOf(given)[0] !== self) return `must be the first child given to <${elementName(given)}>`;
      continue;
    }
    const component = parent.type === 'JSXElement' ? scope.at(parent) : undefined;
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
