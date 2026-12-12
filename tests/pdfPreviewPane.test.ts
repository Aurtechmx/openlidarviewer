/**
 * pdfPreviewPane.test.ts: the export preview's page. A renderer that cannot
 * start fails the page instead of leaving it waiting forever; every page opens
 * on one worker that closing a page leaves running; a page is done only once
 * the newest draw is on screen, and the last drawn page stays until then; the
 * zoom readout follows the pane's size; a worker that stops after a page is
 * shown is replaced once, and the owner is told if that fails too. A portrait
 * or landscape page fits the pane whole, a phone's narrow pane included.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

interface Render { readonly canvas: unknown; resolve(): void; reject(e: Error): void; cancelled: boolean }

const pdf = vi.hoisted(() => {
  const state = {
    hang: false,
    workers: [] as Array<{ port: unknown; destroyed: boolean }>,
    opened: [] as Array<{ worker: unknown }>,
    renders: [] as Render[],
    /** Pages that take 22 ms to arrive from the worker. */
    slow: new Set<number>(),
    /** The page's size, points. */
    size: [600, 400] as [number, number],
  };
  return state;
});

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => {
  class PDFWorker {
    port: unknown;
    destroyed = false;
    constructor(o: { port: unknown }) { this.port = o.port; pdf.workers.push(this); }
    static create(o: { port: unknown }): PDFWorker { return new PDFWorker(o); }
    destroy(): void { this.destroyed = true; }
  }
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({ width: pdf.size[0] * scale, height: pdf.size[1] * scale }),
    render: (p: { canvas: unknown }) => {
      let ok!: () => void, no!: (e: Error) => void;
      const promise = new Promise<void>((res, rej) => { ok = res; no = rej; });
      const r: Render = { canvas: p.canvas, resolve: () => ok(), reject: (e) => no(e), cancelled: false };
      pdf.renders.push(r);
      return {
        promise,
        cancel: () => {
          r.cancelled = true;
          no(Object.assign(new Error('cancelled'), { name: 'RenderingCancelledException' }));
        },
      };
    },
  };
  return {
    GlobalWorkerOptions: {},
    PDFWorker,
    getDocument: (src: { worker?: unknown }) => {
      pdf.opened.push({ worker: src.worker });
      const loadingTask = { destroy: vi.fn(async () => {}) };
      // Each page marks the canvas it is drawn on with its number. A page asked
      // of a stopped worker never arrives, as in pdf.js.
      const getPage = async (n: number) => {
        if ((src.worker as { destroyed?: boolean } | undefined)?.destroyed) await new Promise(() => {});
        if (pdf.slow.has(n)) await new Promise((r) => setTimeout(r, 22));
        return { ...page, render: (p: { canvas: unknown }) => { (p.canvas as { drawnPage?: number }).drawnPage = n; return page.render(p); } };
      };
      const doc = { numPages: 2, getPage, loadingTask };
      return { promise: pdf.hang ? new Promise(() => {}) : Promise.resolve(doc), destroy: loadingTask.destroy };
    },
  };
});

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

/** An element with the layout numbers the pane reads. */
class BoxEl extends FakeEl {
  clientWidth = 800;
  clientHeight = 600;
  scrollLeft = 0;
  scrollTop = 0;
  offsetLeft = 0;
  offsetTop = 0;
  width = 0;
  height = 0;
  override readonly style = { display: '' } as { display: string } & Record<string, string>;
}

class FakeWorker {
  static all: FakeWorker[] = [];
  terminated = false;
  private readonly on = new Map<string, Array<(e: unknown) => void>>();
  constructor() { FakeWorker.all.push(this); }
  addEventListener(t: string, f: (e: unknown) => void): void { this.on.set(t, [...(this.on.get(t) ?? []), f]); }
  removeEventListener(t: string, f: (e: unknown) => void): void { this.on.set(t, (this.on.get(t) ?? []).filter((g) => g !== f)); }
  postMessage(): void {}
  terminate(): void { this.terminated = true; }
  fire(t: string): void { for (const f of this.on.get(t) ?? []) f({ type: t }); }
}

let frames: Array<() => void> = [];
let observers: Array<() => void> = [];
const flushFrames = (): void => { const now = frames; frames = []; for (const f of now) f(); };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function settle(): Promise<void> { for (let i = 0; i < 10; i++) await tick(1); }
/** 'drawn', 'failed', or still 'pending' after a short wait. */
function outcome(p: Promise<void>): Promise<string> {
  return Promise.race([p.then(() => 'drawn', () => 'failed'), tick(30).then(() => 'pending')]);
}

beforeAll(() => {
  installLiveFakeDom();
  const g = globalThis as unknown as Record<string, unknown>;
  (g.document as { createElement: (t: string) => FakeEl }).createElement = (t: string) => new BoxEl(t);
  g.Worker = FakeWorker;
  g.window = { devicePixelRatio: 1 };
  g.requestAnimationFrame = (f: () => void) => { frames.push(f); return frames.length; };
  g.cancelAnimationFrame = () => {};
  g.ResizeObserver = class { constructor(f: () => void) { observers.push(f); } observe(): void {} disconnect(): void {} };
});

beforeEach(() => {
  pdf.hang = false;
  pdf.renders.length = 0;
  pdf.slow.clear();
  pdf.size = [600, 400];
  frames = [];
});

async function makePane(opts: { onDrawFailed?: (e: unknown) => void } = {}) {
  const { createPdfPreviewPane } = await import('../src/ui/pdfPreview/pdfPreviewPane');
  observers = [];
  const pane = createPdfPreviewPane({ name: 'Test sheet', ...opts });
  const root = pane.element as unknown as FakeEl;
  const view = root.find((e) => e.hasClass('olv-pdfp-view')) as BoxEl;
  const sizer = root.find((e) => e.hasClass('olv-pdfp-sizer')) as BoxEl;
  const resized = observers.at(-1)!;
  const zoomSay = root.find((e) => e.hasClass('olv-pdfp-zoom'))!;
  const status = root.find((e) => e.hasClass('olv-pdfp-status'))!;
  const button = (label: string) => root.find((e) => e.tagName === 'button' && e.attrs['aria-label'] === label)!;
  return { pane, root, view, sizer, resized, zoomSay, status, button };
}

const view = (root: FakeEl): FakeEl => root.find((e) => e.hasClass('olv-pdfp-view'))!;

/** Let the pending draw finish, then any later one. */
async function drawAll(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await settle();
    flushFrames();
    for (const r of pdf.renders) if (!r.cancelled) r.resolve();
  }
  await settle();
}

describe('createPdfPreviewPane', () => {
  it('fails the page when its renderer cannot start, and starts a new one for the next page', async () => {
    const { pane } = await makePane();
    pdf.hang = true;
    const first = pane.show(new Uint8Array([1]));
    await settle();
    FakeWorker.all.at(-1)!.fire('error');
    expect(await outcome(first)).toBe('failed');
    expect(FakeWorker.all.at(-1)!.terminated).toBe(true);

    const before = FakeWorker.all.length;
    pdf.hang = false;
    const second = pane.show(new Uint8Array([2]));
    await drawAll();
    expect(await outcome(second)).toBe('drawn');
    expect(FakeWorker.all.length).toBe(before + 1);
    pane.dispose();
  });

  it('opens every page on one worker, which closing a page leaves running', async () => {
    const a = await makePane();
    const b = await makePane();
    pdf.opened.length = 0;
    const sa = a.pane.show(new Uint8Array([1]));
    const sb = b.pane.show(new Uint8Array([2]));
    await drawAll();
    await sa; await sb;
    a.pane.dispose();
    const again = b.pane.show(new Uint8Array([3]));
    await drawAll();
    await again;
    expect(pdf.opened.length).toBe(3);
    const worker = pdf.opened[0]!.worker;
    expect(worker).toBeTruthy();
    expect(pdf.opened.every((o) => o.worker === worker)).toBe(true);
    expect((worker as { destroyed: boolean }).destroyed).toBe(false);
    b.pane.dispose();
  });

  it('is done only once the newest draw is on screen', async () => {
    const { pane, view } = await makePane();
    const shown = pane.show(new Uint8Array([1]));
    await settle();
    expect(pdf.renders.length).toBe(1);
    // A scroll queues a newer draw, which cancels the first.
    view.fire('scroll');
    flushFrames();
    await settle();
    expect(pdf.renders[0]!.cancelled).toBe(true);
    expect(pdf.renders.length).toBe(2);
    expect(await outcome(shown)).toBe('pending');
    pdf.renders[1]!.resolve();
    expect(await outcome(shown)).toBe('drawn');
    pane.dispose();
  });

  it('keeps the last drawn page on screen until the next one is drawn', async () => {
    const { pane, sizer, button } = await makePane();
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    const onScreen = sizer.children[0];
    expect(onScreen).toBe(pdf.renders[0]!.canvas);
    button('Zoom in').fire('click');
    flushFrames();
    await settle();
    const next = pdf.renders.at(-1)!;
    expect(next.canvas).not.toBe(onScreen);
    expect(sizer.children[0]).toBe(onScreen);
    next.resolve();
    await settle();
    expect(sizer.children[0]).toBe(next.canvas);
    expect(sizer.children.length).toBe(1);
    pane.dispose();
  });

  it('reads the zoom against the pane once it is shown, after a page made while hidden', async () => {
    const { pane, view, resized, zoomSay, status } = await makePane();
    view.clientWidth = 0;
    view.clientHeight = 0;
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    expect(await outcome(shown)).toBe('drawn');
    pane.say('This is the file Export saves.');
    // The Preview tab opens: the page is drawn at the pane's size.
    view.clientWidth = 800;
    view.clientHeight = 600;
    resized();
    flushFrames();
    await settle();
    expect(status.textContent).toBe('Drawing the page…');
    await drawAll();
    // The whole 600 × 400 pt page in 776 × 576 px: 1.293 px per pt, 97 % of print size.
    expect(zoomSay.textContent).toBe('97%');
    expect(status.textContent).toBe('This is the file Export saves.');
    pane.dispose();
  });
  it('shows the page turned to last when an earlier page arrives after it', async () => {
    const { pane, root, view, sizer, button } = await makePane();
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    // Page 2 arrives late; page 1 is turned back to before it does.
    pdf.slow.add(2);
    button('Next page').fire('click');
    view.fire('keydown', { key: 'PageUp', preventDefault() {} });
    await drawAll();
    expect(root.find((e) => e.hasClass('olv-pdfp-page'))!.textContent).toBe('Page 1 of 2');
    expect((sizer.children[0] as unknown as { drawnPage: number }).drawnPage).toBe(1);
    pane.dispose();
  });

  it('a page made while hidden that cannot be drawn once shown leaves no page on screen, and the owner is told', async () => {
    const failures: unknown[] = [];
    const { pane, view, sizer, resized, status } = await makePane({ onDrawFailed: (e) => failures.push(e) });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Sheet 1 is drawn on screen.
    const first = pane.show(new Uint8Array([1]));
    await drawAll();
    await first;
    const sheet1 = sizer.children[0] as BoxEl;
    expect(sheet1.width).toBeGreaterThan(1);
    // The Settings tab is in front: sheet 2 is made while the pane is hidden.
    view.clientWidth = 0;
    view.clientHeight = 0;
    const second = pane.show(new Uint8Array([2]));
    expect(await outcome(second)).toBe('drawn');
    pane.say('This is the file Export saves.');
    // The Preview tab opens, and sheet 2's page cannot be drawn.
    const before = pdf.renders.length;
    view.clientWidth = 800;
    view.clientHeight = 600;
    resized();
    flushFrames();
    await settle();
    expect(pdf.renders.length).toBe(before + 1);
    pdf.renders.at(-1)!.reject(new Error('bad page'));
    await settle();
    expect(failures).toHaveLength(1);
    // Sheet 1 no longer stands under the line that says it is the file.
    expect(sizer.children[0]).toBe(sheet1);
    expect([sheet1.width, sheet1.height]).toEqual([1, 1]);
    expect(status.textContent).not.toBe('Drawing the page…');
    pane.dispose();
  });

  it('a page on screen that cannot be drawn again stays, and the owner is not told', async () => {
    const failures: unknown[] = [];
    const { pane, sizer, button } = await makePane({ onDrawFailed: (e) => failures.push(e) });
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    const onScreen = sizer.children[0] as BoxEl;
    const width = onScreen.width;
    button('Zoom in').fire('click');
    flushFrames();
    await settle();
    pdf.renders.at(-1)!.reject(new Error('bad page'));
    await settle();
    expect(failures).toHaveLength(0);
    expect(sizer.children[0]).toBe(onScreen);
    expect(onScreen.width).toBe(width);
    pane.dispose();
  });

  it('a page that cannot be drawn while show() waits on it rejects show(), and the owner is not told twice', async () => {
    const failures: unknown[] = [];
    const { pane } = await makePane({ onDrawFailed: (e) => failures.push(e) });
    const shown = pane.show(new Uint8Array([1]));
    await settle();
    pdf.renders.at(-1)!.reject(new Error('bad page'));
    expect(await outcome(shown)).toBe('failed');
    expect(failures).toHaveLength(0);
    pane.dispose();
  });

  it('keeps no pixels on the spare canvas between draws, and frees both canvases once disposed', async () => {
    const { pane, sizer, button } = await makePane();
    const spare = sizer.children[0] as BoxEl;
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    const first = sizer.children[0] as BoxEl;
    expect(first).not.toBe(spare);
    button('Zoom in').fire('click');
    await drawAll();
    // The zoomed page is drawn on the spare and swapped in; the page it replaced holds 1 px.
    expect(sizer.children[0]).toBe(spare);
    expect([first.width, first.height]).toEqual([1, 1]);
    expect(spare.width).toBeGreaterThan(1);
    pane.dispose();
    expect([spare.width, spare.height, first.width, first.height]).toEqual([0, 0, 0, 0]);
  });

  it('starts with a 1 px canvas, so nothing that was never drawn reads as a page', async () => {
    const { sizer } = await makePane();
    const c = sizer.children[0] as BoxEl;
    expect([c.width, c.height]).toEqual([1, 1]);
  });

  it('a page turned to after the worker stops opens the sheet again on a new worker and draws that page', async () => {
    const failures: unknown[] = [];
    const { pane, root, sizer, status, button } = await makePane({ onDrawFailed: (e) => failures.push(e) });
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    pane.say('This is the file Export saves.');
    const workers = FakeWorker.all.length;
    const opened = pdf.opened.length;
    FakeWorker.all.at(-1)!.fire('error');
    button('Next page').fire('click');
    await drawAll();
    expect(root.find((e) => e.hasClass('olv-pdfp-page'))!.textContent).toBe('Page 2 of 2');
    expect((sizer.children[0] as unknown as { drawnPage: number }).drawnPage).toBe(2);
    expect(FakeWorker.all.length).toBe(workers + 1);
    expect(pdf.opened.length).toBe(opened + 1);
    expect((pdf.opened.at(-1)!.worker as { destroyed: boolean }).destroyed).toBe(false);
    expect(status.textContent).toBe('This is the file Export saves.');
    expect(failures).toHaveLength(0);
    pane.dispose();
  });

  it('a zoom after the worker stops opens the sheet again on a new worker and draws the page', async () => {
    const failures: unknown[] = [];
    const { pane, sizer, button } = await makePane({ onDrawFailed: (e) => failures.push(e) });
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    const opened = pdf.opened.length;
    FakeWorker.all.at(-1)!.fire('error');
    button('Zoom in').fire('click');
    await drawAll();
    expect(pdf.opened.length).toBe(opened + 1);
    expect((sizer.children[0] as BoxEl).width).toBeGreaterThan(1);
    expect(failures).toHaveLength(0);
    pane.dispose();
  });

  it('when the new worker stops too, the page turned to is not drawn and the owner is told once', async () => {
    const failures: unknown[] = [];
    const { pane, button } = await makePane({ onDrawFailed: (e) => failures.push(e) });
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    FakeWorker.all.at(-1)!.fire('error');
    pdf.hang = true;
    const workers = FakeWorker.all.length;
    button('Next page').fire('click');
    await settle();
    expect(FakeWorker.all.length).toBe(workers + 1);
    FakeWorker.all.at(-1)!.fire('error');
    await drawAll();
    expect(failures).toHaveLength(1);
    // Only one new worker: the sheet is opened again once.
    expect(FakeWorker.all.length).toBe(workers + 1);
    pane.dispose();
  });

  it('marks the page drawn and counts each draw once it is on screen', async () => {
    const { pane, root, button } = await makePane();
    const shown = pane.show(new Uint8Array([1]));
    await settle();
    expect(root.dataset.drawnPage).toBeUndefined();
    await drawAll();
    await shown;
    expect([root.dataset.drawnPage, root.dataset.drawCount]).toEqual(['1', '1']);
    button('Next page').fire('click');
    await drawAll();
    expect([root.dataset.drawnPage, root.dataset.drawCount]).toEqual(['2', '2']);
    // Back to page 1: the label and the count move only once that page is drawn.
    view(root).fire('keydown', { key: 'PageUp', preventDefault() {} });
    await settle();
    expect(root.dataset.drawCount).toBe('2');
    await drawAll();
    expect([root.dataset.drawnPage, root.dataset.drawCount]).toEqual(['1', '3']);
    button('Zoom in').fire('click');
    await drawAll();
    expect([root.dataset.drawnPage, root.dataset.drawCount]).toEqual(['1', '4']);
    pane.dispose();
  });

  it('a worker that stops while a later page is asked for opens the sheet again and draws that page', async () => {
    const failures: unknown[] = [];
    const { pane, root, sizer, button } = await makePane({ onDrawFailed: (e) => failures.push(e) });
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    const workers = FakeWorker.all.length;
    pdf.slow.add(2);
    button('Next page').fire('click');
    await tick(1);
    FakeWorker.all.at(-1)!.fire('error');
    await tick(30);
    await drawAll();
    expect(FakeWorker.all.length).toBe(workers + 1);
    expect((sizer.children[0] as unknown as { drawnPage: number }).drawnPage).toBe(2);
    expect(root.dataset.drawnPage).toBe('2');
    expect(failures).toHaveLength(0);
    pane.dispose();
  });

  it('a worker that stops while a later page is on screen opens the sheet again for the next turn', async () => {
    const failures: unknown[] = [];
    const { pane, root, sizer, button } = await makePane({ onDrawFailed: (e) => failures.push(e) });
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    button('Next page').fire('click');
    await drawAll();
    expect(root.dataset.drawnPage).toBe('2');
    const workers = FakeWorker.all.length;
    FakeWorker.all.at(-1)!.fire('error');
    button('Previous page').fire('click');
    await drawAll();
    expect(FakeWorker.all.length).toBe(workers + 1);
    expect(root.find((e) => e.hasClass('olv-pdfp-page'))!.textContent).toBe('Page 1 of 2');
    expect((sizer.children[0] as unknown as { drawnPage: number }).drawnPage).toBe(1);
    expect(root.dataset.drawnPage).toBe('1');
    expect(failures).toHaveLength(0);
    pane.dispose();
  });

  it('reads the zoom against the pane and says it is drawing as soon as the pane is shown, before the draw', async () => {
    const { pane, view, resized, zoomSay, status } = await makePane();
    view.clientWidth = 0;
    view.clientHeight = 0;
    const shown = pane.show(new Uint8Array([1]));
    await drawAll();
    await shown;
    pane.say('This is the file Export saves.');
    view.clientWidth = 800;
    view.clientHeight = 600;
    resized();
    // No frame has run yet.
    expect(zoomSay.textContent).toBe('97%');
    expect(status.textContent).toBe('Drawing the page…');
    await drawAll();
    expect(status.textContent).toBe('This is the file Export saves.');
    pane.dispose();
  });

  for (const [name, w, h] of [['desktop', 800, 600], ['phone', 343, 520]] as const) {
    for (const size of [[612, 792], [792, 612], [842, 1191], [1191, 842]] as const) {
      it(`fits a ${size[0]} × ${size[1]} pt page whole in a ${name} pane`, async () => {
        pdf.size = [size[0], size[1]];
        const { pane, view, sizer } = await makePane();
        view.clientWidth = w;
        view.clientHeight = h;
        const shown = pane.show(new Uint8Array([1]));
        await drawAll();
        expect(await outcome(shown)).toBe('drawn');
        const sw = parseFloat(sizer.style.width!), sh = parseFloat(sizer.style.height!);
        expect(sw).toBeLessThanOrEqual(w);
        expect(sh).toBeLessThanOrEqual(h);
        // Whole, and as large as the tighter side allows.
        expect(Math.max(sw / w, sh / h)).toBeGreaterThan(0.9);
        expect(sw / sh).toBeCloseTo(size[0] / size[1], 1);
        pane.dispose();
      });
    }
  }
});
