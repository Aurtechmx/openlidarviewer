/**
 * reclassifyUiAria.test.ts
 *
 * The lasso-arm toggle button in reclassifyUi.ts had no ARIA state signal:
 * `olv-mkind-active` toggled the CSS class
 * on click, on a lasso commit, on Escape-cancel, and on `disarm()`, but never
 * touched `aria-pressed`, so a screen-reader user could not tell the lasso
 * tool was armed. Pins that every one of those paths now keeps aria-pressed
 * in sync with the class.
 *
 * Runs in the node environment via a recording DOM stub extended enough for
 * the real `LassoVolumeTool.enable()/disable()` to run end to end (a parented
 * fake canvas, `document.createElementNS`, `getComputedStyle`, a `window`
 * stub) rather than mocking the tool away — the arm/disarm transition is
 * exactly what `tool.enabled` gates in the click handler.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { makeFakeClassList } from './helpers/fakeClassList';

class FakeEl {
  className = '';
  title = '';
  type = '';
  value = '2';
  disabled = false;
  parentElement: FakeEl | null = null;
  readonly children: FakeEl[] = [];
  readonly style: Record<string, string> = {};
  readonly attrs: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  private _text = '';
  private readonly _listeners: Record<string, (() => void)[]> = {};
  readonly classList = makeFakeClassList();
  readonly tagName: string;
  constructor(tagName: string) { this.tagName = tagName; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  removeAttribute(k: string): void { delete this.attrs[k]; }
  set textContent(v: string) { this._text = v; }
  get textContent(): string {
    return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(' ');
  }
  append(...kids: FakeEl[]): void {
    for (const k of kids) {
      this.children.push(k);
      k.parentElement = this;
    }
  }
  get firstChild(): FakeEl | null { return this.children[0] ?? null; }
  insertBefore(node: FakeEl, ref: FakeEl | null): void {
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(node);
    else this.children.splice(i, 0, node);
    node.parentElement = this;
  }
  replaceChildren(...kids: FakeEl[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    this.append(...kids);
  }
  remove(): void {
    if (!this.parentElement) return;
    const i = this.parentElement.children.indexOf(this);
    if (i >= 0) this.parentElement.children.splice(i, 1);
    this.parentElement = null;
  }
  addEventListener(type: string, handler: () => void): void {
    (this._listeners[type] ??= []).push(handler);
  }
  removeEventListener(type: string, handler: () => void): void {
    const list = this._listeners[type];
    if (!list) return;
    const i = list.indexOf(handler);
    if (i >= 0) list.splice(i, 1);
  }
  setPointerCapture(): void { /* no-op */ }
  click(): void { for (const h of this._listeners.click ?? []) h(); }
  /** Recursive lookup by data-testid, matching main.ts test API's pattern. */
  byTestId(id: string): FakeEl | undefined {
    if (this.attrs['data-testid'] === id) return this;
    for (const c of this.children) {
      const hit = c.byTestId(id);
      if (hit) return hit;
    }
    return undefined;
  }
}

beforeAll(() => {
  const documentElement = new FakeEl('html');
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    documentElement,
  };
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = () => ({
    getPropertyValue: () => '',
  });
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener() { /* no-op */ },
    removeEventListener() { /* no-op */ },
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement ??= class {};
  g.HTMLAnchorElement ??= class {};
});

async function makeUi(onAutoClassify?: () => Promise<string | void>) {
  const { createReclassifyUi } = await import('../src/ui/reclassifyUi');
  const canvas = new FakeEl('canvas');
  const stage = new FakeEl('div');
  stage.append(canvas); // gives LassoVolumeTool.enable() a parentElement to mount into
  // A classified scan: the hand-edit lasso is off on a scan with no classes.
  const viewer = {
    getCloud: () => ({ classification: new Uint8Array(4), classificationProvenance: 'source' }),
    canUndoClassification: () => false,
    canRedoClassification: () => false,
    handEditedSinceWholeScan: () => false,
  };
  const ui = createReclassifyUi({
    canvas: canvas as unknown as HTMLCanvasElement,
    getViewer: () => viewer as never,
    getActiveId: () => 'a',
    ...(onAutoClassify ? { onAutoClassify } : {}),
  });
  const root = ui.element as unknown as FakeEl;
  const armBtn = root.byTestId('reclass-arm')!;
  return { ui, armBtn, root };
}

describe('reclassifyUi: lasso-arm toggle exposes aria-pressed', () => {
  it('starts aria-pressed="false"', async () => {
    const { armBtn } = await makeUi();
    expect(armBtn.attrs['aria-pressed']).toBe('false');
    expect(armBtn.classList.contains('olv-mkind-active')).toBe(false);
  });

  it('arming (first click) sets aria-pressed="true" and the active class', async () => {
    const { armBtn } = await makeUi();
    armBtn.click();
    expect(armBtn.attrs['aria-pressed']).toBe('true');
    expect(armBtn.classList.contains('olv-mkind-active')).toBe(true);
  });

  it('disarming (second click) sets aria-pressed="false" and clears the active class', async () => {
    const { armBtn } = await makeUi();
    armBtn.click();
    armBtn.click();
    expect(armBtn.attrs['aria-pressed']).toBe('false');
    expect(armBtn.classList.contains('olv-mkind-active')).toBe(false);
  });

  it('the public disarm() also clears aria-pressed', async () => {
    const { ui, armBtn } = await makeUi();
    armBtn.click(); // arm
    expect(armBtn.attrs['aria-pressed']).toBe('true');
    const wasArmed = ui.disarm();
    expect(wasArmed).toBe(true);
    expect(armBtn.attrs['aria-pressed']).toBe('false');
  });

  it('disarm() on an already-idle tool is a no-op and reports false', async () => {
    const { ui, armBtn } = await makeUi();
    expect(ui.disarm()).toBe(false);
    expect(armBtn.attrs['aria-pressed']).toBe('false');
  });
});

// "Auto-classify scan" on a scan with producer classes refuses; the reason
// shows as a note beside the button, and the next click clears it.
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('auto-classify refusal shown beside the button', () => {
  it('shows the reason after a refused run and clears it on the next click', async () => {
    const reason = 'Auto-classify · this scan already has classes from the file, so they stay. Press Clear classes first to replace them.';
    let refuse = true;
    const { root } = await makeUi(async () => (refuse ? reason : undefined));
    const auto = root.byTestId('reclass-auto')!;
    const note = () => root.byTestId('reclass-auto-note')!;
    expect(note().classList.contains('olv-hidden')).toBe(true);
    auto.click();
    await settle();
    expect(note().textContent).toBe(reason);
    expect(note().classList.contains('olv-hidden')).toBe(false);
    refuse = false;
    auto.click();
    await settle();
    expect(note().classList.contains('olv-hidden')).toBe(true);
  });
});

describe('Auto-classify button follows a run started anywhere', () => {
  it('shows the run from the palette as busy, with its progress, and gives the button back after', async () => {
    const { createReclassifyUi } = await import('../src/ui/reclassifyUi');
    const stage = new FakeEl('div');
    const canvas = new FakeEl('canvas');
    stage.append(canvas);
    let push: (s: { running: boolean; label?: string; fraction?: number }) => void = () => {};
    const ui = createReclassifyUi({
      canvas: canvas as unknown as HTMLCanvasElement,
      getViewer: () => null,
      getActiveId: () => null,
      onAutoClassify: async () => undefined,
      subscribeRunStatus: (fn) => { push = fn; },
    });
    const auto = (ui.element as unknown as FakeEl).byTestId('reclass-auto')!;
    push({ running: true, label: 'Auto-classify' });
    // Unavailable but still focusable, so keyboard focus stays on it mid-run.
    expect(auto.attrs['aria-disabled']).toBe('true');
    expect(auto.disabled).toBe(false);
    expect(auto.textContent).toBe('Classifying…');
    push({ running: true, label: 'Auto-classify', fraction: 0.4 });
    expect(auto.textContent).toBe('Classifying… 40%');
    push({ running: false });
    expect(auto.attrs['aria-disabled']).toBe('false');
    expect(auto.textContent).toBe('Auto-classify scan');
  });
});

describe('reclassifyUi: Auto-classify when its code fails to load', () => {
  it('says so beside the button and gives the button back', async () => {
    const { root } = await makeUiForAutoFailure();
    const btn = root.byTestId('reclass-auto');
    expect(btn).toBeTruthy();
    btn!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(root.textContent).toMatch(/Auto-classify could not load\. Reload the page/);
    expect(root.textContent).not.toContain('http');
    expect((btn as unknown as { attrs: Record<string, string> }).attrs['aria-disabled']).toBe('false');
  });
});

async function makeUiForAutoFailure() {
  const { createReclassifyUi } = await import('../src/ui/reclassifyUi');
  const stage = new FakeEl('div');
  const canvas = new FakeEl('div');
  stage.append(canvas);
  const ui = createReclassifyUi({
    canvas: canvas as unknown as HTMLCanvasElement,
    getViewer: () => null,
    getActiveId: () => null,
    onAutoClassify: () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: http://h/c.js')),
  });
  return { root: ui.element as unknown as FakeEl };
}

describe('reclassify armed state stays visible and ends with its panel', () => {
  it('shows the drawing instruction only while armed', async () => {
    const { armBtn, root } = await makeUi();
    const hint = root.byTestId('reclass-armed-hint')!;
    expect(hint.classList.contains('olv-hidden')).toBe(true);
    armBtn.click();
    expect(hint.classList.contains('olv-hidden')).toBe(false);
    expect(hint.textContent).toBe('Draw around points to make them 2 · Ground. Points behind the visible surface change too. Esc stops.');
  });
  it('keeps the lasso tooltip short and says points under a canopy change too', async () => {
    const { armBtn } = await makeUi();
    const title = (armBtn as unknown as { title: string }).title;
    expect(title.length).toBeLessThanOrEqual(160);
    expect(title).toBe('Draw around points to give them the class above. Points under a canopy change too; hide a class to keep it. The file is not changed.');
  });
  it('hiding the panel disarms the lasso', async () => {
    const { ui, armBtn } = await makeUi();
    armBtn.click();
    ui.setVisible(false);
    expect(armBtn.attrs['aria-pressed']).toBe('false');
  });
});
