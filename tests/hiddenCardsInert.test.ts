/**
 * hiddenCardsInert.test.ts
 *
 * A hidden or queued floating card is inert, so its buttons leave the tab
 * order and Enter cannot run an action that has expired. Covers the transient
 * lane, the app toast and the touch-gesture hint. A timed hide waits while
 * keyboard focus is inside the card and runs once focus leaves it.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createTransientLane, hideWhenFocusLeaves } from '../src/ui/transientLane';
import { createToastHost } from '../src/ui/panelChrome';
import { FakeEl } from './support/measurePanelDom';

type Handler = (ev: unknown) => void;
const timers = new Map<number, { fn: () => void; ms: number }>();
let nextTimer = 1;
const doc: { activeElement: unknown } & Record<string, unknown> = { activeElement: null };

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  Object.assign(doc, {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    querySelector: () => null,
  });
  g.document = doc;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
  g.window = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener: (_t: string, _fn: Handler) => {},
    removeEventListener: () => {},
    setTimeout: (fn: () => void, ms?: number) => {
      timers.set(nextTimer, { fn, ms: ms ?? 0 });
      return nextTimer++;
    },
    clearTimeout: (id: number) => { timers.delete(id); },
  };
});

beforeEach(() => {
  timers.clear();
  doc.activeElement = null;
});

function runWindowTimers(): void {
  const due = [...timers.values()].sort((a, b) => a.ms - b.ms);
  timers.clear();
  for (const t of due) t.fn();
}

const card = (): HTMLElement => new FakeEl('div') as unknown as HTMLElement;

describe('transient lane', () => {
  it('makes a waiting card inert and clears it when the card reaches the front', () => {
    const lane = createTransientLane(() => true);
    const a = card(), b = card();
    lane.claim(a);
    lane.claim(b);
    expect(a.inert).toBe(false);
    expect(b.inert).toBe(true);
    lane.release(a);
    expect(b.inert).toBe(false);
  });

  it('makes the card sent back by a first claim inert', () => {
    const lane = createTransientLane(() => true);
    const a = card(), b = card();
    lane.claim(a);
    lane.claim(b, undefined, { first: true });
    expect(a.inert).toBe(true);
    expect(b.inert).toBe(false);
  });

  it('never makes a card inert off the phone layout', () => {
    const lane = createTransientLane(() => false);
    const a = card(), b = card();
    lane.claim(a);
    lane.claim(b);
    expect([a.inert, b.inert]).toEqual([false, false]);
  });
});

describe('hideWhenFocusLeaves', () => {
  it('hides at once when focus is elsewhere', () => {
    const el = new FakeEl('div');
    const hide = vi.fn();
    hideWhenFocusLeaves(el as unknown as HTMLElement, hide);
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('waits while focus is inside and hides when focus leaves', () => {
    const el = new FakeEl('div');
    const btn = new FakeEl('button');
    el.append(btn);
    doc.activeElement = btn;
    const hide = vi.fn();
    hideWhenFocusLeaves(el as unknown as HTMLElement, hide);
    expect(hide).not.toHaveBeenCalled();
    el.dispatchEvent({ type: 'focusout', relatedTarget: null });
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('can be cancelled', () => {
    const el = new FakeEl('div');
    const btn = new FakeEl('button');
    el.append(btn);
    doc.activeElement = btn;
    const hide = vi.fn();
    const cancel = hideWhenFocusLeaves(el as unknown as HTMLElement, hide);
    cancel();
    el.dispatchEvent({ type: 'focusout', relatedTarget: null });
    expect(hide).not.toHaveBeenCalled();
  });
});

describe('the app toast', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function mount() {
    const body = new FakeEl('body');
    const toast = createToastHost(() => body as unknown as HTMLElement);
    const onClick = vi.fn();
    toast.show('Terrain scan ready', { label: 'Analyse terrain', onClick });
    const root = body.children[0];
    const btn = root.children.find((c) => c.tagName === 'button')!;
    return { toast, root, btn, onClick };
  }

  it('is inert once it expires, and its expired action does not run', () => {
    const { root, btn, onClick } = mount();
    expect(root.inert).toBe(false);
    vi.advanceTimersByTime(8000);
    expect(root.classList.contains('olv-visible')).toBe(false);
    expect(root.inert).toBe(true);
    btn.click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('keeps its role and clears inert before new text goes in', () => {
    const { toast, root } = mount();
    vi.advanceTimersByTime(8000);
    toast.show('Next notice');
    expect(root.inert).toBe(false);
    expect(root.getAttribute('role')).toBe('status');
    expect(root.children[0].textContent).toBe('Next notice');
  });

  it('stays up while its button has focus and hides when focus leaves', () => {
    const { root, btn } = mount();
    doc.activeElement = btn;
    vi.advanceTimersByTime(8000);
    expect(root.classList.contains('olv-visible')).toBe(true);
    expect(root.inert).toBe(false);
    root.dispatchEvent({ type: 'focusout', relatedTarget: null });
    expect(root.classList.contains('olv-visible')).toBe(false);
    expect(root.inert).toBe(true);
  });

  it('is inert after a dismissed suggestion', () => {
    const { toast, root } = mount();
    toast.dismissSuggestion();
    expect(root.inert).toBe(true);
  });
});

describe('the touch-gesture hint', () => {
  async function makeNavBar() {
    const { NavBar } = await import('../src/ui/NavBar');
    const noop = (): void => {};
    const bar = new NavBar({
      onModeChange: noop,
      onSpeedChange: noop,
      onToggleOrtho: noop,
      onCameraPreset: noop,
      onStandardView: noop,
    } as never);
    const hint = bar.touchHint as unknown as FakeEl;
    const dismiss = hint.querySelector('.olv-touch-hint-x')!;
    return { bar, hint, dismiss };
  }

  it('is inert until shown and inert again once it hides', async () => {
    const { bar, hint } = await makeNavBar();
    expect(hint.inert).toBe(true);
    bar.flashTouchHint();
    expect(hint.inert).toBe(false);
    runWindowTimers();
    expect(hint.classList.contains('olv-visible')).toBe(false);
    expect(hint.inert).toBe(true);
  });

  it('waits out its timer while Dismiss has focus', async () => {
    const { bar, hint, dismiss } = await makeNavBar();
    bar.flashTouchHint();
    doc.activeElement = dismiss;
    runWindowTimers();
    expect(hint.classList.contains('olv-visible')).toBe(true);
    hint.dispatchEvent({ type: 'focusout', relatedTarget: null });
    expect(hint.classList.contains('olv-visible')).toBe(false);
    expect(hint.inert).toBe(true);
  });

  it('hides at once when Dismiss is pressed', async () => {
    const { bar, hint, dismiss } = await makeNavBar();
    bar.flashTouchHint();
    doc.activeElement = dismiss;
    dismiss.click();
    expect(hint.classList.contains('olv-visible')).toBe(false);
    expect(hint.inert).toBe(true);
  });
});
