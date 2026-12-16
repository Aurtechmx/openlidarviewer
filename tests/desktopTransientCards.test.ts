/**
 * desktopTransientCards.test.ts
 *
 * Off the phone layout the app toast and the one-time first-use hint share the
 * transient lane: one of the two is on screen at a time, the other waits
 * hidden and inert, and each card's timer starts when it comes forward. A
 * toast takes the front from the hint, and the hint returns once the toast
 * has gone.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createToastHost } from '../src/ui/panelChrome';
import { FakeEl } from './support/measurePanelDom';

const doc: { activeElement: unknown } & Record<string, unknown> = { activeElement: null };
const store = new Map<string, string>();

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
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  g.window = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener: () => {},
    removeEventListener: () => {},
    // Read the globals at call time, so the fake timers drive both.
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  store.clear();
  doc.activeElement = null;
});
afterEach(() => vi.useRealTimers());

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
  return { bar, hint: bar.touchHint as unknown as FakeEl };
}

const waiting = (el: FakeEl): boolean => el.classList.contains('olv-lane-wait');
const visible = (el: FakeEl): boolean => el.classList.contains('olv-visible') && !waiting(el);

describe('desktop toast and first-use hint', () => {
  it('show one card at a time, and the hint timer starts when it comes forward', async () => {
    const { bar, hint } = await makeNavBar();
    const body = new FakeEl('body');
    const toast = createToastHost(() => body as unknown as HTMLElement);

    bar.flashFirstUseHint();
    expect(visible(hint)).toBe(true);
    vi.advanceTimersByTime(3000);

    toast.show('Terrain scan ready', { label: 'Analyse terrain', onClick: () => {} });
    const root = body.children[0];
    expect(visible(root)).toBe(true);
    expect(waiting(hint)).toBe(true);
    expect(hint.inert).toBe(true);

    // The toast's 8 s run out; the hint returns with its full 12 s.
    vi.advanceTimersByTime(8000);
    expect(root.classList.contains('olv-visible')).toBe(false);
    expect(visible(hint)).toBe(true);
    expect(hint.inert).toBe(false);
    vi.advanceTimersByTime(11_000);
    expect(visible(hint)).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(hint.classList.contains('olv-visible')).toBe(false);
    expect(hint.inert).toBe(true);
  });

  it('a toast with no hint up shows at once', () => {
    const body = new FakeEl('body');
    const toast = createToastHost(() => body as unknown as HTMLElement);
    toast.show('Camera · Top view.');
    const root = body.children[0];
    expect(visible(root)).toBe(true);
    expect(root.inert).toBe(false);
    vi.advanceTimersByTime(6000);
    expect(root.classList.contains('olv-visible')).toBe(false);
  });
});
