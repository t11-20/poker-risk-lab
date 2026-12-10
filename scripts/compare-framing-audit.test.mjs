import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { compareFramingState } from './compare-framing-audit.mjs';

const UNIVERSAL = 'Every style here is a simplification.';
const LOCAL = 'This one folds too often.';

// Just enough DOM for the selectors compareFramingState uses, so its own visibility and wrap logic is
// what the tests exercise. `shown: false` stands for display:none, which hides every descendant too.
class Node {
  constructor(tag, { cls = [], id = '', attrs = {}, text = '', top = 0, shown = true } = {}) {
    Object.assign(this, { tag, cls: new Set(cls), id, attrs, text, top, shown, parent: null, children: [] });
    this.dataset = {};
  }
  add(...children) {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
    return this;
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join('');
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  getBoundingClientRect() {
    return { top: this.top };
  }
  checkVisibility() {
    for (let node = this; node !== null; node = node.parent) if (!node.shown) return false;
    return true;
  }
  matchesSimple(selector) {
    if (selector.startsWith('.')) return this.cls.has(selector.slice(1));
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    const attr = /^\[([a-z-]+)(?:="(.*)")?\]$/u.exec(selector);
    if (attr !== null) return attr[2] === undefined ? attr[1] in this.attrs : this.attrs[attr[1]] === attr[2];
    return this.tag === selector;
  }
  matches(selector) {
    return selector.split(',').some((part) => {
      const [parent, child] = part.trim().split(/\s*>\s*/u);
      if (child === undefined) return this.matchesSimple(parent);
      return this.matchesSimple(child) && this.parent?.matchesSimple(parent) === true;
    });
  }
  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector) {
    for (let node = this; node !== null; node = node.parent) if (node.matches(selector)) return node;
    return null;
  }
}

const item = (text) => new Node('li', { cls: ['prl-legend-disclaimers__item'], text });

/** A rendered compare page: `wrapped` puts each column on its own row, and the CSS shows what it should. */
function comparePage({ count = 3, wrapped = false, dataCount = count, summaryAttrs = {}, locals = [] } = {}) {
  const compare = new Node('section', { cls: ['prl-legend-compare'] });
  compare.dataset.count = String(dataCount);
  const target = new Node('ul', { id: 'what-these-profiles-are' }).add(item(UNIVERSAL));
  const summary = new Node('div', { cls: ['prl-legend-summary'], attrs: summaryAttrs, shown: wrapped });
  const grid = new Node('div', { cls: ['prl-legend-columns'] });
  for (let index = 0; index < count; index += 1) {
    const full = new Node('ul', { cls: ['prl-legend-disclaimers--full'], shown: !wrapped });
    const pointer = new Node('div', { cls: ['prl-legend-disclaimers--pointer'], shown: wrapped });
    grid.add(
      new Node('article', { cls: ['prl-legend-column'], top: wrapped ? index * 400 : 0 }).add(
        full.add(item(UNIVERSAL), ...(locals[index] ?? [LOCAL]).map(item)),
        pointer.add(
          new Node('a', { attrs: { href: '#what-these-profiles-are' } }),
          ...(locals[index] ?? [LOCAL]).map(item),
        ),
      ),
    );
  }
  compare.add(summary.add(target), grid);
  const root = new Node('html').add(new Node('body').add(compare));
  return { root, compare, summary, grid };
}

function stateOf({ root }) {
  globalThis.document = { querySelector: (selector) => root.querySelector(selector), documentElement: root };
  globalThis.window = { innerWidth: 360 };
  globalThis.getComputedStyle = () => ({ fontSize: '16px' });
  return compareFramingState(UNIVERSAL);
}

afterEach(() => {
  for (const name of ['document', 'window', 'getComputedStyle']) Reflect.deleteProperty(globalThis, name);
});

describe('compareFramingState', () => {
  it('passes one row of full lists with the summary hidden', () => {
    const state = stateOf(comparePage());
    assert.equal(state.wrapped, false);
    assert.equal(state.count, 3);
    assert.deepEqual(state.problems, []);
  });

  it('passes wrapped columns that point at a visible summary', () => {
    const state = stateOf(comparePage({ wrapped: true }));
    assert.equal(state.wrapped, true);
    assert.deepEqual(state.problems, []);
  });

  it('reports the summary hidden while the columns wrap, as the gate control injects', () => {
    const page = comparePage({ wrapped: true });
    page.summary.shown = false;
    const { problems } = stateOf(page);
    assert.ok(problems.includes('summary hidden while wrapped'), problems.join('; '));
    assert.ok(problems.includes('summary lacks visible universal disclaimer'));
    assert.ok(problems.includes('column 1 lacks visible framing'));
  });

  it('treats a summary under aria-hidden as hidden', () => {
    const { problems } = stateOf(comparePage({ wrapped: true, summaryAttrs: { 'aria-hidden': 'true' } }));
    assert.ok(problems.includes('summary hidden while wrapped'), problems.join('; '));
  });

  it('reports a column on one row whose full list is gone', () => {
    const page = comparePage();
    page.grid.children[1].children[0].shown = false;
    const { problems } = stateOf(page);
    assert.deepEqual(problems, [
      'column 2 lacks visible framing',
      'column 2 must use its full list on one row',
    ]);
  });

  it('reports the summary shown on one row', () => {
    const page = comparePage();
    page.summary.shown = true;
    assert.deepEqual(stateOf(page).problems, ['summary shown on one row']);
  });

  it('reports a wrapped column that still shows its full list', () => {
    const page = comparePage({ wrapped: true });
    page.grid.children[1].children[0].shown = true;
    assert.deepEqual(stateOf(page).problems, ['column 2 must use its pointer while wrapped']);
  });

  it('reports a column on one row that also shows its pointer', () => {
    const page = comparePage();
    page.grid.children[1].children[1].shown = true;
    assert.deepEqual(stateOf(page).problems, ['column 2 must use its full list on one row']);
  });

  it('reports a column on one row whose full list lacks the shared disclaimer', () => {
    const page = comparePage();
    page.grid.children[1].children[0].children[0].text = 'Something else.';
    assert.deepEqual(stateOf(page).problems, [
      'column 2 lacks visible framing',
      'column 2 must use its full list on one row',
    ]);
  });

  it('reports a column on one row that hides its own disclaimer', () => {
    const page = comparePage();
    page.grid.children[1].children[0].children[1].shown = false;
    assert.deepEqual(stateOf(page).problems, [
      'column 2 lacks visible framing',
      'column 2 must use its full list on one row',
    ]);
  });

  it('reports a wrapped column that shows part of its full list', () => {
    const page = comparePage({ wrapped: true });
    page.grid.children[1].children[0].shown = true;
    page.grid.children[1].children[0].children[0].shown = false;
    assert.deepEqual(stateOf(page).problems, ['column 2 must use its pointer while wrapped']);
  });

  // A non-course profile has no disclaimer of its own, and a column may carry two.
  it('passes a wrapped column with no disclaimer of its own beside one with two', () => {
    const page = comparePage({ wrapped: true, locals: [[], [LOCAL, 'A second local note.']] });
    assert.deepEqual(stateOf(page).problems, []);
  });

  it('reports a wrapped pointer that keeps one of its column’s two disclaimers', () => {
    const page = comparePage({ wrapped: true, locals: [[], [LOCAL, 'A second local note.']] });
    page.grid.children[1].children[1].children.pop();
    assert.deepEqual(stateOf(page).problems, [
      'column 2 lacks visible framing',
      'column 2 must use its pointer while wrapped',
    ]);
  });

  const brokenPointer = {
    'links elsewhere': (pointer) => {
      pointer.children[0].attrs.href = '#elsewhere';
    },
    'hides its link': (pointer) => {
      pointer.children[0].shown = false;
    },
    'drops its own disclaimer': (pointer) => {
      pointer.children.pop();
    },
    'hides its own disclaimer': (pointer) => {
      pointer.children[1].shown = false;
    },
  };
  for (const [what, breakIt] of Object.entries(brokenPointer)) {
    it(`reports a wrapped column whose pointer ${what}`, () => {
      const page = comparePage({ wrapped: true });
      breakIt(page.grid.children[1].children[1]);
      assert.deepEqual(stateOf(page).problems, [
        'column 2 lacks visible framing',
        'column 2 must use its pointer while wrapped',
      ]);
    });
  }

  it('fails closed on a column count the page does not declare', () => {
    assert.ok(
      stateOf(comparePage({ dataCount: 2 })).problems.includes('comparison column count missing or wrong'),
    );
    assert.ok(
      stateOf(comparePage({ count: 0 })).problems.includes('comparison column count missing or wrong'),
    );
  });
});
