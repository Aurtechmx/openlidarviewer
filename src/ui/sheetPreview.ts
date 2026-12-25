/**
 * sheetPreview.ts: an export dialog's settings beside a page of the PDF they
 * make, and the rule that Export saves the PDF shown.
 *
 * Each change to a setting builds the sheet again after a short pause and
 * shows it. The dialog's Export saves the bytes on screen, so the file a
 * client receives is the one the user reviewed; while the page on screen is
 * not of the current settings, `current()` is null and Export waits, with a
 * short note beside it unless a reason is shown there.
 *
 * On a desktop the settings and the page sit side by side. On a phone they
 * are two tabs, Settings and Preview, over one form, so nothing typed is lost
 * by switching. The renderer (pdf.js) loads only when a dialog opens.
 */
import { loadPdfPreviewPane } from '../lazyChunks';
import { el } from './dom';
import { openModal, type ModalHandle } from './Modal';
import type { PdfPreviewPane } from './pdfPreview/pdfPreviewPane';

/** Ids for each dialog's tabs and panels. */
let nextId = 0;

/** A built sheet: its bytes, and what it shortened to fit. */
export interface SheetBuild {
  readonly bytes: Uint8Array;
  /** One sentence for each typed field the sheet shortened, such as "Title is shortened to fit: “…”". */
  readonly notes: readonly string[];
}

interface SheetPreviewOptions {
  /**
   * The dialog's settings form. A field marked `data-sp-ignore`, such as a
   * Remember box, is not a setting of the sheet: changing it builds nothing.
   */
  readonly settings: HTMLElement;
  /** What the sheet is, for the pane's accessible name: "Profile sheet". */
  readonly name: string;
  /**
   * Build the sheet from the settings as they are now. A string is a reason
   * the settings cannot make a sheet yet, for the user to fix; it is shown in
   * place of the page.
   */
  readonly build: () => Promise<SheetBuild | string>;
  /** Called when `current()` changes, so the dialog can enable or disable Export. */
  readonly onChange?: () => void;
  /** Called at each change to a setting, before the next build, so a long build of the old settings can be stopped. */
  readonly onEdit?: () => void;
  /**
   * Called with the reason no page can be shown (a setting to fix, or a build
   * that failed), and with null once a page is shown. The dialog says it beside
   * Export, where the Settings tab of a phone also shows it.
   */
  readonly onReason?: (reason: string | null) => void;
  /**
   * Called with a short note while Export waits for a page of the current
   * settings, and with null once the page is shown or a reason is. The dialog
   * says it beside Export (`pendingLine`), so a phone's Settings tab says why
   * Export is greyed out. A reason always wins: no note is said beside one.
   */
  readonly onPending?: (note: string | null) => void;
  /** The words for a build that threw. A refusal's own message is used by default. */
  readonly explain?: (e: unknown) => string;
  /** Pause after the last change before building, ms. */
  readonly delayMs?: number;
}

export interface SheetPreview {
  /** The settings and the preview, to use as the dialog's body. */
  readonly element: HTMLElement;
  /**
   * A setting changed that the form does not show (a logo, a removed row): the
   * page on screen is out of date until the next build shows. Typing and
   * choosing in the form are watched without it.
   */
  changed(): void;
  /** The sheet on screen when it is of the current settings, else null. */
  current(): SheetBuild | null;
  /** Show the Preview tab on a phone; a no-op beside the settings on a desktop. */
  showPreview(): void;
  dispose(): void;
}

/**
 * Open an export dialog whose body is its settings beside the preview. The
 * preview is disposed when the dialog closes.
 */
export function openSheetPreviewDialog(o: SheetPreviewOptions & {
  readonly title: string;
  readonly footer: HTMLElement;
  readonly returnFocusTo?: HTMLElement | null;
  readonly onClose?: () => void;
}): { readonly handle: ModalHandle; readonly preview: SheetPreview } {
  const preview = createSheetPreview(o);
  const handle = openModal({
    title: o.title, body: preview.element, footer: o.footer, returnFocusTo: o.returnFocusTo ?? null,
    onClose: () => { preview.dispose(); o.onClose?.(); },
  });
  handle.element.classList.add('olv-sp-modal');
  return { handle, preview };
}

/** Two builds of a sheet are the same file. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The pause after typing before the sheet is built again, ms. */
const PREVIEW_DELAY_MS = 600;

/** Beside Export while the first page is made, and while a change is. */
const PREPARING = 'Preparing the page…';
const UPDATING = 'Updating the page…';

/** The line beside Export for `onPending`: a quiet status line, empty when Export is not waiting. */
export function pendingLine(): { readonly element: HTMLElement; readonly say: (note: string | null) => void } {
  const element = el('p', { className: 'olv-sp-pending' });
  element.setAttribute('role', 'status');
  return { element, say: (note) => { element.textContent = note ?? ''; } };
}

const NO_RENDERER = 'The preview could not load. Export still saves the sheet with these settings.';
const NOT_DRAWN = 'This page could not be drawn here. Export still saves the sheet with these settings.';

export function createSheetPreview(o: SheetPreviewOptions): SheetPreview {
  // ── layout: two tabs on a phone, two columns on a desktop ─────────────────
  const tabSettings = el('button', { className: 'olv-sp-tab', text: 'Settings', tip: 'Show the sheet settings' }) as HTMLButtonElement;
  const tabPreview = el('button', { className: 'olv-sp-tab', text: 'Preview', tip: 'Show the page as Export saves it' }) as HTMLButtonElement;
  tabSettings.type = tabPreview.type = 'button';
  const tabs = el('div', { className: 'olv-sp-tabs' }, [tabSettings, tabPreview]);
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Settings or preview');
  const notes = el('ul', { className: 'olv-sp-notes' });
  notes.hidden = true;
  const paneSlot = el('div', { className: 'olv-sp-pane' });
  const loading = el('p', { className: 'olv-sp-loading', text: 'Preparing the preview…' });
  paneSlot.append(loading);
  const settings = el('div', { className: 'olv-sp-settings' }, [o.settings]);
  const preview = el('div', { className: 'olv-sp-preview' }, [notes, paneSlot]);
  const element = el('div', { className: 'olv-sp' }, [tabs, settings, preview]);
  const id = `olv-sp-${++nextId}`;
  for (const [tab, panel, key] of [[tabSettings, settings, 'settings'], [tabPreview, preview, 'preview']] as const) {
    tab.id = `${id}-${key}-tab`;
    panel.id = `${id}-${key}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
  }
  const select = (key: 'settings' | 'preview'): void => {
    element.dataset.tab = key;
    tabSettings.setAttribute('aria-selected', String(key === 'settings'));
    tabPreview.setAttribute('aria-selected', String(key === 'preview'));
    tabSettings.tabIndex = key === 'settings' ? 0 : -1;
    tabPreview.tabIndex = key === 'preview' ? 0 : -1;
  };
  select('settings');
  tabSettings.addEventListener('click', () => select('settings'));
  tabPreview.addEventListener('click', () => select('preview'));
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const to = element.dataset.tab === 'settings' ? 'preview' : 'settings';
    select(to);
    (to === 'settings' ? tabSettings : tabPreview).focus();
  });

  // ── the pane, loaded with the renderer ─────────────────────────────────
  let pane: PdfPreviewPane | null = null;
  let paneFailed = false;
  let disposed = false;
  // Never rejects: a renderer that fails to load or to start leaves Export
  // saving the sheet built from the settings, unseen, and says so.
  const paneReady = loadPdfPreviewPane().then((m) => {
    if (disposed) return;
    const made = m.createPdfPreviewPane({
      name: o.name,
      // A page made while the Preview tab was hidden, drawn once it is shown,
      // or a page turned to, could not be drawn: no page stands under "This is
      // the file Export saves.", and Export still saves the sheet built.
      onDrawFailed: (e) => {
        if (disposed) return;
        // eslint-disable-next-line no-console
        console.error('OpenLiDARViewer: sheet preview could not be drawn.', e);
        made.fail(NOT_DRAWN);
        made.say('');
        sayReason(NOT_DRAWN);
      },
    });
    paneSlot.replaceChildren(made.element);
    pane = made;
  }).catch(() => {
    paneFailed = true;
    loading.textContent = NO_RENDERER;
  });

  // ── builds ─────────────────────────────────────────────────────────────
  let shown: SheetBuild | null = null;
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const set = (b: SheetBuild | null): void => {
    if (shown === b) return;
    shown = b;
    o.onChange?.();
  };
  const sayNotes = (list: readonly string[]): void => {
    notes.replaceChildren(...list.map((t) => el('li', { text: t })));
    notes.hidden = list.length === 0;
  };

  // ── the line beside Export: a reason, else a note while Export waits ──────
  let reason: string | null = null;
  let waiting = true, edited = false;
  let noted: string | null = null;
  const note = (): void => {
    if (disposed) return;
    const now = waiting && reason === null ? (edited ? UPDATING : PREPARING) : null;
    if (now === noted) return;
    noted = now;
    o.onPending?.(now);
  };
  const sayReason = (why: string | null): void => {
    reason = why;
    o.onReason?.(why);
    note();
  };
  /** The current settings' page is done: on screen, refused, or built unseen. */
  const finish = (b: SheetBuild | null): void => {
    waiting = false;
    set(b);
    note();
  };

  // One build at a time: a change made while a page is being built waits for
  // it, then the newest settings are built once.
  let building = false;
  let again = false;
  async function build(): Promise<void> {
    if (building) { again = true; return; }
    building = true;
    try {
      await buildOnce();
    } finally {
      building = false;
      // A change armed a newer timer meanwhile: that timer builds it.
      if (again && !disposed && timer === null) { again = false; void build(); } else again = false;
    }
  }

  async function buildOnce(): Promise<void> {
    // The settings this page is made from. Read here, not when the dialog is
    // made: the dialog fills its fields after that.
    seen = formValues();
    const mine = ++turn;
    pane?.say('Updating the preview…');
    note();
    let made: SheetBuild | string;
    try {
      made = await o.build();
    } catch (e) {
      if (mine !== turn || disposed) return;
      // eslint-disable-next-line no-console
      console.error('OpenLiDARViewer: sheet preview could not be made.', e);
      // A refusal names what to change; anything else is a failure to say plainly.
      if (o.explain) made = o.explain(e);
      else made = e instanceof Error && (e.name.endsWith('Refusal') || e.name === 'TerrainRefusalError')
        ? e.message
        : 'The sheet could not be made with these settings, so there is nothing to export.';
    }
    if (mine !== turn || disposed) return;
    await paneReady;
    if (mine !== turn || disposed) return;
    if (typeof made === 'string') {
      sayNotes([]);
      if (pane) { pane.fail(made); pane.say(''); } else loading.textContent = made;
      finish(null);
      sayReason(made);
      return;
    }
    sayNotes(made.notes);
    if (!pane) {
      // No renderer: Export saves the sheet built from these settings, unseen.
      if (paneFailed) { sayReason(NO_RENDERER); finish(made); }
      return;
    }
    sayReason(null);
    try {
      await pane.show(made.bytes);
    } catch (e) {
      if (mine !== turn || disposed) return;
      // eslint-disable-next-line no-console
      console.error('OpenLiDARViewer: sheet preview could not be drawn.', e);
      // The sheet was built: Export saves it unseen, and says so beside Export.
      pane.fail(NOT_DRAWN);
      pane.say('');
      sayReason(NOT_DRAWN);
      finish(made);
      return;
    }
    if (mine !== turn || disposed) return;
    pane.say('This is the file Export saves.');
    finish(made);
  }

  function changed(): void {
    if (disposed) return;
    turn++;
    waiting = edited = true;
    o.onEdit?.();
    set(null);
    pane?.say('Updating the preview…');
    note();
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void build(); }, o.delayMs ?? PREVIEW_DELAY_MS);
  }

  // Typing and choosing in the form. A field's change event when focus leaves
  // it repeats an edit already seen; only a field whose value differs from the
  // last one seen rebuilds, so pressing Export straight after typing is not
  // lost. A field the dialog adds after it opens (the language picker loads
  // late) shows a setting already in force: it is not a change until it is
  // edited itself.
  type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const formValues = (): Map<Field, string> | null => {
    const all = [...o.settings.querySelectorAll<Field>('input, select, textarea')];
    // A form whose fields cannot be read counts every event as a change.
    if (all.length === 0) return null;
    return new Map(all.filter((f) => f.dataset.spIgnore === undefined).map((f) => [f, f.type === 'checkbox' || f.type === 'radio' ? String((f as HTMLInputElement).checked) : f.value]));
  };
  let seen = formValues();
  const watch = (e: Event): void => {
    const now = formValues();
    const was = seen;
    seen = now;
    if (now === null || was === null) { changed(); return; }
    for (const [f, value] of now) {
      const before = was.get(f);
      if (before === undefined ? f === e.target : before !== value) { changed(); return; }
    }
  };
  for (const ev of ['input', 'change'] as const) o.settings.addEventListener(ev, watch);

  // The first page, as soon as the dialog opens.
  timer = setTimeout(() => { timer = null; void build(); }, 0);

  return {
    element,
    changed,
    current: () => shown,
    showPreview: () => select('preview'),
    dispose() {
      disposed = true;
      turn++;
      if (timer) clearTimeout(timer);
      for (const ev of ['input', 'change'] as const) o.settings.removeEventListener(ev, watch);
      pane?.dispose();
    },
  };
}
