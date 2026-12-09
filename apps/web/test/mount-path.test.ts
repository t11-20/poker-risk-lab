import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  mountPath,
  nodesIn,
  notFirstChild,
  parseTsx,
  type SwcNode,
  scopeOf,
  stringAttribute,
} from './mount-path.ts';

const REGION = '<div className="prl-live-region">{announcement}</div>';
const TABLE = `<div className="prl-play__table">${REGION}<span /></div>`;
const SHELL = 'function Shell({ children }) { return <section>{children}</section>; }';
const CONTEXT = "import { createContext } from 'react';\nconst Ctx = createContext(0);";

/** Another module the fixture imports from, as `@/Table.tsx`. */
type Sources = string | { readonly [file: string]: string };

/** What the live-region test concludes about `Start`: mounted first, or the reasons it is not. */
async function verdict(sources: Sources): Promise<string> {
  const files = typeof sources === 'string' ? { '@/Fixture.tsx': sources } : sources;
  const modules = new Map<string, SwcNode>();
  for (const [file, source] of Object.entries(files)) modules.set(file, await parseTsx(source, file));
  const [region, ...more] = [...modules.values()].flatMap((module) =>
    nodesIn(
      module,
      (node) => node.type === 'JSXElement' && stringAttribute(node, 'className') === 'prl-live-region',
    ),
  );
  assert.ok(region !== undefined && more.length === 0, 'a fixture holds exactly one region');
  const scope = scopeOf(modules);
  const blocked: string[] = [];
  const path = mountPath('Start', region, scope, blocked);
  if (path === null) return `refused: ${blocked.join('; ')}`;
  return notFirstChild(path, scope) ?? 'mounted first';
}

// Each of these keeps the region mounted, first, on every render, and was once refused.
const MOUNTED: Record<string, Sources> = {
  'a context Provider': `${CONTEXT}\nfunction Start() { return <Ctx.Provider value={1}>${TABLE}</Ctx.Provider>; }`,
  'a context used as its own Provider': `${CONTEXT}\nfunction Start() { return <Ctx value={1}>${TABLE}</Ctx>; }`,
  "React's Fragment, imported": `import { Fragment } from 'react';\nfunction Start() { return <Fragment>${TABLE}</Fragment>; }`,
  'React.Fragment': `import * as React from 'react';\nfunction Start() { return <React.Fragment>${TABLE}</React.Fragment>; }`,
  'a local wrapper that renders its children': `${SHELL}\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
  'the wrapper nested in itself': `${SHELL}\nfunction Start() { return <Shell><Shell>${TABLE}</Shell></Shell>; }`,
  'props.children': `function Shell(props) { return <main><b />{props.children}</main>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
  'children destructured in the body': `function Shell(props) { const { children } = props; return <main>{children}</main>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
  'the region first among the children a wrapper is given': `function Column({ children }) { return <div className="prl-play__table">{children}<span /></div>; }\nfunction Start() { return <Column>${REGION}<i /></Column>; }`,
  'renamed children': `const Shell = ({ children: kids }) => <main>{kids}</main>;\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
  'memo of a function': `import { memo } from 'react';\nconst Table = memo(function Table() { return ${TABLE}; });\nfunction Start() { return <Table />; }`,
  'React.memo of a named component': `import React from 'react';\nfunction Inner() { return ${TABLE}; }\nconst Table = React.memo(Inner);\nfunction Start() { return <Table />; }`,
  'forwardRef of an arrow': `import { forwardRef } from 'react';\nconst Table = forwardRef((props, ref) => ${TABLE});\nfunction Start() { return <Table />; }`,
  'the region as its own component': `function Narration() { return ${REGION}; }\nfunction Start() { return <div className="prl-play__table"><Narration /><span /></div>; }`,
  'the region first in a fragment that is first': `function Start() { return <div className="prl-play__table"><>${REGION}<i /></><span /></div>; }`,
  'components declared after their use': `function Start() { return <Table />; }\nfunction Table() { return ${TABLE}; }`,
  'a const-destructured children wrapper': `function Shell(props) { const { children } = props; const title = props.title; return <main title={title}>{children}</main>; }\nfunction Start() { return <Shell title="t">${TABLE}</Shell>; }`,
  'spreads of literals without a key': `function Start({ on }) { return <div className="prl-play__table" {...(on ? { title: 'a' } : {})} {...{ id: 'b' }}>${REGION}</div>; }`,
  'a local helper returning literals without a key': [
    'function shape(on) { if (on) return { id: "first" }; return on ? { title: "a" } : {}; }',
    `function Start({ on }) { return <Shell {...shape(on)}>${TABLE}</Shell>; }`,
    SHELL,
  ].join('\n'),
  'a component imported from another of the files': {
    '@/Fixture.tsx': `import { Fragment } from 'react';\nimport { Table } from '@/Table.tsx';\nfunction Start() { return <Fragment><Table /></Fragment>; }`,
    '@/Table.tsx': `import { createContext } from 'react';\nconst Ctx = createContext(0);\nexport function Table() { return <Ctx.Provider value={1}>${TABLE}</Ctx.Provider>; }`,
  },
  'a typed children wrapper': `import type { ReactNode } from 'react';\nfunction Shell({ children }: { readonly children: ReactNode }): ReactNode { return <section>{children}</section>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
  'typed props destructured in the body': `function Shell(props: { children: unknown; props?: number }) { const { children }: { children: unknown } = props; return <main>{children}</main>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
  'a relative import of a memo component': {
    '@/Fixture.tsx': `import { Table } from './Table.tsx';\nfunction Start() { return <main><Table /></main>; }`,
    '@/Table.tsx': `import { memo } from 'react';\nexport const Table = memo(function Table() { return ${TABLE}; });`,
  },
};

// Each of these mounts the region only sometimes, or not first, and must say where.
const REFUSED: Record<string, [Sources, RegExp]> = {
  'children behind a ternary': [
    `function Shell({ children, open }) { return <section>{open ? children : null}</section>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /<Shell> is not seen to render its children on every render/u,
  ],
  'children behind &&, inside an element': [
    `function Shell({ children, open }) { return <section>{open && <div>{children}</div>}</section>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /<Shell> is not seen to render its children on every render/u,
  ],
  'a wrapper that drops its children': [
    `function Shell() { return <section />; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /<Shell> is not seen to render its children on every render/u,
  ],
  'children destructured inside a branch': [
    `function Shell(props) { if (props.on) { const { children } = props; return <main>{children}</main>; } return <main />; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /Shell returns from 2 places/u,
  ],
  'the region second among the children a wrapper is given': [
    `function Column({ children }) { return <div className="prl-play__table">{children}</div>; }\nfunction Start() { return <Column><i />${REGION}</Column>; }`,
    /must be the first child given to <Column>/u,
  ],
  'the children second in the wrapper': [
    `function Column({ children }) { return <div className="prl-play__table"><span />{children}</div>; }\nfunction Start() { return <Column>${REGION}</Column>; }`,
    /must be the first child of <div>/u,
  ],
  'children destructured from something other than props': [
    `const FALLBACK = { children: null };\nfunction Shell(props) { const { children } = FALLBACK; return <main>{children}</main>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /<Shell> is not seen to render its children on every render/u,
  ],
  'a keyed Fragment': [
    `import { Fragment } from 'react';\nfunction Start({ id }) { return <Fragment key={id}>${TABLE}</Fragment>; }`,
    /<Fragment> carries a key/u,
  ],
  'a keyed Provider': [
    `${CONTEXT}\nfunction Start({ id }) { return <Ctx.Provider key={id} value={1}>${TABLE}</Ctx.Provider>; }`,
    /<Ctx\.Provider> carries a key/u,
  ],
  'a keyed wrapper': [
    `${SHELL}\nfunction Start({ id }) { return <Shell key={id}>${TABLE}</Shell>; }`,
    /<Shell> carries a key/u,
  ],
  'a Fragment from another package': [
    `import { Fragment } from 'some-ui';\nfunction Start() { return <Fragment>${TABLE}</Fragment>; }`,
    /<Fragment> is not a component in these files/u,
  ],
  "another package's Provider": [
    `import * as Tooltip from 'some-ui';\nfunction Start() { return <Tooltip.Provider>${TABLE}</Tooltip.Provider>; }`,
    /<Tooltip\.Provider> is not a component in these files/u,
  ],
  'a Provider of nothing createContext made': [
    `function Start() { return <Ctx.Provider value={1}>${TABLE}</Ctx.Provider>; }`,
    /<Ctx\.Provider> is not a component in these files/u,
  ],
  'memo from another package': [
    `import { memo } from 'some-ui';\nconst Table = memo(function Table() { return ${TABLE}; });\nfunction Start() { return <Table />; }`,
    /not read: <Table>/u,
  ],
  'memo of a function with two returns': [
    `import { memo } from 'react';\nconst Table = memo(function Table({ on }) { if (on) return <p />; return ${TABLE}; });\nfunction Start() { return <Table />; }`,
    /Table returns from 2 places/u,
  ],
  'a sibling before the region component': [
    `function Narration() { return ${REGION}; }\nfunction Start() { return <div className="prl-play__table"><span /><Narration /></div>; }`,
    /must be the first child of <div>/u,
  ],
  'the region not first inside its component': [
    `function Narration() { return <div className="x"><span />${REGION}</div>; }\nfunction Start() { return <div className="prl-play__table"><Narration /></div>; }`,
    /must be the first child of <div>/u,
  ],
  'a fragment holding the region second': [
    `function Start() { return <div className="prl-play__table"><><i />${REGION}</></div>; }`,
    /must be the first child of <>/u,
  ],
  // The reviewers' mutations from every round, each one a way the region came to mount only sometimes.
  'children reassigned in the parameter': [
    `function Shell({ children, open }) { if (!open) children = null; return <>{children}</>; }\nfunction Start({ on }) { return <Shell open={on}>${TABLE}</Shell>; }`,
    /Shell assigns or redeclares children, so \{children\} may not be what it was given/u,
  ],
  'children destructured with let and reassigned': [
    `function Shell(props) { let { children } = props; if (!props.open) children = null; return <>{children}</>; }\nfunction Start({ on }) { return <Shell open={on}>${TABLE}</Shell>; }`,
    /Shell binds children with let, not const/u,
  ],
  'children redeclared with var': [
    `function Shell({ children, open }) { var children = open ? children : null; return <>{children}</>; }\nfunction Start({ on }) { return <Shell open={on}>${TABLE}</Shell>; }`,
    /Shell assigns or redeclares children/u,
  ],
  'children cleared from a closure': [
    `function Shell({ children }) { const drop = () => { children = null; }; drop(); return <main>{children}</main>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /Shell assigns or redeclares children/u,
  ],
  'renamed children incremented': [
    `const Shell = ({ children: kids }) => { kids++; return <main>{kids}</main>; };\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /Shell assigns or redeclares kids/u,
  ],
  'props reassigned before props.children': [
    `function Shell(props) { if (props.off) props = { children: null }; return <main>{props.children}</main>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /Shell assigns or redeclares props/u,
  ],
  'props.children deleted': [
    `function Shell(props) { if (props.off) delete props.children; return <main>{props.children}</main>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /Shell assigns or redeclares props/u,
  ],
  'props handed to a function before destructuring': [
    `function Shell(props) { clear(props); const { children } = props; return <main>{children}</main>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /Shell reads props other than as props\.x/u,
  ],
  'props aliased and written through the alias': [
    `function Shell(props) { const p = props; if (p.off) delete p.children; return <main>{props.children}</main>; }\nfunction Start() { return <Shell>${TABLE}</Shell>; }`,
    /Shell reads props other than as props\.x/u,
  ],
  "a wrapper's one return inside an if": [
    `function Shell({ children, open }) { if (open) return <>{children}</>; }\nfunction Start({ on }) { return <Shell open={on}>${TABLE}</Shell>; }`,
    /Shell may finish without returning: its one return is not its last statement/u,
  ],
  "the start component's one return inside an if": [
    `function Start({ on }) { if (on) return ${TABLE}; }`,
    /Start may finish without returning: its one return is not its last statement/u,
  ],
  'one return inside a switch': [
    `function Table({ on }) { switch (on) { case true: return ${TABLE}; } }\nfunction Start() { return <Table />; }`,
    /Table may finish without returning/u,
  ],
  'a render that may throw': [
    `function Table({ on }) { if (!on) throw new Error('off'); return ${TABLE}; }\nfunction Start() { return <Table />; }`,
    /Table throws from its render/u,
  ],
  'a key inside a spread identifier': [
    `${SHELL}\nfunction Start({ id }) { const remount = { key: id }; return <Shell {...remount}>${TABLE}</Shell>; }`,
    /<Shell> spreads remount, which may carry a key/u,
  ],
  'a key inside a spread call': [
    `${SHELL}\nfunction Start({ id }) { return <Shell {...keyed(id)}>${TABLE}</Shell>; }`,
    /<Shell> spreads a CallExpression, which may carry a key/u,
  ],
  'a key returned by a local helper': [
    [
      'function shape(on) { if (on) return { key: on }; return {}; }',
      `function Start({ on }) { return <Shell {...shape(on)}>${TABLE}</Shell>; }`,
      SHELL,
    ].join('\n'),
    /<Shell> carries a key/u,
  ],
  'a key in a later return of a local helper': [
    [
      'function shape(on) { if (on) return {}; return { key: on }; }',
      `function Start({ on }) { return <Shell {...shape(on)}>${TABLE}</Shell>; }`,
      SHELL,
    ].join('\n'),
    /<Shell> carries a key/u,
  ],
  'a local helper shadowed by a parameter': [
    [
      'function shape() { return {}; }',
      `function Start({ shape }) { return <Shell {...shape()}>${TABLE}</Shell>; }`,
      SHELL,
    ].join('\n'),
    /<Shell> spreads a CallExpression, which may carry a key/u,
  ],
  'a key in one branch of a spread ternary': [
    `${SHELL}\nfunction Start({ id }) { return <Shell {...(id ? { key: id } : {})}>${TABLE}</Shell>; }`,
    /<Shell> carries a key/u,
  ],
  'a computed key in a spread literal': [
    `${SHELL}\nfunction Start({ id }) { return <Shell {...{ [name]: id }}>${TABLE}</Shell>; }`,
    /<Shell> spreads an object it cannot read every key of, which may carry a key/u,
  ],
  'a spread inside a spread literal': [
    `${SHELL}\nfunction Start({ extra }) { return <Shell {...{ ...extra }}>${TABLE}</Shell>; }`,
    /<Shell> spreads an object it cannot read every key of/u,
  ],
  "a Fragment vouched for by another module's react import": [
    {
      '@/Fixture.tsx': `import { Fragment } from 'react';\nimport { Table } from '@/Table.tsx';\nfunction Start() { return <Fragment><Table /></Fragment>; }`,
      '@/Table.tsx': `import { Fragment } from '@/MaybeShell.tsx';\nexport function Table() { return <Fragment>${TABLE}</Fragment>; }`,
    },
    /<Fragment> is not a component in these files/u,
  ],
  "a context Provider from another module's createContext": [
    {
      '@/Fixture.tsx': `import { createContext } from 'react';\nimport { Table } from '@/Table.tsx';\nconst Ctx = createContext(0);\nfunction Start() { return <Ctx.Provider value={1}><Table /></Ctx.Provider>; }`,
      '@/Table.tsx': `export function Table() { return <Ctx.Provider value={1}>${TABLE}</Ctx.Provider>; }`,
    },
    /<Ctx\.Provider> is not a component in these files/u,
  ],
  'a component of the same name not imported': [
    {
      '@/Fixture.tsx': 'function Start() { return <main><Table /></main>; }',
      '@/Table.tsx': `export function Table() { return ${TABLE}; }`,
    },
    /not read: <Table>/u,
  ],
  'a component imported from a file not read': [
    {
      '@/Fixture.tsx': `import { Table } from '@/Elsewhere.tsx';\nfunction Start() { return <main><Table /></main>; }`,
      '@/Table.tsx': `export function Table() { return ${TABLE}; }`,
    },
    /not read: <Table>/u,
  ],
  'a component name rebound inside the render': [
    `function Table() { return ${TABLE}; }\nfunction Start({ on }) { const Table = on ? Other : Fallback; return <main><Table /></main>; }`,
    /<Table> is bound inside Start, so may be any component/u,
  ],
  'a component reassigned elsewhere in its module': [
    `let Table = function Table() { return ${TABLE}; };\nexport function swap(next) { Table = next; }\nfunction Start() { return <main><Table /></main>; }`,
    /not read: <Table>/u,
  ],
  'an export list naming another function after the component': [
    {
      '@/Fixture.tsx': `import { Table } from '@/Table.tsx';\nfunction Start() { return <main><Table /></main>; }`,
      '@/Table.tsx': `function Table() { return ${TABLE}; }\nfunction Maybe({ on }) { return on ? <Table /> : null; }\nexport { Maybe as Table };`,
    },
    /not read: <Table>/u,
  ],
  'a key on the region itself': [
    `function Start({ id }) { return <div className="prl-play__table"><div className="prl-live-region" key={id}>{announcement}</div></div>; }`,
    /<div> carries a key/u,
  ],
  'a region component with an early return': [
    `function Table({ view }) { if (view === null) return <p />; return ${TABLE}; }\nfunction Start() { return <Table />; }`,
    /Table returns from 2 places/u,
  ],
  'a region component behind a ternary return': [
    `function Table({ view }) { return view === null ? <p /> : ${TABLE}; }\nfunction Start() { return <Table />; }`,
    /Table returns a ConditionalExpression, not one element/u,
  ],
  'the region component mounted conditionally': [
    `function Table() { return ${TABLE}; }\nfunction Start({ view }) { return <main>{view === null ? null : <Table />}</main>; }`,
    /<Table> is inside a \{\.\.\.\} child/u,
  ],
  'the region component keyed': [
    `function Table() { return ${TABLE}; }\nfunction Start({ id }) { return <main><Table key={id} /></main>; }`,
    /<Table> carries a key/u,
  ],
  'the region in a branch of the view': [
    `function Start({ view }) { return <div className="prl-play__table">{view === null ? null : <>${REGION}<i /></>}</div>; }`,
    /<div> is inside a \{\.\.\.\} child/u,
  ],
  'a sibling before the region': [
    `function Start() { return <div className="prl-play__table"><span />${REGION}</div>; }`,
    /must be the first child of <div>/u,
  ],
};

describe('the mount-path walk', () => {
  it('follows every refactor that keeps the region mounted first', async () => {
    assert.equal(Object.keys(MOUNTED).length, 23);
    const wrong: string[] = [];
    for (const [name, source] of Object.entries(MOUNTED)) {
      const said = await verdict(source);
      if (said !== 'mounted first') wrong.push(`${name}: ${said}`);
    }
    assert.deepEqual(wrong, []);
  });

  it('refuses each one that does not, naming the element', async () => {
    assert.equal(Object.keys(REFUSED).length, 53);
    const wrong: string[] = [];
    for (const [name, [source, reason]] of Object.entries(REFUSED)) {
      const said = await verdict(source);
      if (!reason.test(said)) wrong.push(`${name}: ${said}`);
    }
    assert.deepEqual(wrong, []);
  });
});
