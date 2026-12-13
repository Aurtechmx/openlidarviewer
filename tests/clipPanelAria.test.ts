/**
 * clipPanelAria.test.ts
 *
 * Unit coverage for ClipPanel. Pins:
 *   - the Inside/Outside mode buttons expose aria-pressed alongside the
 *     existing `is-active` CSS class, both on click and on `setState`
 *     (a session-restore path that skips the click handler);
 *   - the "kept of total" readout is a role="status" aria-live="polite"
 *     live region from construction, so an extent edit's outcome reaches a
 *     screen-reader user without them re-reading the panel.
 *
 * Runs in the node environment via the same recording DOM stub the other
 * panel tests use (FakeEl records `setAttribute` into `.attrs` and captures
 * click listeners).
 */

import { describe, it, expect, beforeAll } from 'vitest';
import type { ClipBox } from '../src/render/clip/clipBox';
import type { ClipPanelCallbacks } from '../src/ui/ClipPanel';
import { makeFakeClassList } from './helpers/fakeClassList';

class FakeEl {
  className = '';
  title = '';
  type = '';
  disabled = false;
  checked = false;
  value = '';
  step = '';
  private _text = '';
  readonly children: FakeEl[] = [];
  readonly style: Record<string, string> = {};
  readonly attrs: Record<string, string> = {};
  private readonly _listeners: Record<string, (() => void)[]> = {};
  readonly classList = makeFakeClassList();
  readonly tagName: string;
  constructor(tagName: string) { this.tagName = tagName; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  removeAttribute(k: string): void { delete this.attrs[k]; }
  set textContent(v: string) { this._text = v; }
  get textContent(): string {
    return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(' ');
  }
  get ownText(): string { return this._text; }
  append(...kids: FakeEl[]): void { this.children.push(...kids.filter(Boolean)); }
  addEventListener(type: string, handler: () => void): void {
    (this._listeners[type] ??= []).push(handler);
  }
  click(): void { for (const h of this._listeners.click ?? []) h(); }
  /** Every descendant (incl. self) carrying `cls`. */
  byClass(cls: string): FakeEl[] {
    const out: FakeEl[] = [];
    if (this.className.split(/\s+/).includes(cls)) out.push(this);
    for (const c of this.children) out.push(...c.byClass(cls));
    return out;
  }
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement ??= class {};
  g.HTMLAnchorElement ??= class {};
});

function noopCallbacks(): ClipPanelCallbacks {
  return {
    onApply: () => {},
    fitBounds: () => null,
    keptCount: () => null,
  };
}

async function makePanel(cb: ClipPanelCallbacks = noopCallbacks()) {
  const { ClipPanel } = await import('../src/ui/ClipPanel');
  const panel = new ClipPanel(cb);
  const root = panel.element as unknown as FakeEl;
  return { panel, root };
}

describe('ClipPanel: mode buttons expose aria-pressed', () => {
  it('Keep inside starts pressed, Keep outside does not', async () => {
    const { root } = await makePanel();
    const inside = root.byClass('olv-bc-pill').find((b) => b.textContent === 'Keep inside')!;
    const outside = root.byClass('olv-bc-pill').find((b) => b.textContent === 'Keep outside')!;
    expect(inside.attrs['aria-pressed']).toBe('true');
    expect(outside.attrs['aria-pressed']).toBe('false');
  });

  it('clicking Keep outside flips aria-pressed on both buttons', async () => {
    const { root } = await makePanel();
    const inside = root.byClass('olv-bc-pill').find((b) => b.textContent === 'Keep inside')!;
    const outside = root.byClass('olv-bc-pill').find((b) => b.textContent === 'Keep outside')!;
    outside.click();
    expect(outside.attrs['aria-pressed']).toBe('true');
    expect(inside.attrs['aria-pressed']).toBe('false');
  });

  it('setState (session restore) updates aria-pressed without a click', async () => {
    const { panel, root } = await makePanel();
    const clip: ClipBox = {
      box: { min: [0, 0, 0], max: [1, 1, 1] },
      mode: 'keep-outside',
      enabled: true,
    };
    panel.setState(clip);
    const inside = root.byClass('olv-bc-pill').find((b) => b.textContent === 'Keep inside')!;
    const outside = root.byClass('olv-bc-pill').find((b) => b.textContent === 'Keep outside')!;
    expect(outside.attrs['aria-pressed']).toBe('true');
    expect(inside.attrs['aria-pressed']).toBe('false');
  });
});

describe('ClipPanel: "kept of total" readout is a live region', () => {
  it('carries role="status" aria-live="polite" from construction', async () => {
    const { root } = await makePanel();
    const readout = root.byClass('olv-export-fullres-hint')[0];
    expect(readout.attrs['role']).toBe('status');
    expect(readout.attrs['aria-live']).toBe('polite');
  });

  it('the live-region attributes survive an extent-driven readout update', async () => {
    const cb = {
      onApply: () => {},
      fitBounds: () => null,
      keptCount: () => ({ kept: 42, total: 100 }),
    };
    const { panel, root } = await makePanel(cb);
    panel.setState({ box: { min: [0, 0, 0], max: [1, 1, 1] }, mode: 'keep-inside', enabled: true });
    const readout = root.byClass('olv-export-fullres-hint')[0];
    expect(readout.attrs['role']).toBe('status');
    expect(readout.attrs['aria-live']).toBe('polite');
    expect(readout.textContent).toBe('42 of 100 points kept.');
  });
});

describe('ClipPanel controls', () => {
  it('draws the two modes as a two-option text control and the other actions as quiet buttons', async () => {
    const { root } = await makePanel();
    const pills = root.byClass('olv-bc-pill');
    const named = (text: string): FakeEl => pills.find((b) => b.textContent === text)!;
    const classes = (b: FakeEl): string[] => b.className.split(/\s+/);
    const pick = root.byClass('olv-lt-pick');
    expect(pick).toHaveLength(1);
    expect(classes(pick[0])).toContain('olv-clip-mode');
    for (const mode of ['Keep inside', 'Keep outside']) {
      expect(classes(named(mode)), mode).toContain('olv-lt-pick-option');
      expect(classes(named(mode)), mode).not.toContain('olv-lt-chip');
      expect(pick[0].children.includes(named(mode)), mode).toBe(true);
    }
    for (const action of ['Fit to scan', 'Turn off', 'Focus clipped region', 'Undo resize']) {
      expect(classes(named(action)), action).toContain('olv-lt-quiet');
    }
  });

  it('is one card: the on and off switch in its head, then the controls, the readout and Advanced', async () => {
    const { root } = await makePanel();
    const card = root.byClass('olv-clip-body')[0];
    expect(card.className.split(/\s+/)).toContain('olv-lt-well');
    const head = card.children[0];
    expect(head.className.split(/\s+/)).toContain('olv-clip-enable');
    expect(head.tagName).toBe('label');
    expect(head.textContent).toBe('Clip the scan to this box');
    const box = head.children.find((c) => c.tagName === 'input')!;
    expect(box.className.split(/\s+/)).toContain('olv-lt-switch');
    // Fit, Focus, Turn off and Undo resize share one row of quiet actions.
    const actions = root.byClass('olv-clip-actions')[0];
    expect(actions.children.map((c) => c.textContent)).toEqual(['Fit to scan', 'Focus clipped region', 'Turn off', 'Undo resize']);
    expect(root.byClass('olv-clip-advanced')).toHaveLength(1);
  });

  it('Draw clipping box is the one bright action while no box exists, and quiet once one does', async () => {
    const { panel, root } = await makePanel();
    panel.setOnDrawBox(() => {});
    const draw = root.byClass('olv-clip-draw')[0];
    expect(draw.textContent).toBe('Draw clipping box');
    expect(draw.classList.contains('olv-lt-go')).toBe(true);
    expect(draw.classList.contains('olv-lt-quiet')).toBe(false);
    panel.adoptBounds({ box: { min: [0, 0, 0], max: [1, 1, 1] }, mode: 'keep-inside', enabled: true });
    expect(draw.classList.contains('olv-lt-go')).toBe(false);
    expect(draw.classList.contains('olv-lt-quiet')).toBe(true);
    // Drawing a new box is the step in hand again.
    panel.setDrawHint('Click one corner of the box');
    expect(draw.classList.contains('olv-lt-go')).toBe(true);
    panel.setDrawHint(null);
    expect(draw.classList.contains('olv-lt-go')).toBe(false);
  });
});
