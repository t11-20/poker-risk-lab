/**
 * Runs the table's real follow against a modelled page, 390px high with a 400ms smooth scroll. The
 * reader's row sits at 700 to 760 on the page and the band at 560 to 780, below the first screen.
 */

import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import type * as LiveTableModule from '../src/app/play/LiveTable.tsx';
import { ClientHooks, importWithClientHooks, stubBrowserGlobal } from './client-hooks.ts';

const { useFollowTheTable } = await importWithClientHooks<Pick<typeof LiveTableModule, 'useFollowTheTable'>>(
  '../src/app/play/LiveTable.tsx',
);

const VIEW = 390;
const GLIDE_MS = 400;

class Page {
  y = 0;
  rowTop = 700;
  rowShown = true;
  readonly log: string[] = [];
  private now = 5_000;
  private glide: { from: number; to: number; at: number } | null = null;
  private readonly listeners = new Map<string, Set<(event: object) => void>>();
  private readonly hooks = new ClientHooks();
  private follow: { readonly acted: () => void } | undefined;
  private readonly reduced: boolean;

  constructor(t: TestContext, reduced = false) {
    this.reduced = reduced;
    const page = this;
    const on = (name: string, run: (event: object) => void): void => {
      this.listeners.set(name, (this.listeners.get(name) ?? new Set()).add(run));
    };
    const off = (name: string, run: (event: object) => void): void => {
      this.listeners.get(name)?.delete(run);
    };
    stubBrowserGlobal(t, 'window', {
      get scrollY() {
        return page.y;
      },
      innerHeight: VIEW,
      addEventListener: on,
      removeEventListener: off,
      getComputedStyle: () => ({
        scrollPaddingBlockStart: '56px',
        scrollPaddingBlockEnd: '0px',
        fontSize: '16px',
        position: 'static',
        bottom: '0px',
      }),
      scrollTo: ({ top }: { top: number }) => {
        this.glide = null;
        this.y = top;
      },
      scrollBy: ({ top, behavior }: { top: number; behavior: string }) => {
        this.log.push(`${behavior} to ${String(this.y + top)}`);
        if (behavior === 'smooth') this.glide = { from: this.y, to: this.y + top, at: this.now };
        else this.y += top;
      },
    });
    const box = (top: number, height: number) => () => ({
      top: top - this.y,
      bottom: top + height - this.y,
      height,
    });
    const row = { getBoundingClientRect: () => box(this.rowTop, 60)(), nextElementSibling: null };
    const bar = { ...row, querySelector: () => row };
    const band = {
      style: {},
      parentElement: null,
      contains: () => true,
      getBoundingClientRect: box(560, 220),
      querySelector: (selector: string) =>
        selector === '.prl-action-bar' ? bar : selector.endsWith('__actions') && this.rowShown ? row : null,
    };
    const hero = { getBoundingClientRect: box(0, 500) };
    stubBrowserGlobal(t, 'document', {
      documentElement: { scrollHeight: 4_192 },
      activeElement: null,
      addEventListener: on,
      removeEventListener: off,
      querySelector: (selector: string) => (selector === '.prl-table__hero' ? hero : null),
    });
    for (const name of ['HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement']) {
      if (name in globalThis) continue;
      Object.defineProperty(globalThis, name, { configurable: true, value: class {} });
      t.after(() => Reflect.deleteProperty(globalThis, name));
    }
    t.mock.method(performance, 'now', () => this.now);
    this.band = band;
  }
  private readonly band: object;

  fire(name: string, event: object = {}): void {
    for (const run of this.listeners.get(name) ?? []) run(event);
  }

  /** A press as the browser reports it: the key first, then the click it makes. */
  press(key: string): void {
    this.fire('keydown', { key });
    this.follow?.acted();
  }

  /** The reader's own wheel, which ends a running smooth scroll. */
  wheelTo(y: number): void {
    this.fire('wheel');
    this.glide = null;
    this.y = y;
    this.fire('scroll');
  }

  wait(ms: number): void {
    for (let left = ms; left > 0; left -= 20) {
      this.now += 20;
      if (this.glide === null) continue;
      const part = Math.min(1, (this.now - this.glide.at) / GLIDE_MS);
      this.y = Math.round(this.glide.from + (this.glide.to - this.glide.from) * part);
      if (part === 1) this.glide = null;
      this.fire('scroll');
    }
  }

  frame(turn: string, handId = 'one', complete = false): void {
    const view = { handId, viewerSeat: 0, street: complete ? 'complete' : 'flop' };
    const live = { table: { view, seat: 0, turnAnnouncement: turn } };
    type Follow = typeof useFollowTheTable;
    this.follow = this.hooks.render(() =>
      // The follow reads only these fields of the model and of the band.
      useFollowTheTable(
        live as unknown as Parameters<Follow>[0],
        { current: this.band } as unknown as Parameters<Follow>[1],
        this.reduced,
      ),
    );
    this.hooks.commit();
  }

  /** The hand is under way, and the reader's first turn has started its scroll. */
  firstTurn(): void {
    this.frame('');
    this.wait(2_000);
    this.y = 0;
    this.press('Enter');
    this.log.length = 0;
    this.frame('Your turn');
  }

  seesRow(): boolean {
    return this.rowTop >= this.y + 56 && this.rowTop + 60 <= this.y + VIEW;
  }
}

describe('the follow while its own scroll is still running', () => {
  for (const key of ['Enter', ' ', 'ArrowDown']) {
    it(`shows the next turn after ${key === ' ' ? 'Space' : key} on a control during the scroll`, (t) => {
      const page = new Page(t);
      page.firstTurn();
      page.wait(80);
      page.press(key);
      page.wait(20);
      page.frame('');
      page.wait(1_500);
      page.rowTop += 120;
      page.frame('Your turn again');
      page.wait(1_500);
      assert.ok(page.seesRow(), `row at ${String(page.rowTop)}, page at ${String(page.y)}`);
    });

    it(`stops a scroll that would carry the next turn off after ${key === ' ' ? 'Space' : key}`, (t) => {
      const page = new Page(t);
      page.frame('');
      page.wait(2_000);
      page.y = 900;
      page.press('Enter');
      page.frame('Your turn');
      page.wait(60);
      page.press(key);
      page.rowTop = page.y + 200;
      page.frame('Your turn', 'two');
      page.frame('Your turn again', 'two');
      page.wait(1_500);
      assert.ok(page.seesRow(), `row at ${String(page.rowTop)}, page at ${String(page.y)}`);
    });
  }

  for (const after of [20, 60, 100, 200, 400]) {
    it(`brings in the result of a hand that ends ${String(after)}ms into the scroll`, (t) => {
      const page = new Page(t);
      page.firstTurn();
      page.wait(after);
      page.press('Enter');
      page.wait(20);
      page.rowShown = false;
      page.frame('', 'one', true);
      page.wait(3_000);
      assert.ok(page.y + VIEW >= 780, `band ends at 780, page shows to ${String(page.y + VIEW)}`);
    });
  }

  it('finishes a scroll the reader acted during, instead of resting half way', (t) => {
    const page = new Page(t);
    page.firstTurn();
    const [target] = page.log;
    page.wait(80);
    page.press('Enter');
    page.wait(40);
    page.frame('');
    page.wait(3_000);
    assert.equal(`smooth to ${String(page.y)}`, target);
  });

  for (const after of [300, 600]) {
    it(`leaves a reader who scrolled back ${String(after)}ms after it began where they went`, (t) => {
      const page = new Page(t);
      page.firstTurn();
      page.wait(2_000);
      page.press('Enter');
      page.frame('');
      page.rowTop += 400;
      page.frame('Your turn again');
      page.wait(after);
      const back = page.y - 150;
      page.wheelTo(back);
      page.frame('');
      page.frame('And again');
      page.wait(2_000);
      assert.equal(page.y, back);
    });
  }

  it('jumps, and has nothing to stop, for a reader with reduced motion', (t) => {
    const page = new Page(t, true);
    page.firstTurn();
    assert.ok(page.seesRow());
    assert.match(page.log.join(), /^auto to \d+$/u);
  });
});
