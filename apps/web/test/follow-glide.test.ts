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
  stageTop = 0;
  bandHeight = 220;
  /** How far the page still runs on after a stop, because the browser scrolls on another thread. */
  slip = 0;
  rowShown = true;
  readonly log: string[] = [];
  private now = 5_000;
  private slipping = 0;
  private readonly timers = new Map<number, { readonly at: number; readonly run: () => void }>();
  private timerId = 0;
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
      setTimeout: (run: () => void, ms: number) => {
        this.timerId += 1;
        this.timers.set(this.timerId, { at: this.now + ms, run });
        return this.timerId;
      },
      clearTimeout: (id: number) => this.timers.delete(id),
      scrollTo: ({ top }: { top: number }) => {
        this.slipping = this.glide === null ? 0 : this.slip;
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
      parentElement: {
        getBoundingClientRect: () => box(this.stageTop, 800)(),
        querySelector: () => null,
        querySelectorAll: () => [],
      },
      contains: () => true,
      getBoundingClientRect: () => box(560, this.bandHeight)(),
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

  /** The page coasts on after the finger lifts, with no input event. */
  coastTo(y: number): void {
    this.y = y;
    this.fire('scroll');
  }

  /** A finger on the page ends a running smooth scroll and moves nothing. */
  tap(): void {
    this.glide = null;
  }

  /** A layout change above the view moves the page. Chrome keeps the running scroll's end. */
  shift(by: number, movesEnd = false): void {
    this.y += by;
    this.stageTop += by;
    this.rowTop += by;
    if (movesEnd && this.glide !== null)
      this.glide = { ...this.glide, from: this.glide.from + by, to: this.glide.to + by };
    this.fire('scroll');
  }

  wait(ms: number): void {
    for (let left = ms; left > 0; left -= 20) {
      this.now += 20;
      for (const [id, timer] of this.timers) {
        if (timer.at > this.now) continue;
        this.timers.delete(id);
        timer.run();
      }
      if (this.slipping !== 0) {
        this.y += this.slipping;
        this.slipping = 0;
        this.fire('scroll');
      }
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
  for (const key of ['Enter', ' ']) {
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

  const stops: readonly [string, (page: Page) => void][] = [
    ['a tap', (page) => page.tap()],
    ['a wheel notch onwards', (page) => page.wheelTo(page.y + 30)],
    ['a nudge back', (page) => page.wheelTo(page.y - 6)],
  ];
  for (const [name, stop] of stops) {
    it(`shows the next turn when ${name} stopped the scroll before the reader acted`, (t) => {
      const page = new Page(t);
      page.firstTurn();
      page.wait(100);
      stop(page);
      page.press('Enter');
      page.wait(20);
      page.frame('');
      page.wait(1_200);
      page.frame('Your turn again');
      page.wait(1_500);
      assert.ok(page.seesRow(), `row at ${String(page.rowTop)}, page at ${String(page.y)}`);
    });

    // The band ends at 770, where the turn's own scroll lands, so nothing but that scroll shows it.
    for (const then of [20, 100, 200]) {
      it(`brings in the result ${String(then)}ms after ${name} stopped the turn's scroll`, (t) => {
        const page = new Page(t);
        page.bandHeight = 210;
        page.firstTurn();
        page.wait(200);
        stop(page);
        page.press('Enter');
        page.wait(then);
        page.rowShown = false;
        page.frame('', 'one', true);
        page.wait(3_000);
        assert.ok(page.y + VIEW >= 770, `page shows to ${String(page.y + VIEW)}`);
      });
    }
  }

  for (const by of [-20, 40, 120]) {
    it(`still stops its scroll after a layout change moved the page ${String(by)}px`, (t) => {
      const page = new Page(t);
      page.rowTop = 1_200;
      page.firstTurn();
      page.wait(60);
      page.shift(by);
      page.wait(280);
      page.press('Enter');
      page.rowTop = page.y + 120;
      page.frame('Your turn again', 'two');
      page.wait(1_500);
      assert.ok(page.seesRow(), `row at ${String(page.rowTop)}, page at ${String(page.y)}`);
    });
  }

  it('shows a turn the page slipped past after it was stopped', (t) => {
    // Chrome on a slowed processor: stopped at 1013, and 970 one event later.
    const page = new Page(t);
    page.firstTurn();
    page.wait(200);
    page.press('Enter');
    page.slip = 90;
    page.rowTop = page.y + 80;
    page.frame('Your turn again', 'two');
    page.wait(1_500);
    assert.ok(page.seesRow(), `row at ${String(page.rowTop)}, page at ${String(page.y)}`);
  });

  for (const end of ['kept', 'moved']) {
    it(`follows a turn again when a notice above the table pushes it down, scroll end ${end}`, (t) => {
      const page = new Page(t);
      page.firstTurn();
      page.wait(340);
      page.shift(119, end === 'moved');
      page.wait(1_500);
      assert.ok(page.seesRow(), `row at ${String(page.rowTop)}, page at ${String(page.y)}`);
    });
  }

  it('leaves a reader who scrolls right after a stop where they went', (t) => {
    const page = new Page(t);
    page.firstTurn();
    page.wait(200);
    page.press('Enter');
    page.rowTop = page.y + 80;
    page.frame('Your turn again', 'two');
    const away = page.y + 200;
    page.wheelTo(away);
    page.wait(1_500);
    assert.equal(page.y, away);
  });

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

  const moves: readonly [string, (page: Page) => void][] = [
    ['still coasting from a flick', (page) => page.coastTo(page.y - 60)],
    ['pushed by a notice', (page) => page.shift(119)],
  ];
  for (const [name, move] of moves) {
    it(`leaves a reader who scrolled away where they are when the turn finds the page ${name}`, (t) => {
      const page = new Page(t);
      page.firstTurn();
      page.wait(2_000);
      page.press('Enter');
      page.frame('');
      page.wheelTo(page.y - 200);
      page.wait(500);
      page.frame('Your turn again');
      page.wait(40);
      move(page);
      const { y } = page;
      page.wait(2_000);
      assert.equal(page.y, y);
    });
  }

  for (const by of [119, -119]) {
    it(`follows a turn after a notice moved a page at rest ${String(by)}px`, (t) => {
      const page = new Page(t);
      page.firstTurn();
      page.wait(2_000);
      page.press('Enter');
      page.wait(20);
      page.frame('');
      page.wait(2_000);
      page.shift(by);
      page.wait(500);
      page.rowTop = page.y + VIEW;
      page.frame('Your turn again');
      page.wait(1_500);
      assert.ok(page.seesRow(), `row at ${String(page.rowTop)}, page at ${String(page.y)}`);
    });
  }

  it('leaves a reader who scrolled away from a page a notice had moved', (t) => {
    const page = new Page(t);
    page.firstTurn();
    page.wait(2_000);
    page.press('Enter');
    page.wait(20);
    page.frame('');
    page.wait(1_500);
    page.shift(119);
    page.wheelTo(page.y - 300);
    page.wait(500);
    const { y } = page;
    page.frame('Your turn again');
    page.wait(1_500);
    assert.equal(page.y, y);
  });

  for (const after of [420, 600, 900]) {
    it(`leaves a reader who dragged the scrollbar ${String(after)}ms after a deal's scroll began`, (t) => {
      const page = new Page(t);
      page.frame('');
      page.wait(after);
      page.coastTo(page.y - 150);
      page.wait(2_000);
      const { y } = page;
      page.frame('Your turn');
      page.wait(2_000);
      assert.equal(page.y, y);
    });
  }

  it('leaves the page where Tab took it', (t) => {
    const page = new Page(t);
    page.firstTurn();
    page.wait(600);
    page.fire('keydown', { key: 'Tab', target: null });
    page.coastTo(page.y - 300);
    const { y } = page;
    page.wait(2_000);
    assert.equal(page.y, y);
  });

  it('jumps, and has nothing to stop, for a reader with reduced motion', (t) => {
    const page = new Page(t, true);
    page.firstTurn();
    assert.ok(page.seesRow());
    assert.match(page.log.join(), /^auto to \d+$/u);
  });
});
