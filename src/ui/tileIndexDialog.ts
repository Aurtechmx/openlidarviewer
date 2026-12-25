/**
 * tileIndexDialog.ts: the tiles of a local index, as a searchable table and
 * the rectangles their headers declare.
 *
 * Every rectangle has a row in the table, and the row's button is the keyboard
 * route to it. States are written out; a rectangle shows its state by the
 * pattern of its outline. The controller owns the data; this draws it.
 */
import { displayEntryName, singleLine } from '../export/safeText';
import { boundsUnits, indexBoundsUnits, type TileHeader, type TileReport, type TileRow, type TileStatus } from '../io/vpcTiles';
import { el } from './dom';
import { openModal } from './Modal';
import { pickerAccept } from './pickerAccept';

export interface TileIndexView {
  readonly indexName: string | null;
  readonly report: TileReport<File> | null;
  readonly status: string;
  readonly checking: { readonly done: number; readonly total: number } | null;
  /** The tiles whose file is the open scan. */
  readonly openIds: readonly string[];
  /** True while a tile is being opened. */
  readonly busy: boolean;
}

export interface TileIndexDialogDeps {
  readonly view: () => TileIndexView;
  readonly choose: (files: readonly File[], folder: boolean) => Promise<void>;
  readonly link: (id: string, file: File) => void;
  readonly openTile: (id: string) => Promise<void>;
  /** Read the headers that are not read yet. */
  readonly check: () => void;
  /** Read every header again. */
  readonly checkAgain: () => void;
  readonly stop: () => void;
  readonly onClose: () => void;
}

export interface TileIndexDialogHandle {
  readonly refresh: () => void;
  readonly close: () => void;
}

/** Rows drawn at first, and added by each "Show more". */
export const TILE_ROWS = 200;

const STATE: Record<TileStatus, string> = {
  pending: 'Header not read',
  missing: 'File missing',
  ambiguous: 'Ambiguous',
  rejected: 'Reference refused',
  unreadable: 'Unreadable',
  incompatible: 'Other coordinate system',
  mismatch: 'Differs from the index',
  ready: 'Ready',
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const n = (v: number): string => v.toLocaleString('en-US');
/** A coordinate with the decimals its storage step gives; in short form when it is too large to have any. */
const coordinate = (v: number, step: number): string => {
  if (Math.abs(v) >= 1e15) return String(v);
  const digits = step > 0 && step < 1 ? Math.min(9, Math.ceil(-Math.log10(step) - 1e-9)) : 0;
  return v.toLocaleString('en-US', { useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits });
};
const corner = (p: readonly (number | null)[], h: Pick<TileHeader, 'scale'>): string =>
  p.flatMap((v, i) => (v === null ? [] : [coordinate(v, h.scale[i]!)])).join(', ');

/** The text a search looks in: identifier, title, reference, file name and state. */
function searchText(r: TileRow<File>): string {
  const ref = r.tile.asset.kind === 'path' ? r.tile.asset.path : '';
  return [r.tile.id, r.tile.title ?? '', ref, r.file?.name ?? '', STATE[r.status]].join('\n').toLowerCase();
}

/** What the header and the index say about one tile, one fact per line. */
export function tileFacts(r: TileRow<File>): [label: string, value: string][] {
  const { tile, header: h } = r;
  const d = tile.declared;
  const out: [string, string][] = [['State', STATE[r.status]]];
  if (tile.title) out.push(['Title', displayEntryName(tile.title, 200)]);
  if (tile.asset.kind === 'path') out.push(['Reference', displayEntryName(tile.asset.path, 200)]);
  if (r.file) out.push(['File', `${displayEntryName(r.file.name)}${r.linkedBy === 'user' ? ' (linked by hand)' : ''}`]);
  if (h) {
    out.push(
      ['Points, header', n(h.count)],
      ['Bounds, header', `${corner(h.min, h)} to ${corner(h.max, h)} (${boundsUnits(h.crs, true)})`],
      ['Coordinate system, header', h.crs ? displayEntryName(h.crs.name, 200) : 'Not named'],
      ['Format', `${h.compressed ? 'LAZ' : 'LAS'} 1.${h.versionMinor}, point format ${h.pointFormat}`],
    );
  }
  if (d.count !== null) out.push(['Points, index', n(d.count)]);
  if (d.bounds) out.push(['Bounds, index', `${corner(d.bounds.min, h ?? { scale: [0.001, 0.001, 0.001] })} to ${corner(d.bounds.max, h ?? { scale: [0.001, 0.001, 0.001] })} (${indexBoundsUnits(d)})`]);
  const definition = d.wkt === null ? null : displayEntryName(/"([^"]*)"/.exec(d.wkt)?.[1] ?? 'Given as text', 200);
  const beside = definition === null ? '' : `; definition: ${definition}`;
  if (d.epsg !== null) out.push(['Coordinate system, index', `EPSG:${d.epsg}${beside}`]);
  else if (definition !== null) out.push(['Coordinate system, index', definition]);
  if (d.footprint) out.push(['Map footprint, index', `${d.footprint.map((v) => coordinate(v, 1e-6)).join(', ')} (degrees; west, south, east, north; not compared with the header)`]);
  if (r.sameFileAs !== null) out.push(['Same file as', `${displayEntryName(r.sameFileAs)}; counted once`]);
  return out;
}

export interface TileBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * Header rectangles scaled into a drawing, north up, largest first so a small
 * tile stays on top. A tile too small to see is drawn at `least`.
 */
export function tileBoxes(rows: readonly TileRow<File>[], size = 1000, shortest = 260, least = 8): { width: number; height: number; boxes: TileBox[]; enlarged: boolean } {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { header: h } of rows) {
    if (!h) continue;
    x0 = Math.min(x0, h.min[0]);
    y0 = Math.min(y0, h.min[1]);
    x1 = Math.max(x1, h.max[0]);
    y1 = Math.max(y1, h.max[1]);
  }
  if (!(x1 >= x0)) return { width: size, height: shortest, boxes: [], enlarged: false };
  // Two finite bounds can differ by more than a number holds; a quarter of each cannot.
  const part = Number.isFinite(x1 - x0) && Number.isFinite(y1 - y0) ? 1 : 0.25;
  [x0, y0, x1, y1] = [x0 * part, y0 * part, x1 * part, y1 * part];
  const k = size / Math.max(x1 - x0, y1 - y0, Number.MIN_VALUE);
  const scale = Number.isFinite(k) ? k : 0;
  const width = Math.max((x1 - x0) * scale, shortest);
  const height = Math.max((y1 - y0) * scale, shortest);
  const left = (width - (x1 - x0) * scale) / 2;
  const top = (height - (y1 - y0) * scale) / 2;
  let enlarged = false;
  const boxes = rows.flatMap((r): TileBox[] => {
    if (!r.header) return [];
    const min = [r.header.min[0] * part, r.header.min[1] * part] as const;
    const max = [r.header.max[0] * part, r.header.max[1] * part] as const;
    const w = (max[0] - min[0]) * scale;
    const h = (max[1] - min[1]) * scale;
    if (w < least || h < least) enlarged = true;
    const bw = Math.max(w, least);
    const bh = Math.max(h, least);
    return [{ id: r.tile.id, x: left + (min[0] - x0) * scale - (bw - w) / 2, y: top + (y1 - max[1]) * scale - (bh - h) / 2, w: bw, h: bh }];
  });
  boxes.sort((a, b) => b.w * b.h - a.w * a.h);
  return { width, height, boxes, enlarged };
}

/** Why the selected tile cannot be opened, or '' when it can. */
function openBlock(v: TileIndexView, r: TileRow<File> | undefined): string {
  if (!v.report) return 'Choose an index first.';
  if (!r) return 'Select a tile to open it.';
  if (v.busy) return 'A tile is being opened.';
  if (v.openIds.includes(r.tile.id)) return 'This tile is open.';
  if (r.status === 'ready') return '';
  if (r.status === 'pending') return 'The header of this tile is not read yet.';
  return `Only a ready tile opens. ${r.notes[0] ?? ''}`.trim();
}

export function openTileIndexDialog(d: TileIndexDialogDeps): TileIndexDialogHandle {
  const text = (value: string, className = 'olv-modal-text'): HTMLElement => el('p', { className, text: value });
  const button = (label: string, title: string): HTMLButtonElement => el('button', { className: 'olv-modal-btn olv-modal-cancel', text: label, title, type: 'button' });
  const picker = (label: string, onFiles: (files: File[]) => void): HTMLInputElement => {
    const input = el('input', { className: 'olv-hidden', type: 'file', ariaLabel: label });
    input.tabIndex = -1;
    input.addEventListener('change', () => {
      const chosen = Array.from(input.files ?? []);
      input.value = '';
      if (chosen.length > 0) onFiles(chosen);
    });
    return input;
  };

  const chooseFiles = button('Choose files', 'Choose a .vpc index and its LAS, LAZ or COPC tiles, or add tiles to the index shown');
  const chooseFolder = button('Choose folder', 'Choose the folder that holds the .vpc index, so tiles in its subfolders are found by their paths');
  const run = button('Check again', 'Read the headers again');
  const filesInput = picker('Index and tile files', (f) => void d.choose(f, false));
  filesInput.multiple = true;
  filesInput.accept = pickerAccept('.vpc,.las,.laz');
  const folderInput = picker('Folder that holds the index', (f) => void d.choose(f, true));
  const folders = 'webkitdirectory' in folderInput;
  if (folders) folderInput.webkitdirectory = true;
  else chooseFolder.disabled = true;
  const linkInput = picker('File for the selected tile', (f) => { if (selected !== null) d.link(selected, f[0]!); });
  linkInput.accept = pickerAccept('.las,.laz');
  chooseFiles.addEventListener('click', () => filesInput.click());
  chooseFolder.addEventListener('click', () => folderInput.click());

  const status = text('');
  status.setAttribute('role', 'status');
  const progress = text('', 'olv-modal-hint');
  const totals = text('');

  const frame = el('select', { className: 'olv-modal-input', ariaLabel: 'Coordinate system drawn', title: 'Choose the coordinate system whose tiles are drawn' });
  const map = document.createElementNS(SVG_NS, 'svg');
  map.setAttribute('class', 'olv-ti-map');
  map.setAttribute('role', 'img');
  const mapNote = text('', 'olv-modal-hint');
  const mapBox = el('div', { className: 'olv-ti-mapbox' }, [frame, map as unknown as HTMLElement, mapNote]);

  const search = el('input', { className: 'olv-modal-input', type: 'search', ariaLabel: 'Search tiles by name, file or state' });
  search.placeholder = 'Search tiles';
  const shownNote = text('', 'olv-modal-hint');
  shownNote.setAttribute('role', 'status');
  const head = el('tr', {}, ['Tile', 'State', 'Points, header'].map((label) => {
    const th = el('th', { text: label });
    th.setAttribute('scope', 'col');
    return th;
  }));
  const tbody = el('tbody');
  const table = el('table', { className: 'olv-ti-table' }, [el('thead', {}, [head]), tbody]);
  const more = button('Show more tiles', 'Add more rows to the table');
  const list = el('div', { className: 'olv-ti-list' }, [search, shownNote, el('div', { className: 'olv-ti-scroll' }, [table]), more]);

  const detailTitle = el('h3', { className: 'olv-ti-name' });
  const facts = el('dl', { className: 'olv-ti-facts' });
  const notes = el('ul', { className: 'olv-ti-notes' });
  const linkFile = button('Link a file…', 'Choose the file for this tile');
  linkFile.addEventListener('click', () => linkInput.click());
  const detail = el('section', { className: 'olv-ti-detail', ariaLabel: 'Selected tile' }, [detailTitle, facts, notes, linkFile]);

  const result = el('div', { className: 'olv-ti-result' }, [totals, mapBox, list, detail]);
  const intro = text('An index (.vpc) lists the tiles of one survey. Choose it with its LAS, LAZ or COPC files, or choose the folder that holds them. The headers are read on this device, and the links last until this page closes. A file is read whole only to compare two files with the same name, size, time, point count and bounds.');
  const body = el('div', { className: 'olv-ti' }, [
    intro,
    el('div', { className: 'olv-ti-actions' }, [chooseFiles, chooseFolder, run]),
    ...(folders ? [] : [text('This browser cannot choose a folder. Choose the files, then link tiles that are in folders one by one.', 'olv-modal-hint')]),
    status, progress, result, filesInput, folderInput, linkInput,
  ]);

  const why = text('', 'olv-modal-hint olv-ti-why');
  why.id = 'olv-ti-why';
  const open = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Open tile', title: 'Open the selected tile as the scan', type: 'button' });
  open.setAttribute('aria-describedby', why.id);
  const close = button('Close', 'Close the index; it stays for this session');
  const footer = el('div', { className: 'olv-ti-foot' }, [
    text('Opening a tile closes the open scan and its layers first.', 'olv-modal-hint'), why,
    el('div', { className: 'olv-modal-actions' }, [close, open]),
  ]);

  let selected: string | null = null;
  let group: number | null = null;
  let drawnGroups = '';
  let limit = TILE_ROWS;
  let indexShown: string | null = null;
  const rows = new Map<string, { tr: HTMLElement; button: HTMLButtonElement; state: HTMLElement; points: HTMLElement }>();
  let listed: string[] = [];

  const select = (id: string): void => {
    selected = id;
    const f = d.view().report?.rows.find((r) => r.tile.id === id)?.frame;
    if (typeof f === 'number') group = f;
    refresh();
  };

  const rowFor = (r: TileRow<File>, open: readonly string[]): HTMLElement => {
    const { id } = r.tile;
    let row = rows.get(id);
    if (!row) {
      const b = el('button', { className: 'olv-ti-pick', text: displayEntryName(id), title: 'Show this tile', type: 'button' });
      b.addEventListener('click', () => select(id));
      const first = el('th', {}, [b]);
      first.setAttribute('scope', 'row');
      const state = el('td');
      const points = el('td', { className: 'olv-ti-num' });
      row = { tr: el('tr', {}, [first, state, points]), button: b, state, points };
      rows.set(id, row);
    }
    row.button.setAttribute('aria-pressed', String(id === selected));
    row.tr.classList.toggle('is-selected', id === selected);
    row.state.textContent = open.includes(id) ? `${STATE[r.status]}, open` : STATE[r.status];
    row.points.textContent = r.header ? n(r.header.count) : '';
    return row.tr;
  };

  const drawTable = (report: TileReport<File>, open: readonly string[]): void => {
    const query = search.value.trim().toLowerCase();
    const found = query ? report.rows.filter((r) => searchText(r).includes(query)) : report.rows;
    const visible = found.slice(0, limit);
    const nodes = visible.map((r) => rowFor(r, open));
    const ids = visible.map((r) => r.tile.id);
    if (ids.length !== listed.length || ids.some((id, i) => id !== listed[i])) {
      const focused = [...rows.values()].find((r) => r.button === document.activeElement);
      tbody.replaceChildren(...nodes);
      listed = ids;
      if (focused?.tr.isConnected) focused.button.focus();
    }
    more.hidden = found.length <= limit;
    const shownText = `Showing ${n(visible.length)} of ${n(found.length)} ${query ? 'matching ' : ''}${found.length === 1 ? 'tile' : 'tiles'}.`;
    shownNote.textContent = found.length === 0 ? 'No tile matches the search.' : shownText;
  };

  const drawMap = (report: TileReport<File>): void => {
    mapBox.hidden = report.frames.length === 0;
    if (report.frames.length === 0) return;
    if (group === null || group >= report.frames.length) {
      group = report.frames.reduce((best, f, i) => (f.tiles > report.frames[best]!.tiles ? i : best), 0);
    }
    const labels = report.frames.map((f) => `${displayEntryName(f.label)}: ${n(f.tiles)} ${f.tiles === 1 ? 'tile' : 'tiles'}`);
    // Redrawing an open list would close it, so it changes only with its text.
    if (labels.join('\n') !== drawnGroups) {
      drawnGroups = labels.join('\n');
      frame.replaceChildren(...labels.map((label, i) => {
        const o = el('option', { text: label });
        o.value = String(i);
        return o;
      }));
    }
    frame.value = String(group);
    frame.hidden = report.frames.length < 2;
    const drawn = report.rows.filter((r) => r.frame === group);
    const { width, height, boxes, enlarged } = tileBoxes(drawn);
    const state = new Map(drawn.map((r) => [r.tile.id, r.status]));
    map.setAttribute('viewBox', `-12 -12 ${width + 24} ${height + 24}`);
    map.setAttribute('aria-label', `Header rectangles of ${n(boxes.length)} ${boxes.length === 1 ? 'tile' : 'tiles'}, north up. The table lists the same tiles.`);
    map.replaceChildren(...boxes.map((b) => {
      const rect = document.createElementNS(SVG_NS, 'rect');
      for (const [k, v] of [['x', b.x], ['y', b.y], ['width', b.w], ['height', b.h]] as const) rect.setAttribute(k, v.toFixed(2));
      rect.setAttribute('class', `is-${state.get(b.id)}${b.id === selected ? ' is-selected' : ''}`);
      rect.addEventListener('click', () => select(b.id));
      const name = document.createElementNS(SVG_NS, 'title');
      name.textContent = `${displayEntryName(b.id)}: ${STATE[state.get(b.id)!]}`;
      rect.append(name);
      return rect;
    }));
    const used = new Set(state.values());
    mapNote.textContent = [
      'Rectangles are the bounds each header states. They do not show that a tile is covered by points or that the survey is complete.',
      used.has('mismatch') || used.has('incompatible') ? 'Solid outline: ready. Dashed: differs from the index. Dotted: other coordinate system.' : '',
      report.frames[group]!.verified ? '' : 'These files do not name a coordinate system in full, so their positions beside each other are not verified.',
      enlarged ? 'Very small tiles are drawn larger so they can be selected.' : '',
    ].filter(Boolean).join(' ');
  };

  const drawDetail = (r: TileRow<File> | undefined): void => {
    detail.hidden = !r;
    if (!r) return;
    detailTitle.textContent = displayEntryName(r.tile.id);
    facts.replaceChildren(...tileFacts(r).flatMap(([label, value]) => [el('dt', { text: label }), el('dd', { text: value })]));
    notes.replaceChildren(...r.notes.map((t) => el('li', { text: singleLine(t) })));
    notes.hidden = r.notes.length === 0;
    linkFile.hidden = r.status === 'rejected';
    linkFile.textContent = r.file ? 'Link another file…' : 'Link a file…';
  };

  const refresh = (): void => {
    const v = d.view();
    const { report } = v;
    const sentence = v.status || 'No index chosen.';
    if (status.textContent !== sentence) status.textContent = sentence;
    progress.textContent = v.checking ? `Headers read: ${n(v.checking.done)} of ${n(v.checking.total)}.` : '';
    progress.hidden = !v.checking || v.checking.total === 0;
    const waiting = report !== null && report.pending > 0;
    run.hidden = report === null;
    const [idleText, idleTitle] = waiting ? ['Read the rest', 'Read the headers that are not read yet'] : ['Check again', 'Read every header again'];
    run.textContent = v.checking ? 'Stop reading' : idleText;
    run.title = v.checking ? 'Stop reading files' : idleTitle;
    result.hidden = report === null;
    intro.hidden = report !== null;
    if (report && v.indexName !== indexShown) {
      indexShown = v.indexName;
      limit = TILE_ROWS;
      group = null;
      rows.clear();
      listed = [];
    }
    const row = report?.rows.find((r) => r.tile.id === selected);
    if (!row) selected = null;
    if (report) {
      const { ready } = report;
      totals.textContent = [
        `${displayEntryName(v.indexName ?? '')}: ${n(report.rows.length)} ${report.rows.length === 1 ? 'tile' : 'tiles'}.`,
        `Ready: ${n(ready.tiles)}, from ${n(ready.files)} ${ready.files === 1 ? 'file' : 'files'} whose headers declare ${n(ready.points)} points.`,
        `Not ready: ${n(report.unresolved)}.`,
      ].join(' ');
      drawTable(report, v.openIds);
      drawMap(report);
      drawDetail(row);
    }
    why.textContent = openBlock(v, row);
    // Not `disabled`: that would drop the focus while a tile is being opened.
    open.setAttribute('aria-disabled', String(why.textContent !== ''));
  };

  run.addEventListener('click', () => {
    const v = d.view();
    if (v.checking) d.stop();
    else if ((v.report?.pending ?? 0) > 0) d.check();
    else d.checkAgain();
  });
  search.addEventListener('input', () => {
    limit = TILE_ROWS;
    refresh();
  });
  more.addEventListener('click', () => {
    const next = d.view().report?.rows.length ?? 0;
    const from = listed.length;
    limit = Math.min(next, limit + TILE_ROWS);
    refresh();
    // The first added row takes the focus, since the button may be gone.
    const id = listed[from];
    if (id !== undefined) rows.get(id)?.button.focus();
  });
  frame.addEventListener('change', () => {
    group = Number(frame.value);
    refresh();
  });
  open.addEventListener('click', () => { if (selected !== null && open.getAttribute('aria-disabled') !== 'true') void d.openTile(selected); });

  refresh();
  const modal = openModal({ title: 'Tile index', body, footer, onClose: d.onClose });
  modal.element.classList.add('olv-ti-dialog');
  close.addEventListener('click', () => modal.close());
  return { refresh, close: () => modal.close() };
}
