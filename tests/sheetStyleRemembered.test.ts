/**
 * The sheet style is remembered on this device: a new page starts on the
 * style chosen last, in every dialog that offers it. A stored value that is
 * not a style reads as Light, a blocked or full store keeps the choice for the
 * page only, and a session file never carries the style.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

class Node0 {
  className = ''; id = ''; name = ''; type = ''; value = ''; checked = false; htmlFor = ''; title = ''; textContent = '';
  readonly children: Node0[] = [];
  private readonly changes: Array<() => void> = [];
  readonly tagName: string;
  constructor(tagName: string) { this.tagName = tagName; }
  append(...kids: Node0[]): void { this.children.push(...kids); }
  setAttribute(): void {}
  addEventListener(type: string, fn: () => void): void { if (type === 'change') this.changes.push(fn); }
  pick(): void { this.checked = true; for (const fn of this.changes) fn(); }
}
function radios(root: Node0): Node0[] {
  const out: Node0[] = [];
  const walk = (n: Node0): void => { if (n.tagName === 'INPUT') out.push(n); n.children.forEach(walk); };
  walk(root);
  return out;
}
const checked = (root: Node0): string | undefined => radios(root).find((r) => r.checked)?.value;

/** A localStorage stand-in; `failWrites` throws on setItem as a full store does, `failAll` on every call. */
function fakeStorage(opts: { failWrites?: boolean; failAll?: boolean } = {}) {
  const m = new Map<string, string>();
  return {
    map: m,
    getItem: (k: string) => { if (opts.failAll) throw new Error('blocked'); return m.get(k) ?? null; },
    setItem: (k: string, v: string) => { if (opts.failAll || opts.failWrites) throw new Error('QuotaExceededError'); m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

/** A fresh page: new module instances over the given storage. */
async function freshPage() {
  vi.resetModules();
  const style = await import('../src/export/sheetKit/sessionStyle');
  const control = await import('../src/ui/sheetStyleControl');
  return { ...style, ...control };
}

beforeEach(() => {
  (globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => new Node0(tag.toUpperCase()) };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('remembered sheet style', () => {
  it('a new page starts on the style chosen last, in every control and dialog', async () => {
    const store = fakeStorage();
    vi.stubGlobal('localStorage', store);
    const first = await freshPage();
    expect(first.sheetStyle()).toBe('light');
    radios(first.sheetStyleControl() as unknown as Node0).find((r) => r.value === 'dark')!.pick();
    expect(store.map.get(first.SHEET_STYLE_KEY)).toBe('dark');

    const next = await freshPage();
    // The map sheet dialog selects sheetStyle(); the profile dialog, the Export
    // tab and the room and object panel each build a sheetStyleControl.
    expect(next.sheetStyle()).toBe('dark');
    for (let i = 0; i < 3; i++) expect(checked(next.sheetStyleControl() as unknown as Node0)).toBe('dark');
  });

  it('reads an unknown or corrupt stored value as Light without throwing', async () => {
    for (const bad of ['sepia', '', '{"style":"dark"}', 'DARK', '\u0000']) {
      const store = fakeStorage();
      vi.stubGlobal('localStorage', store);
      const page0 = await freshPage();
      store.map.set(page0.SHEET_STYLE_KEY, bad);
      const page = await freshPage();
      expect(page.sheetStyle(), JSON.stringify(bad)).toBe('light');
    }
  });

  it('keeps the choice for the page when storage is full or blocked', async () => {
    for (const opts of [{ failWrites: true }, { failAll: true }]) {
      vi.stubGlobal('localStorage', fakeStorage(opts));
      const page = await freshPage();
      expect(page.sheetStyle()).toBe('light');
      const a = page.sheetStyleControl() as unknown as Node0;
      expect(() => radios(a).find((r) => r.value === 'classic')!.pick()).not.toThrow();
      expect(page.sheetStyle()).toBe('classic');
      expect(checked(page.sheetStyleControl() as unknown as Node0)).toBe('classic');
    }
  });

  it('works with no storage at all', async () => {
    vi.stubGlobal('localStorage', undefined);
    const page = await freshPage();
    page.setSheetStyle('dark');
    expect(page.sheetStyle()).toBe('dark');
  });

  it('is never written to a session file', async () => {
    vi.stubGlobal('localStorage', fakeStorage());
    const page = await freshPage();
    page.setSheetStyle('dark');
    const { serializeSession } = await import('../src/io/session');
    const json = serializeSession({
      measurements: [], annotations: [], views: [], origin: [0, 0, 0], upAxis: 'z', unitSystem: 'metric',
    });
    expect(json).not.toMatch(/sheetStyle|"style"|"dark"/i);
    for (const f of ['src/io/session.ts', 'src/app/sessionSnapshot.ts']) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/sessionStyle|sheetStyle/);
    }
  });
});
