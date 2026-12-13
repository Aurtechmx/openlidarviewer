/**
 * reclassifyUiEase.test.ts
 *
 * The Edit classes controls, driven through a small recording DOM with the
 * real LassoVolumeTool underneath:
 *   - the armed hint and the pill name the target class, and follow the select;
 *   - every assignable ASPRS class is offered, the scan's own classes first,
 *     with a swatch for the chosen one;
 *   - the target class is kept for the session instead of resetting to Ground;
 *   - "Keep drawing" leaves the lasso armed after a stroke;
 *   - "Only change" limits the edit to one source class;
 *   - Undo says what the step moved.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { makeFakeClassList } from './helpers/fakeClassList';

type Handler = (e?: unknown) => void;

class FakeEl {
  className = '';
  title = '';
  type = '';
  value = '';
  checked = false;
  disabled = false;
  parentElement: FakeEl | null = null;
  readonly children: FakeEl[] = [];
  readonly style: Record<string, string> = {};
  readonly attrs: Record<string, string> = {};
  private _text = '';
  private readonly _listeners: Record<string, Handler[]> = {};
  readonly classList = makeFakeClassList();
  readonly tagName: string;
  constructor(tagName: string) { this.tagName = tagName; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  removeAttribute(k: string): void { delete this.attrs[k]; }
  set textContent(v: string) { this._text = v; this.children.length = 0; }
  get textContent(): string {
    return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(' ');
  }
  append(...kids: FakeEl[]): void {
    for (const k of kids) {
      if (k.parentElement) k.remove();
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
    for (const c of [...this.children]) c.remove();
    this.append(...kids);
  }
  remove(): void {
    if (!this.parentElement) return;
    const i = this.parentElement.children.indexOf(this);
    if (i >= 0) this.parentElement.children.splice(i, 1);
    this.parentElement = null;
  }
  addEventListener(type: string, handler: Handler): void { (this._listeners[type] ??= []).push(handler); }
  removeEventListener(type: string, handler: Handler): void {
    const list = this._listeners[type];
    if (list) { const i = list.indexOf(handler); if (i >= 0) list.splice(i, 1); }
  }
  fire(type: string, e?: unknown): void { for (const h of [...(this._listeners[type] ?? [])]) h(e); }
  setPointerCapture(): void { /* no-op */ }
  hasPointerCapture(): boolean { return false; }
  releasePointerCapture(): void { /* no-op */ }
  getBoundingClientRect() { return { left: 0, top: 0, width: 500, height: 500, right: 500, bottom: 500 }; }
  click(): void { this.fire('click'); }
  byTestId(id: string): FakeEl | undefined {
    if (this.attrs['data-testid'] === id) return this;
    for (const c of this.children) { const hit = c.byTestId(id); if (hit) return hit; }
    return undefined;
  }
  all(tag: string, out: FakeEl[] = []): FakeEl[] {
    if (this.tagName === tag) out.push(this);
    for (const c of this.children) c.all(tag, out);
    return out;
  }
}

beforeAll(() => {
  const documentElement = new FakeEl('html');
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    documentElement,
  };
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = () => ({ getPropertyValue: () => '' });
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener() { /* no-op */ },
    removeEventListener() { /* no-op */ },
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement ??= class {};
  g.HTMLAnchorElement ??= class {};
});

interface Call { lasso: unknown; cls: number; from: number | undefined }

async function makeUi(present?: number[], opts: { classless?: boolean; auto?: boolean; pointFormat?: number } = {}) {
  const { createReclassifyUi } = await import('../src/ui/reclassifyUi');
  const canvas = new FakeEl('canvas');
  const stage = new FakeEl('div');
  stage.append(canvas);
  const calls: Call[] = [];
  const toasts: string[] = [];
  const viewer = {
    reclassifyLasso: (_id: string, lasso: unknown, cls: number, from?: number) => {
      calls.push({ lasso, cls, from });
      return { changedCount: 3, pointCount: 10, selectedCount: 3, hiddenByFilters: 0 };
    },
    colorModeOf: () => 'classification',
    canUndoClassification: () => true,
    canRedoClassification: () => false,
    getCloud: () => (opts.classless ? { classificationProvenance: 'none' } : { classification: new Uint8Array(10), classificationProvenance: 'source' }),
    handEditedSinceWholeScan: () => false,
    undoClassification: () => ({ points: 3 }),
  };
  const ui = createReclassifyUi({
    canvas: canvas as unknown as HTMLCanvasElement,
    getViewer: () => viewer as never,
    getActiveId: () => 'scan-1',
    onToast: (m) => toasts.push(m),
    ...(present ? { presentClasses: () => present } : {}),
    ...(opts.auto ? { onAutoClassify: async () => undefined } : {}),
    pointFormat: () => opts.pointFormat,
  });
  const root = ui.element as unknown as FakeEl;
  const draw = (): void => {
    const svg = stage.children.find((c) => c.tagName === 'svg');
    if (!svg) throw new Error('lasso not armed');
    const ev = (x: number, y: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: y, preventDefault() { /* no-op */ } });
    svg.fire('pointerdown', ev(10, 10));
    svg.fire('pointermove', ev(100, 10));
    svg.fire('pointermove', ev(100, 100));
    svg.fire('pointermove', ev(10, 100));
    svg.fire('pointerup', ev(10, 100));
  };
  return { ui, root, calls, toasts, draw, select: root.byTestId('reclass-class')!, armBtn: root.byTestId('reclass-arm')! };
}

describe('a scan with no classes', () => {
  it('turns the hand-edit controls off and says to run Auto-classify scan first', async () => {
    const { ui, root, select, armBtn, calls } = await makeUi(undefined, { classless: true, auto: true });
    expect(armBtn.disabled).toBe(true);
    expect(select.disabled).toBe(true);
    expect(root.byTestId('reclass-from')!.disabled).toBe(true);
    const need = root.byTestId('reclass-needs-classes')!;
    expect(need.classList.contains('olv-hidden')).toBe(false);
    expect(need.textContent).toBe('Hand edits need classes. Run Auto-classify scan first.');
    armBtn.click();
    expect(armBtn.attrs['aria-pressed']).toBe('false');
    expect(calls).toHaveLength(0);
    ui.dispose();
  });

  it('does not name a button the panel does not show', async () => {
    const { ui, root } = await makeUi(undefined, { classless: true });
    expect(root.byTestId('reclass-needs-classes')!.textContent).toBe('Hand edits need classes, and this scan has none.');
    ui.dispose();
  });

  it('keeps the controls on for a classified scan', async () => {
    const { ui, root, armBtn } = await makeUi();
    expect(armBtn.disabled).toBe(false);
    expect(root.byTestId('reclass-needs-classes')!.classList.contains('olv-hidden')).toBe(true);
    ui.dispose();
  });
});

describe('the target class is named while drawing', () => {
  it('names the class in the hint and the pill, and follows the select', async () => {
    const { ui, root, select, armBtn } = await makeUi();
    armBtn.click();
    const hint = root.byTestId('reclass-armed-hint')!;
    expect(hint.textContent).toBe('Draw around points to make them 2 · Ground. Points behind the visible surface change too. Esc stops.');
    expect(ui.pillLabel()).toBe('Reclassify to 2 · Ground: draw around points');
    select.value = '6';
    select.fire('change');
    expect(hint.textContent).toContain('make them 6 · Building');
    expect(ui.pillLabel()).toBe('Reclassify to 6 · Building: draw around points');
    ui.dispose();
  });
});

describe('class list', () => {
  it('offers the assignable ASPRS classes and leaves out created, reserved and overlap', async () => {
    const { ui, select } = await makeUi(undefined, { pointFormat: 6 });
    const codes = select.all('option').map((o) => o.value);
    for (const c of ['1', '2', '9', '10', '11', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22']) expect(codes).toContain(c);
    for (const c of ['0', '8', '12']) expect(codes).not.toContain(c);
    // The names are the ones the legend uses for this format.
    expect(select.all('option').find((o) => o.value === '7')!.textContent).toBe('7 · Low Point (Noise)');
    ui.dispose();
  });

  it('offers only the classes an older point format defines', async () => {
    const { ui, select } = await makeUi(undefined, { pointFormat: 3 });
    const codes = select.all('option').map((o) => o.value);
    expect(codes).toEqual(['1', '2', '3', '4', '5', '6', '7', '9']);
    ui.dispose();
  });

  it('offers the classes both tables agree on when the format is not known', async () => {
    const { ui, select } = await makeUi();
    const codes = select.all('option').map((o) => o.value);
    expect(codes).toEqual(['1', '2', '3', '4', '5', '6', '7', '9']);
    ui.dispose();
  });

  it('lists the classes in this scan first', async () => {
    const { ui, select } = await makeUi([18, 1], { pointFormat: 6 });
    const groups = select.all('optgroup');
    expect(groups[0].attrs.label).toBe('In this scan');
    expect(groups[0].all('option').map((o) => o.value)).toEqual(['1', '18']);
    expect(groups[1].all('option').map((o) => o.value)).not.toContain('18');
    ui.dispose();
  });

  it('shows a swatch for the chosen class', async () => {
    const { ui, root, select } = await makeUi();
    const swatch = root.byTestId('reclass-swatch')!;
    const before = swatch.style.background;
    expect(before).toMatch(/^rgb\(/);
    select.value = '9';
    select.fire('change');
    expect(swatch.style.background).not.toBe(before);
    ui.dispose();
  });

  it('keeps the chosen class for the session when the panel is built again', async () => {
    const first = await makeUi(undefined, { pointFormat: 6 });
    first.select.value = '18';
    first.select.fire('change');
    first.ui.dispose();
    const second = await makeUi(undefined, { pointFormat: 6 });
    expect(second.select.value).toBe('18');
    second.select.value = '2';
    second.select.fire('change');
    second.ui.dispose();
  });
});

describe('keep drawing', () => {
  it('disarms after a stroke by default on a desktop', async () => {
    const { ui, draw, armBtn, calls } = await makeUi();
    armBtn.click();
    draw();
    expect(calls).toHaveLength(1);
    expect(armBtn.attrs['aria-pressed']).toBe('false');
    ui.dispose();
  });

  it('stays armed after a stroke when Keep drawing is on', async () => {
    const { ui, root, draw, armBtn, calls } = await makeUi();
    const keep = root.byTestId('reclass-keep')!;
    keep.checked = true;
    armBtn.click();
    draw();
    draw();
    expect(calls).toHaveLength(2);
    expect(armBtn.attrs['aria-pressed']).toBe('true');
    expect(ui.armed()).toBe(true);
    ui.dispose();
  });
});

describe('only change', () => {
  it('passes no source class by default', async () => {
    const { ui, draw, armBtn, calls } = await makeUi();
    armBtn.click();
    draw();
    expect(calls[0].from).toBeUndefined();
    ui.dispose();
  });

  it('passes the chosen source class to the edit', async () => {
    const { ui, root, draw, armBtn, calls } = await makeUi();
    const from = root.byTestId('reclass-from')!;
    expect(from.all('option')[0].textContent).toBe('Any class');
    from.value = '1';
    from.fire('change');
    armBtn.click();
    draw();
    expect(calls[0].from).toBe(1);
    ui.dispose();
  });
});

describe('undo in the panel', () => {
  it('says how many points came back', async () => {
    const { ui, root, toasts } = await makeUi();
    root.byTestId('reclass-undo')!.click();
    expect(toasts.at(-1)).toBe('Undid: 3 points back to their earlier classes.');
    ui.dispose();
  });
});
