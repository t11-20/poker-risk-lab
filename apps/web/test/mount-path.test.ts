import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { componentsIn, mountPath, nodesIn, notFirstChild, parseTsx, stringAttribute } from './mount-path.ts';

const REGION = '<div className="prl-live-region">{announcement}</div>';
const TABLE = `<div className="prl-play__table">${REGION}<span /></div>`;
const SHELL = 'function Shell({ children }) { return <section>{children}</section>; }';
const CONTEXT = "import { createContext } from 'react';\nconst Ctx = createContext(0);";

/** What the live-region test concludes about `Start`: mounted first, or the reasons it is not. */
async function verdict(source: string): Promise<string> {
  const module = await parseTsx(source, 'Fixture.tsx');
  const [region, ...more] = nodesIn(
    module,
    (node) => node.type === 'JSXElement' && stringAttribute(node, 'className') === 'prl-live-region',
  );
  assert.ok(region !== undefined && more.length === 0, 'a fixture holds exactly one region');
  const components = componentsIn(module);
  const blocked: string[] = [];
  const path = mountPath('Start', region, components, blocked);
  if (path === null) return `refused: ${blocked.join('; ')}`;
  return notFirstChild(path, components) ?? 'mounted first';
}

// Each of these keeps the region mounted, first, on every render, and was once refused.
const MOUNTED: Record<string, string> = {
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
};

// Each of these mounts the region only sometimes, or not first, and must say where.
const REFUSED: Record<string, [string, RegExp]> = {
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
};

describe('the mount-path walk', () => {
  it('follows every refactor that keeps the region mounted first', async () => {
    assert.equal(Object.keys(MOUNTED).length, 15);
    for (const [name, source] of Object.entries(MOUNTED)) {
      assert.equal(await verdict(source), 'mounted first', name);
    }
  });

  it('refuses each one that does not, naming the element', async () => {
    assert.equal(Object.keys(REFUSED).length, 18);
    for (const [name, [source, reason]] of Object.entries(REFUSED)) {
      assert.match(await verdict(source), reason, name);
    }
  });
});
