/**
 * reportSeriesDialog.ts: choose findings and zone summaries, put them in
 * order, and see every page before one PDF is saved.
 *
 * The preview shows the file that Export PDF writes. Any change makes the pages
 * again, and a build of the earlier choice is stopped. Positions and dates are
 * left out until they are ticked.
 */
import type { ReportSeriesMade } from '../render/measure/mapSheetSeriesPdf';
import type { SheetSize } from '../render/measure/mapSheetPdf';
import type { SheetBackground } from '../export/sheetKit/tokens';
import { SERIES_MAX_ITEMS, type SeriesPlan, type SeriesScalePolicy } from '../terrain/contour/mapSheetSeriesPlan';
import { el, focusIfLost, politeStatus } from './dom';
import { exportLanguageControl } from './exportLanguageControl';
import { BACKGROUND_HINT, BACKGROUND_OPTIONS, mapPreparedBy, mapSheetPaper, SHEET_OPTIONS, sheetStyle } from './mapSheetFields';
import type { ModalHandle } from './Modal';
import { openSheetPreviewDialog, pendingLine } from './sheetPreview';

export interface SeriesDialogItem {
  readonly id: string;
  readonly title: string;
  readonly kind: 'finding' | 'zone';
  /** The pages the item can have, the first one chosen at the start. */
  readonly displays: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  /** Why the item cannot be chosen, or null. */
  readonly unavailable: string | null;
  readonly note: boolean;
  readonly position: boolean;
  readonly attachments: number;
}

export interface SeriesChoices {
  readonly title: string;
  readonly preparedBy: string;
  readonly sheet: SheetSize;
  readonly orientation: 'portrait' | 'landscape';
  readonly style: 'light' | 'dark';
  readonly background: SheetBackground;
  readonly policy: SeriesScalePolicy;
  readonly notes: boolean;
  readonly coordinates: boolean;
  readonly dates: boolean;
  readonly methodPage: boolean;
  /** The chosen items, in page order. */
  readonly items: ReadonlyArray<{ readonly id: string; readonly display: string }>;
}

export interface SeriesBuildHooks {
  readonly signal: AbortSignal;
  readonly onPlan: (plan: SeriesPlan) => void;
  readonly onPage: (done: number, total: number) => void;
}

export interface ReportSeriesDialogDeps {
  readonly scanLabel: string;
  readonly items: readonly SeriesDialogItem[];
  /** Lines under the introduction: what is left out of the list, and why. */
  readonly notes: readonly string[];
  /** Why the terrain page cannot be added, or null. */
  readonly methodPage: string | null;
  readonly build: (choices: SeriesChoices, hooks: SeriesBuildHooks) => Promise<ReportSeriesMade>;
  /** Write the file, unless the scan it describes is not the open one. */
  readonly save: (bytes: Uint8Array, title: string) => { readonly name: string } | { readonly refused: string };
  /** Calls `changed` with the reason once the pages describe something that is not open. Returns how to stop watching. */
  readonly onScanChange: (changed: (why: string) => void) => () => void;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const mib = (bytes: number): string => `${Math.ceil(bytes / 1048576).toLocaleString('en-US')} MiB`;
const DEFAULT_TITLE = 'Report series';
/** Digits, with thousands set off as any language writes them, after an optional "1:". */
const DENOMINATOR = /^\s*(?:1\s*:\s*)?(\d+|\d{1,3}(?:[\s,.']\d{3})+)\s*$/;
const STOPPED = 'Stopped. Press Make pages to go on.';

function select<T extends string>(label: string, options: ReadonlyArray<{ readonly value: T; readonly label: string }>, value: T): HTMLSelectElement {
  const s = el('select', { className: 'olv-modal-input', ariaLabel: label, title: label });
  for (const o of options) {
    const option = el('option', { text: o.label });
    option.value = o.value;
    s.append(option);
  }
  s.value = value;
  return s;
}

const field = (label: string, control: HTMLElement, hint = ''): HTMLElement => el('label', { className: 'olv-modal-field' }, [
  el('span', { className: 'olv-modal-label', text: label }), control, ...(hint ? [el('span', { className: 'olv-modal-hint', text: hint })] : []),
]);

/** A box with its label, and the reason it cannot be ticked. */
function check(label: string, checked: boolean, hint: string, why: string | null = null): { readonly box: HTMLInputElement; readonly row: HTMLElement } {
  const box = el('input', { type: 'checkbox' });
  box.checked = checked && why === null;
  box.disabled = why !== null;
  return { box, row: el('label', { className: 'olv-series-check' }, [box, el('span', {}, [label, el('span', { className: 'olv-modal-hint', text: why ?? hint })])]) };
}

export function openReportSeriesDialog(d: ReportSeriesDialogDeps): ModalHandle {
  // ── the items ──────────────────────────────────────────────────────────
  const count = politeStatus(el('p', { className: 'olv-series-count' }));
  /** Says where an item went when it was moved. */
  const moved = politeStatus(el('p', { className: 'olv-series-moved' }));
  const list = el('ol', { className: 'olv-series-items', ariaLabel: 'Items, in page order' });
  let free = SERIES_MAX_ITEMS;
  const rows = d.items.map((item) => {
    const box = el('input', { type: 'checkbox', ariaLabel: item.title || 'Untitled finding' });
    box.checked = item.unavailable === null && free-- > 0;
    const display = select(`Page of ${item.title}`, item.displays, item.displays[0]?.value ?? '');
    const up = el('button', { type: 'button', className: 'olv-series-move', text: '↑', title: 'Move this item earlier' });
    const down = el('button', { type: 'button', className: 'olv-series-move', text: '↓', title: 'Move this item later' });
    const why = el('span', { className: 'olv-modal-hint', text: item.unavailable ?? '' });
    const node = el('li', { className: 'olv-series-item' }, [
      el('label', { className: 'olv-series-name' }, [box, el('span', { text: item.title || 'Untitled finding' })]),
      el('span', { className: 'olv-series-moves' }, [up, down]),
      ...(item.displays.length > 1 ? [display] : []),
      why,
    ]);
    return { item, box, display, up, down, why, node };
  });
  type Row = (typeof rows)[number];
  const all = el('button', { type: 'button', className: 'olv-modal-btn olv-modal-cancel', text: 'Choose all', tip: `Choose the first ${SERIES_MAX_ITEMS} items that can have a page` });
  const none = el('button', { type: 'button', className: 'olv-modal-btn olv-modal-cancel', text: 'Choose none', tip: 'Clear every item' });

  // ── the pages ──────────────────────────────────────────────────────────
  const title = el('input', { className: 'olv-modal-input', type: 'text' });
  title.value = DEFAULT_TITLE;
  title.maxLength = 160;
  const prepared = el('input', { className: 'olv-modal-input', type: 'text' });
  prepared.value = mapPreparedBy().shown;
  prepared.maxLength = 120;
  const paper = mapSheetPaper();
  const sheet = select('Paper', SHEET_OPTIONS, paper.sheet);
  const orientation = select('Orientation', [{ value: 'landscape', label: 'Landscape' }, { value: 'portrait', label: 'Portrait' }], paper.orientation === 'portrait' ? 'portrait' : 'landscape');
  const style = select('Style', [{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark (for screens)' }], sheetStyle() === 'dark' ? 'dark' : 'light');
  const background = select('Background', BACKGROUND_OPTIONS, paper.background);
  const scale = select('Map scale', [
    { value: 'each', label: 'Each map as large as it fits' }, { value: 'common', label: 'One scale for every map' }, { value: 'fixed', label: 'A set scale' },
  ], 'each');
  const ratio = el('input', { className: 'olv-modal-input', type: 'text', ariaLabel: 'Set scale, the number after 1:' });
  ratio.inputMode = 'numeric';
  ratio.value = '500';
  const ratioField = field('Scale 1:', ratio, 'A map that does not fit at this scale is printed at a smaller one, and its page says so.');
  const scaleNote = politeStatus(el('p', { className: 'olv-series-scale-note' }));
  const revise = el('button', { type: 'button', className: 'olv-modal-btn olv-modal-cancel', title: 'Set the scale that fits every map' });
  revise.hidden = true;

  const has = (f: (i: SeriesDialogItem) => boolean): boolean => d.items.some(f);
  const notes = check('Notes', true, 'The free text of each finding. A long one continues in an annex.', has((i) => i.note) ? null : 'No finding here has a note.');
  const positions = check('Coordinates', false, 'The position of each finding, and the values beside the map grid.', has((i) => i.position || i.displays.some((x) => x.value === 'plan')) ? null : 'No finding here has a recorded position.');
  const dates = check('Dates', false, 'When each finding was made, last edited and observed.', has((i) => i.kind === 'finding') ? null : 'There is no finding here.');
  const method = check('Method and accuracy page', false, 'The terrain\'s data and accuracy figures as a last page.', d.methodPage);
  const included = el('p', { className: 'olv-series-included' });

  const status = politeStatus(el('p', { className: 'olv-series-status' }));
  const reason = politeStatus(el('p', { className: 'olv-series-reason' }));
  const pending = pendingLine();
  const save = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Export PDF', title: 'Save the PDF shown in the preview as a file' });
  const stop = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Stop', title: 'Stop making pages. No file is made.' });
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close this dialog. Nothing in the scene has changed.' });

  const section = (heading: string, parts: readonly Node[]): HTMLElement => el('section', { className: 'olv-series-section' }, [el('h3', { text: heading }), ...parts]);
  const settings = el('div', { className: 'olv-review-dialog olv-series-dialog' }, [
    el('p', { className: 'olv-review-dialog-note', text: `One PDF with a page for each item on ${d.scanLabel}. The scan, the view and your findings stay as they are.` }),
    ...d.notes.map((text) => el('p', { className: 'olv-review-dialog-note', text })),
    section('Items', [count, el('div', { className: 'olv-series-choose' }, [all, none]), list, moved]),
    section('Pages', [
      field('Title', title), field('Prepared by', prepared), field('Paper', sheet), field('Orientation', orientation), field('Style', style),
      field('Background', background, BACKGROUND_HINT), exportLanguageControl('Every page follows this language. Titles and notes are printed as they were written.'),
      field('Map scale', scale, 'A map is never cropped to keep a scale. Views in perspective have no scale.'), ratioField, scaleNote, revise,
    ]),
    section('What the pages include', [notes.row, positions.row, dates.row, method.row, included]),
  ]);

  // ── state ──────────────────────────────────────────────────────────────
  let plan: SeriesPlan | null = null;
  let running: AbortController | null = null;
  /** Set when the scan or terrain the pages describe is not the open one. */
  let gone: string | null = null;
  let stopped = false;
  /** The current choice is waiting for its pages. */
  let waiting = true;

  const chosen = (): Row[] => rows.filter((r) => r.box.checked);
  const policy = (): SeriesScalePolicy => {
    if (scale.value === 'fixed') return { kind: 'fixed', denominator: Number(DENOMINATOR.exec(ratio.value)?.[1]!.replace(/\D/g, '') ?? Number.NaN) };
    return { kind: scale.value === 'common' ? 'common' : 'each' };
  };
  const choices = (): SeriesChoices => ({
    title: title.value.trim(), preparedBy: prepared.value.trim(), sheet: sheet.value as SheetSize, orientation: orientation.value as 'portrait' | 'landscape',
    style: style.value as 'light' | 'dark', background: background.value as SheetBackground, policy: policy(),
    notes: notes.box.checked, coordinates: positions.box.checked, dates: dates.box.checked, methodPage: method.box.checked,
    items: chosen().map((r) => ({ id: r.item.id, display: r.display.value })),
  });

  const sync = (): void => {
    const picked = chosen();
    count.textContent = `${picked.length} of ${plural(rows.length, 'item')} chosen. One PDF holds up to ${SERIES_MAX_ITEMS}.`;
    rows.forEach((r, i) => {
      const full = !r.box.checked && picked.length >= SERIES_MAX_ITEMS;
      r.box.disabled = gone !== null || r.item.unavailable !== null || full;
      r.why.textContent = r.item.unavailable ?? (full ? `${SERIES_MAX_ITEMS} items are chosen. Clear one to choose this one.` : '');
      r.display.disabled = gone !== null || !r.box.checked;
      r.display.title = r.box.checked ? 'What the page of this item shows' : 'Choose the item first.';
      for (const [button, edge, where] of [[r.up, i === 0, 'earlier'], [r.down, i === rows.length - 1, 'later']] as const) {
        button.disabled = gone !== null || edge;
        const text = edge ? `${r.item.title} is already ${where === 'earlier' ? 'first' : 'last'}` : `Move ${r.item.title} ${where}`;
        button.setAttribute('aria-label', text);
        button.title = text;
      }
    });
    ratioField.hidden = scale.value !== 'fixed';
    background.disabled = style.value !== 'light';
    background.title = background.disabled ? 'The Dark style has its own background.' : '';
    const outside = picked.reduce((n, r) => n + r.item.attachments, 0);
    included.textContent = [
      `Every page states its title, scan, method and what was read${prepared.value.trim() ? ', and who prepared it' : ''}.`,
      positions.box.checked ? 'Coordinates are printed.' : 'Coordinates are left out. A map or a picture can still show where a place is.',
      ...(notes.box.disabled || notes.box.checked ? [] : ['Notes are left out.']),
      ...(dates.box.checked ? [] : ['The dates of the findings are left out.']),
      ...(outside > 0 ? [`${plural(outside, 'attached file')} ${outside === 1 ? 'is' : 'are'} not printed.`] : []),
    ].join(' ');
    const current = preview?.current() ?? null;
    const why = gone ?? (picked.length === 0 ? 'Choose at least one item.' : current ? null : running ? 'The pages are being made.' : 'There are no pages of the current choice yet.');
    save.disabled = why !== null;
    save.title = why ?? 'Save the PDF shown in the preview as a file';
    const making = running !== null || waiting;
    stop.textContent = making ? 'Stop' : 'Make pages';
    stop.disabled = gone !== null || (making ? running === null : current !== null);
    stop.title = gone ?? (running ? 'Stop making pages. No file is made.' : making ? 'No pages are being made yet.' : current ? 'The preview shows the pages of the current choice.' : 'Make the pages of the current choice');
  };

  const sayPlan = (): void => {
    const { exceptions = [], revisedDenominator = null } = plan ?? {};
    const scales = [...new Set((plan?.items ?? []).flatMap((i) => (i.denominator === null ? [] : [i.denominator])))].sort((a, b) => a - b);
    const oneTo = (n: number): string => `1:${n.toLocaleString('en-US')}`;
    scaleNote.textContent = exceptions.length > 0
      ? `Not at the set scale: ${exceptions.map((e) => `${e.title} at ${oneTo(e.denominator)}`).join('; ')}.`
      : scales.length > 0 ? `Maps are at ${scales.map(oneTo).join(', ')}.` : '';
    revise.hidden = exceptions.length === 0 || revisedDenominator === null;
    if (revisedDenominator !== null) revise.textContent = `Use ${oneTo(revisedDenominator)} for every map`;
  };

  const summary = (p: SeriesPlan): string => {
    const annexes = p.pages.filter((x) => x.kind === 'annex').length;
    return `${plural(p.pages.length, 'page')} for ${plural(p.items.length, 'item')}${annexes > 0 ? `, ${annexes} of them annex` : ''}, about ${mib(p.estimatedBytes)} of memory to make.`;
  };

  // ── the preview ────────────────────────────────────────────────────────
  let preview: ReturnType<typeof openSheetPreviewDialog>['preview'] | null = null;
  let unwatch: () => void = () => {};
  const build = async (): Promise<{ bytes: Uint8Array; notes: readonly string[] } | string> => {
    if (gone) return gone;
    const mine = new AbortController();
    running = mine;
    stopped = false;
    plan = null;
    sayPlan();
    sync();
    const current = (): boolean => running === mine && !mine.signal.aborted;
    try {
      const made = await d.build(choices(), {
        signal: mine.signal,
        onPlan: (p) => { if (current()) { plan = p; sayPlan(); status.textContent = `Making ${summary(p)}`; } },
        onPage: (done, total) => { if (current()) status.textContent = `Page ${done} of ${total} is made.`; },
      });
      if (made.state !== 'ready') {
        if (running === mine) status.textContent = '';
        return stopped ? STOPPED : made.detail;
      }
      if (current()) { plan = made.plan; sayPlan(); status.textContent = summary(made.plan); }
      return { bytes: made.bytes, notes: made.notes };
    } catch (e) {
      if (running === mine) status.textContent = '';
      return `The pages could not be made: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      if (running === mine) running = null;
      sync();
    }
  };
  const abort = (): void => { running?.abort(); running = null; };

  const opened = openSheetPreviewDialog({
    title: 'Report series',
    settings, name: 'Report series', build,
    footer: el('div', { className: 'olv-series-footer' }, [status, reason, pending.element, el('div', { className: 'olv-modal-actions' }, [close, stop, save])]),
    onEdit: () => { abort(); stopped = false; status.textContent = ''; },
    onChange: sync,
    onReason: (why) => { reason.textContent = why ?? ''; sync(); },
    onPending: (note) => { waiting = note !== null; pending.say(note); sync(); },
    onClose: () => { abort(); unwatch(); },
  });
  preview = opened.preview;
  const { handle } = opened;

  // ── controls ───────────────────────────────────────────────────────────
  const place = (): void => { list.replaceChildren(...rows.map((r) => r.node)); };
  const move = (r: Row, by: -1 | 1): void => {
    const i = rows.indexOf(r);
    const j = i + by;
    if (j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j]!, rows[i]!];
    place();
    sync();
    const pressed = by < 0 ? r.up : r.down;
    (pressed.disabled ? (by < 0 ? r.down : r.up) : pressed).focus();
    moved.textContent = `${r.item.title} is number ${j + 1} of ${rows.length}.`;
    preview!.changed();
  };
  for (const r of rows) {
    r.up.addEventListener('click', () => move(r, -1));
    r.down.addEventListener('click', () => move(r, 1));
  }
  const choose = (want: boolean): void => {
    let room = SERIES_MAX_ITEMS;
    for (const r of rows) r.box.checked = want && r.item.unavailable === null && room-- > 0;
    sync();
    preview!.changed();
  };
  all.addEventListener('click', () => choose(true));
  none.addEventListener('click', () => choose(false));
  revise.addEventListener('click', () => {
    if (!plan?.revisedDenominator) return;
    ratio.value = String(plan.revisedDenominator);
    revise.hidden = true;
    ratio.focus();
    preview!.changed();
  });
  for (const ev of ['input', 'change']) settings.addEventListener(ev, sync);
  stop.addEventListener('click', () => {
    if (running) { stopped = true; abort(); status.textContent = ''; sync(); return; }
    preview!.changed();
    sync();
  });
  save.addEventListener('click', () => {
    const file = preview!.current();
    if (!file || !plan) return;
    const done = d.save(file.bytes, title.value.trim() || DEFAULT_TITLE);
    status.textContent = 'refused' in done ? done.refused : `Saved ${done.name}, ${plural(plan.pages.length, 'page')}.`;
  });
  close.addEventListener('click', () => handle.close());

  unwatch = d.onScanChange((why) => {
    if (gone) return;
    gone = why;
    abort();
    unwatch();
    for (const f of settings.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button')) f.disabled = true;
    preview!.changed();
    status.textContent = '';
    sync();
    focusIfLost(close);
  });
  place();
  sync();
  return handle;
}
