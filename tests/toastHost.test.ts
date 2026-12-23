/**
 * toastHost.test.ts
 *
 * The app's one toast, extracted from the shell. Pins what a caller relies on:
 * one live region created on first use, content replaced on every call, the
 * action button firing its callback, and the dismiss timer keyed to whether
 * an action is present.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { createToastHost } from '../src/ui/panelChrome';
import { appTransientLane } from '../src/ui/transientLane';

interface Box { left: number; right: number; top: number; bottom: number }

class FakeEl {
  box: Box = { left: 0, right: 0, top: 0, bottom: 0 };
  getBoundingClientRect(): Box { return this.box; }
  className = '';
  readonly dataset: Record<string, string> = {};
  type = '';
  textContent = '';
  readonly children: FakeEl[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<() => void>>();
  readonly classes = new Set<string>();
  readonly tagName: string;
  constructor(tagName: string) { this.tagName = tagName; }
  setAttribute(n: string, v: string): void { this.attrs.set(n, v); }
  append(...kids: FakeEl[]): void { this.children.push(...kids); }
  replaceChildren(...kids: FakeEl[]): void { this.children.length = 0; this.children.push(...kids); }
  addEventListener(t: string, h: () => void): void { (this.listeners.get(t) ?? this.listeners.set(t, []).get(t)!).push(h); }
  click(): void { for (const h of this.listeners.get('click') ?? []) h(); }
  blur(): void {}
  get classList() {
    const c = this.classes;
    return { add: (x: string) => c.add(x), remove: (x: string) => c.delete(x), contains: (x: string) => c.has(x), toggle: (x: string, on?: boolean) => { if (on ?? !c.has(x)) c.add(x); else c.delete(x); return c.has(x); } };
  }
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
});

describe('createToastHost', () => {
  it('creates one live region on first use and reuses it', () => {
    const body = new FakeEl('body');
    const toast = createToastHost(() => body as unknown as HTMLElement);
    toast.show('one');
    toast.show('two');
    expect(body.children).toHaveLength(1);
    const root = body.children[0];
    expect(root.attrs.get('role')).toBe('status');
    expect(root.attrs.get('aria-live')).toBe('polite');
    expect(root.children.map((c) => c.textContent)).toEqual(['two']);
  });

  it('renders the action as a button that fires the callback, and drops it on the next info toast', () => {
    const body = new FakeEl('body');
    const toast = createToastHost(() => body as unknown as HTMLElement);
    const onClick = vi.fn();
    toast.show('save?', { label: 'Save', onClick });
    const root = body.children[0];
    const btn = root.children.find((c) => c.tagName === 'button')!;
    expect(btn.textContent).toBe('Save');
    btn.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    toast.show('done');
    expect(root.children.some((c) => c.tagName === 'button')).toBe(false);
  });

  it('renders several actions as buttons in order, each firing its own callback', () => {
    const body = new FakeEl('body');
    const toast = createToastHost(() => body as unknown as HTMLElement);
    const save = vi.fn();
    const details = vi.fn();
    toast.show('Lasso volume', [{ label: 'Save', onClick: save }, { label: 'Details', onClick: details }]);
    const buttons = body.children[0].children.filter((c) => c.tagName === 'button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Save', 'Details']);
    buttons[1].click();
    expect(details).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('marks the action named as the bright one, and the others quiet, without moving a button', () => {
    const body = new FakeEl('body');
    const toast = createToastHost(() => body as unknown as HTMLElement);
    toast.show('Session restored', [{ label: 'Keep', onClick: vi.fn() }, { label: 'Open scan', onClick: vi.fn(), primary: true }]);
    const buttons = body.children[0].children.filter((c) => c.tagName === 'button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Keep', 'Open scan']);
    expect(buttons.map((b) => b.className)).toEqual(['olv-lasso-toast-action is-quiet', 'olv-lasso-toast-action is-primary']);
    // With no action named, the buttons carry no extra class: the first is the bright one.
    toast.show('Lasso volume', [{ label: 'Save', onClick: vi.fn() }, { label: 'Details', onClick: vi.fn() }]);
    const plain = body.children[0].children.filter((c) => c.tagName === 'button');
    expect(plain.map((b) => b.className)).toEqual(['olv-lasso-toast-action', 'olv-lasso-toast-action']);
  });

  it('dismissSuggestion hides a toast offering an action and leaves a plain message alone', () => {
    const body = new FakeEl('body');
    const toast = createToastHost(() => body as unknown as HTMLElement);
    toast.show('Terrain scan ready', { label: 'Analyse terrain', onClick: vi.fn() });
    const root = body.children[0];
    expect(root.classList.contains('olv-visible')).toBe(true);
    toast.dismissSuggestion();
    expect(root.classList.contains('olv-visible')).toBe(false);
    toast.show('Saved.');
    toast.dismissSuggestion();
    expect(root.classList.contains('olv-visible')).toBe(true);
  });

  /** Run `check` with a fake clock and a document whose open dialogs have the boxes in `dialogs`. */
  function overDialogs(check: (dialogs: Box[]) => void): void {
    vi.useFakeTimers();
    const dialogs: Box[] = [];
    const doc = document as unknown as { querySelectorAll?: (s: string) => unknown[] };
    doc.querySelectorAll = (s) => (s.includes('[aria-modal="true"]') ? dialogs.map((box) => ({ getBoundingClientRect: () => box })) : []);
    try {
      check(dialogs);
    } finally {
      delete doc.querySelectorAll;
      vi.useRealTimers();
    }
  }

  it('holds a suggestion while a dialog is open and gives it its full time after', () => {
    overDialogs((dialogs) => {
      const body = new FakeEl('body');
      const toast = createToastHost(() => body as unknown as HTMLElement);
      toast.show('Object scan ready', { label: 'Measure volume', onClick: () => {} });
      const root = body.children[0];
      root.box = { left: 0, right: 300, top: 4, bottom: 40 };
      vi.advanceTimersByTime(2_000);
      // Held even with room beside the dialog.
      dialogs.push({ left: 0, right: 300, top: 60, bottom: 500 });
      vi.advanceTimersByTime(60_000);
      expect(root.classes.has('olv-visible')).toBe(true);
      expect('clear' in root.dataset).toBe(false);
      dialogs.length = 0;
      vi.advanceTimersByTime(5_500);
      expect(root.classes.has('olv-visible')).toBe(true);
      vi.advanceTimersByTime(500);
      expect(root.classes.has('olv-visible')).toBe(false);
    });
  });

  it('shows a plain message over a dialog when it fits beside it, for its own 6 s', () => {
    overDialogs((dialogs) => {
      const body = new FakeEl('body');
      const toast = createToastHost(() => body as unknown as HTMLElement);
      toast.show('one');
      const root = body.children[0];
      root.box = { left: 0, right: 300, top: 4, bottom: 40 };
      dialogs.push({ left: 0, right: 300, top: 60, bottom: 500 });
      toast.show('Saved.');
      expect('clear' in root.dataset).toBe(true);
      vi.advanceTimersByTime(6_000);
      expect(root.classes.has('olv-visible')).toBe(false);
    });
  });

  it('holds a plain message that was up before the dialog and would be covered by it, and gives it its time after', () => {
    overDialogs((dialogs) => {
      const body = new FakeEl('body');
      const toast = createToastHost(() => body as unknown as HTMLElement);
      toast.show('A message of several lines');
      const root = body.children[0];
      root.box = { left: 0, right: 300, top: 4, bottom: 75 };
      vi.advanceTimersByTime(500);
      dialogs.push({ left: 0, right: 300, top: 47, bottom: 500 });
      vi.advanceTimersByTime(60_000);
      expect('clear' in root.dataset).toBe(false);
      expect(root.classes.has('olv-visible')).toBe(true);
      dialogs.length = 0;
      vi.advanceTimersByTime(5_000);
      expect(root.classes.has('olv-visible')).toBe(true);
      vi.advanceTimersByTime(500);
      expect(root.classes.has('olv-visible')).toBe(false);
    });
  });

  it.each([['raised while the dialog is open', true], ['raised just before the dialog opens', false]])(
    'keeps a plain message %s readable over it, for its own 6 s', (_when, first) => {
      overDialogs((dialogs) => {
        const body = new FakeEl('body');
        const toast = createToastHost(() => body as unknown as HTMLElement);
        toast.show('one');
        const root = body.children[0];
        root.box = { left: 0, right: 300, top: 4, bottom: 75 };
        const dialog = { left: 0, right: 300, top: 47, bottom: 500 };
        if (first) dialogs.push(dialog);
        toast.show('Not exported: the reason, in several lines');
        if (!first) dialogs.push(dialog);
        expect('clear' in root.dataset).toBe(true);
        vi.advanceTimersByTime(5_500);
        expect('clear' in root.dataset).toBe(true);
        expect(root.classes.has('olv-visible')).toBe(true);
        vi.advanceTimersByTime(500);
        expect(root.classes.has('olv-visible')).toBe(false);
      });
    });

  it.each([
    ['a message raised over a dialog comes before it', true, false, true],
    ['a message with no dialog open waits for it', false, false, false],
    ['a suggestion raised over a dialog waits for it', true, true, false],
  ])('phone layout, another card on screen: %s', (_what, dialogOpen, suggestion, front) => {
    overDialogs((dialogs) => {
      const g = globalThis as { matchMedia?: unknown };
      g.matchMedia = () => ({ matches: true });
      const card = new FakeEl('div') as unknown as HTMLElement;
      const body = new FakeEl('body');
      // The lane is shared, and the tests above leave their toasts in it.
      for (let el = appTransientLane().front(); el; el = appTransientLane().front()) appTransientLane().release(el);
      try {
        appTransientLane().claim(card);
        if (dialogOpen) dialogs.push({ left: 0, right: 300, top: 47, bottom: 500 });
        const toast = createToastHost(() => body as unknown as HTMLElement);
        toast.show('Not exported: the reason', suggestion ? { label: 'Go', onClick: () => {} } : undefined);
        expect(body.children[0].classes.has('olv-lane-wait')).toBe(!front);
        expect((card as unknown as FakeEl).classes.has('olv-lane-wait')).toBe(front);
      } finally {
        appTransientLane().release(body.children[0] as unknown as HTMLElement);
        appTransientLane().release(card);
        delete g.matchMedia;
      }
    });
  });

  it.each([
    ['a message comes before it when the dialog opens with it', false, 50, true],
    ['a message waits when the dialog opens later', false, 400, false],
    ['a suggestion waits', true, 50, false],
  ])('phone layout, another card on screen, a dialog opens after the message: %s', (_what, suggestion, opensAt, front) => {
    overDialogs((dialogs) => {
      const g = globalThis as { matchMedia?: unknown };
      g.matchMedia = () => ({ matches: true });
      const card = new FakeEl('div') as unknown as HTMLElement;
      const body = new FakeEl('body');
      for (let el = appTransientLane().front(); el; el = appTransientLane().front()) appTransientLane().release(el);
      try {
        appTransientLane().claim(card);
        const toast = createToastHost(() => body as unknown as HTMLElement);
        toast.show('Not exported: the reason', suggestion ? { label: 'Go', onClick: () => {} } : undefined);
        const root = body.children[0];
        root.box = { left: 0, right: 300, top: 4, bottom: 75 };
        expect(root.classes.has('olv-lane-wait')).toBe(true);
        vi.advanceTimersByTime(opensAt);
        dialogs.push({ left: 0, right: 300, top: 47, bottom: 500 });
        vi.advanceTimersByTime(100);
        expect(root.classes.has('olv-lane-wait')).toBe(!front);
        expect((card as unknown as FakeEl).classes.has('olv-lane-wait')).toBe(front);
        expect('clear' in root.dataset).toBe(front);
        // Its own 6 s start when it is on screen; the card returns after it.
        vi.advanceTimersByTime(5_500);
        expect(root.classes.has('olv-visible')).toBe(true);
        vi.advanceTimersByTime(1_000);
        expect(root.classes.has('olv-visible')).toBe(!front);
        expect((card as unknown as FakeEl).classes.has('olv-lane-wait')).toBe(false);
      } finally {
        appTransientLane().release(body.children[0] as unknown as HTMLElement);
        appTransientLane().release(card);
        delete g.matchMedia;
      }
    });
  });

  it('dismisses after 6 s for a message and 8 s when an action is present', () => {
    vi.useFakeTimers();
    try {
      const body = new FakeEl('body');
      const toast = createToastHost(() => body as unknown as HTMLElement);
      toast.show('info');
      const root = body.children[0];
      vi.advanceTimersByTime(5_999);
      expect(root.classes.has('olv-visible')).toBe(true);
      vi.advanceTimersByTime(1);
      expect(root.classes.has('olv-visible')).toBe(false);
      toast.show('act', { label: 'Go', onClick: () => {} });
      vi.advanceTimersByTime(7_999);
      expect(root.classes.has('olv-visible')).toBe(true);
      vi.advanceTimersByTime(1);
      expect(root.classes.has('olv-visible')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
