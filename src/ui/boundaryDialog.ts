/**
 * boundaryDialog.ts: choose a boundary file, see where it falls on the scan and
 * what a run would read, then run it and read the figures of the cells inside.
 *
 * A file chosen here or dropped on this dialog never goes through the scan
 * opener, and a refused one changes nothing but the lines in this dialog. A file
 * dropped on the page round the dialog is opened as a scan, as on any page.
 */
import { el, focusIfLost, politeStatus } from './dom';
import { openModal, type ModalHandle } from './Modal';
import type { ZoneSummaryPayload } from '../terrain/export/zoneSummaryPayload';

type Box = readonly [number, number, number, number];

export interface BoundaryFigure {
  /** Open outline, the scan's extent and the margin, all in the scan's plan coordinates. */
  readonly ring: ReadonlyArray<readonly [number, number]>;
  readonly scan: Box;
  readonly margin: number;
}

/** What a run came to: the figures, or why there are none. */
export type BoundaryRunResult =
  | {
      readonly state: 'ready';
      readonly name: string;
      readonly summary: ZoneSummaryPayload;
      /** Lines that qualify the figures, a partial read first. */
      readonly notes: readonly string[];
      /** Each part of the scan that could not be read. */
      readonly problems: readonly string[];
    }
  | { readonly state: 'refused' | 'failed' | 'stale' | 'cancelled'; readonly message: string };

export interface BoundaryPreview {
  readonly name: string;
  readonly figure: BoundaryFigure;
  readonly facts: ReadonlyArray<readonly [label: string, value: string]>;
  /** Why this boundary cannot be run, or null. */
  readonly refusal: string | null;
  /** Why a run may be refused once the points are read, or null. */
  readonly caution?: string | null;
  /** Read and analyse. Settles once; aborting `signal` ends it as cancelled. */
  readonly run: (signal: AbortSignal, line: (text: string) => void) => Promise<BoundaryRunResult>;
}

export interface BoundaryDialogDeps {
  readonly scanLabel: string;
  readonly preview: (file: File) => Promise<BoundaryPreview | { readonly refusal: string }>;
  /** Call back once the scan the dialog was opened for is closed or replaced, or its coordinate system changes. Returns how to stop. */
  readonly onScanChange: (changed: () => void) => () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const fmt = (n: number): string => n.toLocaleString('en-US');

function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** How many times the boundary's width the drawing may span, so a small boundary on a wide scan stays visible. */
const MAX_VIEW = 8;

/** The drawing's box: the boundary with its margin and as much of the scan as fits. */
export function figureView({ ring, scan, margin }: BoundaryFigure): Box {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  [x0, y0, x1, y1] = [x0 - margin, y0 - margin, x1 + margin, y1 + margin];
  const reach = ((MAX_VIEW - 1) / 2) * Math.max(x1 - x0, y1 - y0);
  const box = [
    Math.min(x0, Math.max(scan[0], x0 - reach)), Math.min(y0, Math.max(scan[1], y0 - reach)),
    Math.max(x1, Math.min(scan[2], x1 + reach)), Math.max(y1, Math.min(scan[3], y1 + reach)),
  ] as const;
  const pad = 0.04 * Math.max(box[2] - box[0], box[3] - box[1]);
  return [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
}

function drawFigure(f: BoundaryFigure, name: string): HTMLElement {
  const [x0, y0, x1, y1] = figureView(f);
  // Shifted to small numbers and turned over, since SVG rows run down.
  const px = (x: number): number => x - x0;
  const py = (y: number): number => y1 - y;
  const points = f.ring.map(([x, y]) => `${px(x)},${py(y)}`).join(' ');
  const cut = f.scan[0] < x0 || f.scan[1] < y0 || f.scan[2] > x1 || f.scan[3] > y1;
  const image = svg('svg', {
    class: 'olv-boundary-figure', viewBox: `0 0 ${x1 - x0} ${y1 - y0}`, role: 'img',
    'aria-label': `Plan of ${name}, its margin and the scan's extent, north up`,
  });
  image.append(
    svg('rect', { class: 'olv-boundary-scan', x: px(f.scan[0]), y: py(f.scan[3]), width: f.scan[2] - f.scan[0], height: f.scan[3] - f.scan[1] }),
    // Twice the margin wide and centred on the outline, so it reaches the margin outside; the outline covers its inner half.
    svg('polygon', { class: 'olv-boundary-margin', points, 'stroke-width': 2 * f.margin }),
    svg('polygon', { class: 'olv-boundary-ring', points }),
  );
  const key = (cls: string, text: string): HTMLElement => el('span', {}, [el('i', { className: `olv-boundary-key ${cls}` }), text]);
  return el('div', {}, [
    image as unknown as HTMLElement,
    el('div', { className: 'olv-boundary-keys' }, [
      key('olv-boundary-key-ring', 'Boundary'),
      key('olv-boundary-key-margin', 'Margin read round it'),
      key('olv-boundary-key-scan', cut ? 'Scan extent (runs past this drawing)' : 'Scan extent'),
    ]),
  ]);
}

const height = (v: number | null, unit: string): string => (v === null ? 'None' : `${v.toFixed(3)} ${unit}`);

function row(cells: readonly string[], head = false): HTMLElement {
  return el('tr', {}, cells.map((text, i) => {
    const cell = el(head || i === 0 ? 'th' : 'td', { text });
    if (head || i === 0) cell.setAttribute('scope', head ? 'col' : 'row');
    return cell;
  }));
}

function drawSummary(r: Extract<BoundaryRunResult, { state: 'ready' }>): HTMLElement[] {
  const s = r.summary;
  const { allValid: a, measuredOnly: m, units: u } = s;
  const counts = el('table', {}, [
    el('caption', { text: `${r.name}: grid cells with their centre inside the boundary` }),
    el('tbody', {}, [
      row(['Cells', fmt(s.selected)]),
      row(['Measured', fmt(s.measured)]),
      row(['Interpolated', fmt(s.interpolated)]),
      row(['No height', fmt(s.missing)]),
      row(['Share with a height', s.validFraction === null ? 'None' : `${(100 * s.validFraction).toFixed(1)} %`]),
    ]),
  ]);
  const heights = el('table', {}, [
    el('caption', { text: `Terrain heights of those cells, in ${u}` }),
    el('thead', {}, [row(['', 'Every cell with a height', 'Measured cells only'], true)]),
    el('tbody', {}, [
      row(['Cells', fmt(a.count), fmt(m.count)]),
      row(['Lowest', height(a.min, u), height(m.min, u)]),
      row(['Highest', height(a.max, u), height(m.max, u)]),
      row(['Mean', height(a.mean, u), height(m.mean, u)]),
    ]),
  ]);
  return [
    el('h3', { text: s.complete ? 'Summary' : 'Partial summary' }),
    ...r.notes.map((text) => el('p', { className: 'olv-review-dialog-note', text })),
    ...(r.problems.length > 0 ? [el('ul', { className: 'olv-boundary-problems', ariaLabel: 'Parts of the scan that were not read' }, r.problems.map((text) => el('li', { text })))] : []),
    el('div', { className: 'olv-boundary-table' }, [counts, heights]),
  ];
}

const PICK = 'Choose a GeoJSON file';
const REOPEN = 'Close this dialog and open it again on the open scan.';

export function openBoundaryDialog(d: BoundaryDialogDeps): ModalHandle {
  const file = el('input', { type: 'file', ariaLabel: 'Boundary file (GeoJSON)' });
  file.accept = '.geojson,.json,application/geo+json,application/json';
  file.hidden = true;
  const pick = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: PICK, title: 'Choose a file, or drop one on this dialog.' });
  const fileName = el('span', { className: 'olv-boundary-file-name' });
  const status = politeStatus(el('p', { className: 'olv-boundary-status', ariaLabel: 'Boundary status', text: 'No boundary chosen.' }));
  const previewBox = el('section', { className: 'olv-boundary-preview', ariaLabel: 'Preview' });
  const summaryBox = el('section', { className: 'olv-boundary-summary', ariaLabel: 'Summary' });
  const run = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Run analysis', title: 'Read the points of the boundary and analyse them' });
  const cancel = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Cancel run', title: 'Stop reading' });
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close this dialog. A run in progress is cancelled.' });

  let shown: BoundaryPreview | null = null;
  let running: AbortController | null = null;
  /** Raised by every file choice and by closing; a file read whose number is not current is dropped. */
  let generation = 0;
  /** The scan this dialog was opened for is gone, and nothing more is read or shown. */
  let gone = false;

  const refusal = (): string | null => {
    if (gone) return REOPEN;
    if (running) return 'The analysis is running.';
    return shown ? shown.refusal : 'Choose a boundary file first.';
  };
  const sync = (): void => {
    const why = refusal();
    run.disabled = why !== null;
    run.title = why ?? 'Read the points of the boundary and analyse them';
    cancel.disabled = !running;
    cancel.title = running ? 'Stop reading. The terrain result before this run stays.' : 'Nothing is running.';
    file.disabled = pick.disabled = gone || running !== null;
    const pickTitle = running ? 'Cancel the run to choose another file.' : 'Choose a file, or drop one on this dialog.';
    pick.title = gone ? REOPEN : pickTitle;
  };
  /** Drop the file, its preview and its figures, and any read of an earlier file. */
  const clear = (): void => {
    generation++;
    shown = null;
    fileName.textContent = '';
    previewBox.replaceChildren();
    summaryBox.replaceChildren();
    sync();
  };

  const take = (f: File | undefined): void => {
    clear();
    const gen = generation;
    if (!f) { status.textContent = 'No boundary chosen.'; return; }
    fileName.textContent = f.name;
    status.textContent = 'Reading the file.';
    void d.preview(f).then(
      (p) => {
        if (gen !== generation) return;
        if (!('run' in p)) { status.textContent = `${f.name} was not used. ${p.refusal}`; return; }
        shown = p;
        previewBox.replaceChildren(
          drawFigure(p.figure, p.name),
          el('dl', { className: 'olv-boundary-facts' }, p.facts.flatMap(([label, value]) => [el('dt', { text: label }), el('dd', { text: value })])),
        );
        const ready = p.caution ? `${p.name} can be run. ${p.caution}` : `${p.name} is ready to run.`;
        status.textContent = p.refusal ?? `${ready} Nothing has been read from the scan yet.`;
        sync();
      },
      () => { if (gen === generation) status.textContent = `${f.name} could not be read.`; },
    );
  };
  pick.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    // Emptied at once: choosing the same file again, edited or not, raises no event while it is still held.
    file.value = '';
    take(f);
  });

  run.addEventListener('click', () => {
    if (shown?.refusal !== null || running) return;
    const gen = generation;
    const mine = new AbortController();
    running = mine;
    status.textContent = `Reading ${shown.name} from the scan.`;
    sync();
    cancel.focus();
    const failed = (err: unknown): BoundaryRunResult => ({ state: 'failed', message: `The analysis stopped: ${err instanceof Error ? err.message : String(err)}` });
    void shown.run(mine.signal, (text) => { if (running === mine && !mine.signal.aborted) status.textContent = text; }).catch(failed).then((r) => {
      if (gen !== generation) return;
      const hadFocus = document.activeElement === cancel;
      running = null;
      sync();
      if (hadFocus) run.focus(); else focusIfLost(run);
      if (r.state !== 'ready') { status.textContent = r.message; return; }
      summaryBox.replaceChildren(...drawSummary(r));
      status.textContent = r.summary.complete
        ? `${r.name} is analysed. Its terrain is on the Analyse panel.`
        : `${r.name} is analysed in part: some of the scan could not be read. The summary covers only what was read.`;
    });
  });
  cancel.addEventListener('click', () => {
    if (!running) return;
    status.textContent = 'Cancelling.';
    running.abort();
  });

  const body = el('div', { className: 'olv-review-dialog olv-boundary-dialog' }, [
    el('p', {
      className: 'olv-review-dialog-note',
      text: `Choose or drop here a GeoJSON file with one polygon in longitude and latitude (WGS 84). It is placed on ${d.scanLabel}, and the points inside are read from the scan's file at full density. The boundary cannot be edited here and is not added to the measurements.`,
    }),
    el('div', { className: 'olv-review-dialog-field' }, [el('span', { text: 'Boundary file (GeoJSON)' }), el('div', { className: 'olv-boundary-file' }, [file, pick, fileName])]),
    status,
    summaryBox,
    previewBox,
  ]);
  const handle = openModal({
    title: 'Analyse by boundary',
    body,
    footer: el('div', { className: 'olv-modal-actions' }, [close, cancel, run]),
    onClose: () => { generation++; running?.abort(); running = null; unwatch(); },
  });
  // The page opens any file dropped on it as a scan, so a drop on this dialog stops here.
  const card = body.closest('.olv-modal') as HTMLElement;
  const keep = (e: DragEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    document.body.classList.remove('olv-dragging');
  };
  card.addEventListener('dragover', keep);
  card.addEventListener('drop', (e) => {
    keep(e);
    const files = e.dataTransfer?.files;
    if (!files?.length || running || gone) return;
    if (files.length === 1) { take(files[0]); return; }
    clear();
    status.textContent = `${fmt(files.length)} files were dropped and one is read at a time. Drop one.`;
  });
  const unwatch = d.onScanChange(() => {
    if (gone) return;
    gone = true;
    running?.abort();
    running = null;
    const lost = [pick, run, cancel].includes(document.activeElement as HTMLButtonElement);
    clear();
    status.textContent = `The scan was closed or replaced, or its coordinate system changed, so nothing is shown for it here. ${REOPEN}`;
    unwatch();
    if (lost) close.focus(); else focusIfLost(close);
  });
  close.addEventListener('click', () => handle.close());
  sync();
  return handle;
}
