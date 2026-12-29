/**
 * redrawKeepingFocus.test.ts: which text a redraw carries into the rebuilt
 * field, and when it is saved. The fields here are plain objects with the few
 * members the helper reads.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { redrawKeepingFocus } from '../src/ui/redrawKeepingFocus';

type Handler = (e: { type: string; key?: string; isComposing?: boolean }) => void;

function field(saved: string) {
  const handlers = new Map<string, Set<Handler>>();
  const changes: string[] = [];
  const f = {
    tagName: 'INPUT',
    dataset: { focusKey: 'name:1' },
    value: saved,
    defaultValue: saved,
    selectionStart: 0,
    selectionEnd: 0,
    focused: false,
    changes,
    focus() { f.focused = true; (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement = f; },
    setSelectionRange(a: number, b: number) { f.selectionStart = a; f.selectionEnd = b; },
    addEventListener(type: string, h: Handler) { (handlers.get(type) ?? handlers.set(type, new Set()).get(type)!).add(h); },
    removeEventListener(type: string, h: Handler) { handlers.get(type)?.delete(h); },
    dispatchEvent(e: { type: string }) { if (e.type === 'change') changes.push(f.value); return true; },
    isConnected: true,
    fire(type: string, key?: string, isComposing = false) { for (const h of [...(handlers.get(type) ?? [])]) h({ type, key, isComposing }); },
  };
  return f;
}

function list(first: ReturnType<typeof field>) {
  let shown = first;
  return {
    show(next: ReturnType<typeof field>) { shown = next; },
    contains: (n: unknown) => n === shown,
    querySelectorAll: () => [shown],
    addEventListener() {},
    removeEventListener() {},
  };
}

const g = globalThis as unknown as { document?: unknown; Event?: unknown };
const hadEvent = 'Event' in g;
function open(old: ReturnType<typeof field>) {
  g.document = { activeElement: old };
  if (!hadEvent) g.Event = class { type: string; constructor(type: string) { this.type = type; } };
  return list(old);
}
afterEach(() => { delete g.document; if (!hadEvent) delete g.Event; });

describe('a redraw of a list with a focused name field', () => {
  it('carries typed text and its selection, and saves it once on Enter', () => {
    const old = field('Profile 1');
    old.value = 'North';
    old.selectionStart = old.selectionEnd = 5;
    const l = open(old);
    const next = field('Profile 1');
    redrawKeepingFocus(l as never, () => l.show(next));
    expect(next.focused).toBe(true);
    expect([next.value, next.selectionStart, next.selectionEnd]).toEqual(['North', 5, 5]);
    next.fire('keydown', 'h');
    expect(next.changes).toEqual([]);
    next.fire('keydown', 'Enter');
    next.fire('blur');
    expect(next.changes).toEqual(['North']);
  });

  it('keeps the selection in a field that is not changed yet, and saves nothing', () => {
    const old = field('Profile 1');
    old.selectionEnd = 9;
    const l = open(old);
    const next = field('Profile 1');
    redrawKeepingFocus(l as never, () => l.show(next));
    expect([next.focused, next.value, next.selectionStart, next.selectionEnd]).toEqual([true, 'Profile 1', 0, 9]);
    next.fire('blur');
    expect(next.changes).toEqual([]);
  });

  it('saves carried text when the field is left', () => {
    const old = field('Profile 1');
    old.value = 'North';
    const l = open(old);
    const next = field('Profile 1');
    redrawKeepingFocus(l as never, () => l.show(next));
    next.fire('blur');
    expect(next.changes).toEqual(['North']);
  });

  it('does not save on the Enter of an input method, or once the field is taken out', () => {
    const old = field('Profile 1');
    old.value = 'North';
    const l = open(old);
    const next = field('Profile 1');
    redrawKeepingFocus(l as never, () => l.show(next));
    next.fire('keydown', 'Enter', true);
    expect(next.changes).toEqual([]);
    next.isConnected = false;
    next.fire('blur');
    expect(next.changes).toEqual([]);
  });

  it('does not carry the text of a field that was only clicked into', () => {
    const old = field('Profile 1');
    const l = open(old);
    const next = field('South'); // renamed by another route
    redrawKeepingFocus(l as never, () => l.show(next));
    expect(next.focused).toBe(true);
    expect(next.value).toBe('South');
    next.fire('blur');
    expect(next.changes).toEqual([]);
  });
});
