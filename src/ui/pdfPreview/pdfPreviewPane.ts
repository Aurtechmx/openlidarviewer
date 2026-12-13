/**
 * pdfPreviewPane.ts: a page of an export's own PDF, drawn by pdf.js, with page
 * and zoom controls. Loaded only when an export dialog opens
 * (`loadPdfPreviewPane` in lazyChunks.ts).
 *
 * The pane draws the PDF bytes the dialog will save, so what the user reviews
 * is the file. Only the part of the page in view is drawn, at the screen's
 * pixel density: a page zoomed far in is never one canvas larger than a phone
 * can hold.
 */
// The legacy build, not build/pdf.mjs: the modern build calls newer built-ins
// such as Map.prototype.getOrInsertComputed and Math.sumPrecise without a
// check, and the legacy build carries polyfills for them, so the preview
// also works in browsers that do not have them yet.
import { getDocument, PDFWorker, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { el } from '../dom';

interface PdfPreviewPaneOptions {
  /** What the sheet is, for the pane's accessible name: "Profile sheet". */
  readonly name: string;
  /**
   * A page not yet on screen could not be drawn, and no show() waits on it to
   * say so: a page shown while the pane was hidden, drawn once the pane is
   * shown, a page turned to, or a sheet whose worker stopped and that could
   * not be opened again on a new one. The pane is left with no page on screen.
   */
  readonly onDrawFailed?: (e: unknown) => void;
}

export interface PdfPreviewPane {
  readonly element: HTMLElement;
  /**
   * Show these bytes, keeping the page and zoom shown before. Resolves once
   * the page is drawn; while the pane is hidden, once the page is ready to
   * draw, and it is drawn when the pane is shown (a failure then goes to
   * `onDrawFailed`). Rejects when the page cannot be opened or drawn.
   */
  show(bytes: Uint8Array): Promise<void>;
  /** A line under the page, such as "Updating the preview…". */
  say(text: string): void;
  /** Replace the page with a reason it cannot be shown. */
  fail(text: string): void;
  dispose(): void;
}

/** Zoom steps, as multiples of the whole page fitted in the pane. */
const STEPS = [1, 1.5, 2, 3, 4, 6, 8] as const;
/** Screen pixels per CSS pixel drawn: above 2 costs memory and shows nothing more. */
const MAX_DPR = 2;
/** Space round the fitted page, CSS px. */
const PAD = 12;

/** `p`, or the worker's failure if it stops first: pdf.js would wait on it forever. */
function untilStopped<T>(p: Promise<T>, worker: Shared | null): Promise<T> {
  return worker ? Promise.race([p, worker.failed]) : p;
}

/** The worker every preview in the session opens its pages on. */
interface Shared {
  readonly pdf: PDFWorker;
  /** Rejects if the worker cannot start or stops: pdf.js would wait for it forever. */
  readonly failed: Promise<never>;
}
/** The worker a sheet was opened on stopped: nothing more of that sheet arrives. */
class WorkerStopped extends Error {
  override readonly name = 'WorkerStopped';
}
let shared: Shared | null = null;
function ensureWorker(): Shared {
  if (shared) return shared;
  const worker = new Worker(new URL('./pdfPreviewWorker.ts', import.meta.url), { type: 'module' });
  // Each page is given this worker, so closing a page never closes it.
  const pdf = PDFWorker.create({ port: worker });
  let stop!: (e: Error) => void;
  const failed = new Promise<never>((_, reject) => { stop = reject; });
  failed.catch(() => { /* each page waiting on it reports it */ });
  const mine: Shared = { pdf, failed };
  worker.addEventListener('error', () => {
    // Drop it, so the next page starts a new one.
    if (shared === mine) shared = null;
    pdf.destroy();
    worker.terminate();
    stop(new WorkerStopped('The PDF renderer stopped.'));
  });
  shared = mine;
  return mine;
}

function button(label: string, text: string): HTMLButtonElement {
  const b = el('button', { className: 'olv-pdfp-btn', type: 'button', text, ariaLabel: label, tip: label }) as HTMLButtonElement;
  return b;
}

export function createPdfPreviewPane(o: PdfPreviewPaneOptions): PdfPreviewPane {
  const prev = button('Previous page', '‹');
  const next = button('Next page', '›');
  const pageSay = el('span', { className: 'olv-pdfp-page' });
  const out = button('Zoom out', '−');
  const zoomSay = el('span', { className: 'olv-pdfp-zoom' });
  const inn = button('Zoom in', '+');
  const fit = button('Fit the page to the pane', 'Fit');
  const bar = el('div', { className: 'olv-pdfp-bar' }, [prev, pageSay, next, el('span', { className: 'olv-pdfp-gap' }), out, zoomSay, inn, fit]);
  // Two canvases: the page on screen, and a spare the next draw goes into. A
  // draw is swapped in only once it is done, so the last page stays on screen.
  const makeCanvas = (): HTMLCanvasElement => {
    const c = document.createElement('canvas');
    c.className = 'olv-pdfp-canvas';
    c.setAttribute('role', 'img');
    // One pixel until a page is drawn on it, not the browser's blank 300 x 150.
    c.width = c.height = 1;
    return c;
  };
  let front = makeCanvas();
  let back = makeCanvas();
  const sizer = el('div', { className: 'olv-pdfp-sizer' }, [front]);
  const view = el('div', { className: 'olv-pdfp-view' }, [sizer]);
  view.tabIndex = 0;
  view.setAttribute('aria-label', `${o.name} preview. Arrow keys move the page; plus and minus zoom.`);
  const message = el('p', { className: 'olv-pdfp-message' });
  message.hidden = true;
  const status = el('p', { className: 'olv-pdfp-status' });
  status.setAttribute('role', 'status');
  const element = el('div', { className: 'olv-pdfp' }, [bar, view, message, status]);
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', `${o.name} preview`);
  /** Draws swapped onto the screen, written with the page number to `data-draw-count` and `data-drawn-page`. */
  let swaps = 0;

  let doc: PDFDocumentProxy | null = null;
  /** The worker the sheet shown was opened on, and its bytes, to open it again if that worker stops. */
  let docWorker: Shared | null = null;
  let docBytes: Uint8Array | null = null;
  /** The page to draw, its number, and which sheet and page it is, as `opened:pageNo`. */
  let page: PDFPageProxy | null = null;
  let pageNo = 1;
  let pageKey = '';
  /** The page the newest page turn asked for; the buttons count from it. */
  let want = 1;
  /** Page turns started, and the newest one: a page that arrives after a newer turn is dropped. */
  let pageTurns = 0;
  let going: Promise<void> = Promise.resolve();
  let step = 0;
  let task: RenderTask | null = null;
  let frame = 0;
  let disposed = false;
  /** The newest show(); an older one that finishes later is dropped. */
  let turn = 0;
  /** A show() waits on its page: a draw that fails is reported by its rejection. */
  let waitedOn = false;
  /** Sheets opened so far, so a new sheet's page counts as not yet drawn. */
  let opened = 0;
  /** The page the canvas on screen shows, as `opened:pageNo`. */
  let onScreen = '';
  /** The status line the dialog asked for; "Drawing the page…" stands in while a page not yet on screen is drawn. */
  let said = '';
  let drawingNew = false;
  /** Draws started, and the newest one: a draw a newer one replaced is done when that one is. */
  let draws = 0;
  let latest: Promise<void> = Promise.resolve();

  /** The whole page in the pane: its width and its height both fit. */
  const fitScale = (): number => {
    if (!page) return 1;
    const base = page.getViewport({ scale: 1 });
    return Math.max(0.05, Math.min((view.clientWidth - 2 * PAD) / base.width, (view.clientHeight - 2 * PAD) / base.height));
  };
  const scale = (): number => fitScale() * STEPS[step]!;

  function sayControls(): void {
    const n = doc?.numPages ?? 0;
    pageSay.textContent = n > 0 ? `Page ${pageNo} of ${n}` : '';
    prev.disabled = !doc || want <= 1;
    next.disabled = !doc || want >= n;
    out.disabled = !doc || step === 0;
    inn.disabled = !doc || step === STEPS.length - 1;
    fit.disabled = !doc || step === 0;
    // The size against the printed page: a PDF point is 4/3 of a CSS pixel at 100 %.
    zoomSay.textContent = doc && page ? `${Math.round((scale() / (4 / 3)) * 100)}%` : '';
    zoomSay.title = 'Size against the printed page';
    for (const c of [front, back]) c.setAttribute('aria-label', n > 0 ? `${o.name}, page ${pageNo} of ${n}` : o.name);
  }

  function sayStatus(): void {
    status.textContent = drawingNew ? 'Drawing the page…' : said;
  }

  /** Size the page box, then draw the part of it in view. */
  function draw(): Promise<void> {
    const p = drawOnce();
    latest = p;
    return p;
  }

  async function drawOnce(): Promise<void> {
    if (!page || disposed) return;
    // The zoom readout follows the pane's size, which a resize changes.
    sayControls();
    const s = scale();
    const base = page.getViewport({ scale: 1 });
    const w = base.width * s, h = base.height * s;
    sizer.style.width = `${Math.round(w)}px`;
    sizer.style.height = `${Math.round(h)}px`;
    // A hidden pane (a phone's Settings tab) shows nothing; showing it resizes it, and that draws.
    if (view.clientWidth <= 0 || view.clientHeight <= 0) return;
    const left = Math.max(0, view.scrollLeft - sizer.offsetLeft);
    const top = Math.max(0, view.scrollTop - sizer.offsetTop);
    const vw = Math.max(1, Math.min(w - left, view.clientWidth));
    const vh = Math.max(1, Math.min(h - top, view.clientHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const key = pageKey;
    const no = pageNo;
    if (key !== onScreen) { drawingNew = true; sayStatus(); }
    const n = ++draws;
    task?.cancel();
    const mine = page;
    const c = back;
    c.style.left = `${left}px`;
    c.style.top = `${top}px`;
    c.style.width = `${vw}px`;
    c.style.height = `${vh}px`;
    c.width = Math.max(1, Math.round(vw * dpr));
    c.height = Math.max(1, Math.round(vh * dpr));
    const t = mine.render({
      canvas: c,
      viewport: mine.getViewport({ scale: s * dpr }),
      transform: [1, 0, 0, 1, -left * dpr, -top * dpr],
      background: 'rgb(255,255,255)',
    });
    task = t;
    let failed = false, error: unknown = null;
    try {
      await untilStopped(t.promise, docWorker);
    } catch (e) {
      if (e instanceof WorkerStopped && !waitedOn) {
        t.cancel();
        if (n !== draws) { await latest; return; }
        return reopen(e);
      }
      if (!(e instanceof Error && e.name === 'RenderingCancelledException')) {
        failed = true;
        error = e;
      } else {
        // A newer draw cancelled this one: this one is done when that one is.
        if (n !== draws) await latest;
        return;
      }
    } finally {
      if (task === t) task = null;
    }
    if (failed) {
      lost(c, key, error);
      throw error;
    }
    // A newer draw began on this canvas after this one finished: it swaps it in.
    if (n !== draws) { await latest; return; }
    if (disposed) return;
    back = front;
    front = c;
    sizer.replaceChildren(front);
    // The spare is drawn over before it is shown again, so it holds no pixels meanwhile.
    back.width = back.height = 1;
    onScreen = key;
    element.dataset.drawnPage = String(no);
    element.dataset.drawCount = String(++swaps);
    drawingNew = false;
    sayStatus();
  }

  /**
   * A draw that failed. A page already on screen stays there. A page not yet
   * on screen leaves none, since the canvas shows another page, and the owner
   * is told unless a show() waiting on the page reports it.
   */
  function lost(c: HTMLCanvasElement, key: string, e: unknown): void {
    c.width = c.height = 1;
    drawingNew = false;
    const elsewhere = key !== onScreen && !disposed;
    if (elsewhere) {
      front.width = front.height = 1;
      onScreen = '';
      delete element.dataset.drawnPage;
    }
    sayStatus();
    if (elsewhere && !waitedOn) o.onDrawFailed?.(e);
  }

  function redraw(): void {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      void draw().catch(() => { /* the next show or scroll draws again */ });
    });
  }

  /** Turn to a page and draw it. Done when the newest turn's page is drawn. */
  function goTo(n: number): Promise<void> {
    const p = turnTo(n);
    going = p;
    return p;
  }

  async function turnTo(n: number): Promise<void> {
    const d = doc;
    if (!d) return;
    const mine = ++pageTurns;
    const no = Math.min(Math.max(1, n), d.numPages);
    want = no;
    sayControls();
    let p: PDFPageProxy;
    try {
      p = await untilStopped(d.getPage(no), docWorker);
    } catch (e) {
      if (!(e instanceof WorkerStopped) || waitedOn) throw e;
      if (mine !== pageTurns) return going;
      if (d !== doc || disposed) return;
      return reopen(e);
    }
    // Pages can arrive out of order: a newer turn's page is the one shown.
    if (mine !== pageTurns) return going;
    // A newer sheet, or a pane failed or closed meanwhile: this page is not shown.
    if (d !== doc || disposed) return;
    page = p;
    pageNo = no;
    pageKey = `${opened}:${pageNo}`;
    sayControls();
    view.scrollTop = 0;
    view.scrollLeft = 0;
    await draw();
  }

  /**
   * The worker the sheet shown was opened on stopped after its page was
   * shown. Open the same bytes once on a new worker, at the page wanted; if
   * that fails too, the owner is told the page could not be drawn.
   */
  let reopening: Promise<void> | null = null;
  function reopen(e: unknown): Promise<void> {
    if (reopening) return reopening;
    const bytes = docBytes;
    const mine = ++turn;
    // Like a show(): this reopening reports a page that cannot be drawn.
    waitedOn = true;
    const p = (bytes ? open(mine, bytes) : Promise.reject(e))
      .catch((err: unknown) => {
        if (mine !== turn || disposed) return;
        drawingNew = false;
        sayStatus();
        o.onDrawFailed?.(err);
      })
      .finally(() => {
        if (mine === turn) waitedOn = false;
        if (reopening === p) reopening = null;
      });
    reopening = p;
    return p;
  }

  /** A page turn from the buttons or keys. */
  const turnBy = (by: number): void => {
    void goTo(want + by).catch(() => { /* a page that cannot be drawn is reported by lost() */ });
  };

  /** Zoom to a step, keeping the point at the centre of the pane where it was. */
  function zoomTo(next: number): void {
    if (!page) return;
    const before = scale();
    const cx = (view.scrollLeft - sizer.offsetLeft + view.clientWidth / 2) / before;
    const cy = (view.scrollTop - sizer.offsetTop + view.clientHeight / 2) / before;
    step = Math.min(Math.max(0, next), STEPS.length - 1);
    const after = scale();
    const base = page.getViewport({ scale: 1 });
    sizer.style.width = `${Math.round(base.width * after)}px`;
    sizer.style.height = `${Math.round(base.height * after)}px`;
    view.scrollLeft = cx * after + sizer.offsetLeft - view.clientWidth / 2;
    view.scrollTop = cy * after + sizer.offsetTop - view.clientHeight / 2;
    sayControls();
    redraw();
  }

  prev.addEventListener('click', () => turnBy(-1));
  next.addEventListener('click', () => turnBy(1));
  out.addEventListener('click', () => zoomTo(step - 1));
  inn.addEventListener('click', () => zoomTo(step + 1));
  fit.addEventListener('click', () => zoomTo(0));
  view.addEventListener('scroll', redraw, { passive: true });
  view.addEventListener('keydown', (e) => {
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomTo(step + 1); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomTo(step - 1); }
    else if (e.key === 'PageDown') { e.preventDefault(); turnBy(1); }
    else if (e.key === 'PageUp') { e.preventDefault(); turnBy(-1); }
  });
  // A resize is seen before the browser paints: the readout and the status
  // change at once, and the page is drawn on the next frame.
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    sayControls();
    if (page && view.clientWidth > 0 && view.clientHeight > 0 && pageKey !== onScreen) { drawingNew = true; sayStatus(); }
    redraw();
  }) : null;
  resize?.observe(view);
  sayControls();

  /** Open these bytes as the sheet shown, and turn to the page shown before. */
  async function open(mine: number, bytes: Uint8Array): Promise<void> {
    message.hidden = true;
    view.hidden = false;
    const worker = ensureWorker();
    // pdf.js takes the buffer it is given, and the dialog keeps these bytes to save.
    const loading = getDocument({ data: bytes.slice(), worker: worker.pdf });
    const swap = async (): Promise<void> => {
      const loaded = await loading.promise;
      if (mine !== turn || disposed) { void loaded.loadingTask.destroy(); return; }
      const old = doc;
      doc = loaded;
      docWorker = worker;
      docBytes = bytes;
      opened++;
      // The old sheet's page is drawn on a scroll or resize until this one's replaces it.
      try {
        await goTo(Math.min(want, loaded.numPages));
      } finally {
        void old?.loadingTask.destroy();
      }
    };
    const opening = swap();
    opening.catch(() => { /* reported by the race below */ });
    try {
      await Promise.race([opening, worker.failed]);
    } catch (e) {
      void loading.destroy().catch(() => {});
      // A sheet that opened but could not draw its page leaves nothing usable.
      if (doc?.loadingTask === loading) {
        task?.cancel();
        doc = null;
        docWorker = null;
        docBytes = null;
        page = null;
        pageKey = '';
        delete element.dataset.drawnPage;
        sayControls();
      }
      throw e;
    }
  }

  return {
    element,
    async show(bytes) {
      const mine = ++turn;
      waitedOn = true;
      try {
        await open(mine, bytes);
      } finally {
        if (mine === turn) waitedOn = false;
      }
    },
    say(text) {
      said = text;
      sayStatus();
    },
    fail(text) {
      turn++;
      waitedOn = false;
      drawingNew = false;
      task?.cancel();
      void doc?.loadingTask.destroy();
      doc = null;
      docWorker = null;
      docBytes = null;
      page = null;
      pageKey = '';
      delete element.dataset.drawnPage;
      view.hidden = true;
      message.hidden = false;
      message.textContent = text;
      sayControls();
    },
    dispose() {
      disposed = true;
      turn++;
      waitedOn = false;
      task?.cancel();
      if (frame) cancelAnimationFrame(frame);
      resize?.disconnect();
      void doc?.loadingTask.destroy();
      doc = null;
      docWorker = null;
      docBytes = null;
      page = null;
      pageKey = '';
      // Free both canvases' pixels now, not when the closed dialog is collected.
      front.width = front.height = back.width = back.height = 0;
    },
  };
}
