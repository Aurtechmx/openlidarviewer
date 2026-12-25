/**
 * checkpointReviewPanel.ts: every row of a checkpoint comparison beside the
 * scan it was made on.
 *
 * A side panel and not a dialog, so the scan stays usable. The rows come from
 * the frozen comparison: sorting and filtering choose which row indexes are
 * listed and drawn, and change no count or figure. One row can be selected; it
 * is known by its row index, since checkpoint IDs can repeat.
 */
import { el, politeStatus } from './dom';
import { createPagedRows, PAGE_ROWS } from './pagedRows';
import {
  checkpointFacts, fileOrder, filterRows, HEIGHT_LABEL, heightOf, orderByDifference, placeRefusal, signedDifference,
  TOLERANCE_LABEL, USAGE_FILTERS, USAGE_LABEL, type CheckpointFilter, type CheckpointRowName,
} from '../validation/checkpointReview';
import { resultsCsvDecimals, type CheckpointComparison } from '../validation/checkpointTerrain';

export interface CheckpointReviewPanelInput {
  readonly comparison: Pick<CheckpointComparison, 'samples' | 'tolerance'>;
  readonly unit: string;
  /** What a row of the checkpoint file is called; a line when not given. */
  readonly rowName?: CheckpointRowName;
  /** World height of the scene origin, which terrain heights are stored above. */
  readonly originZ: number;
  /** What was compared: the scan and its coordinate system. */
  readonly about: string;
  /** Why no marker is drawn on the scan, or null when they are. */
  readonly unplaced: string | null;
  /** Distinguishes the rows of this comparison from those of any other. */
  readonly focusPrefix: string;
  /** The rows listed changed. */
  readonly onRows: (rows: Uint32Array) => void;
  /** A row was selected in the list or by its marker, or the selection was cleared. */
  readonly onSelect: (row: number | null, from: 'list' | 'marker') => void;
  readonly onCentre: (row: number) => void;
  /** Select the marker nearest the centre of the view. */
  readonly onNearest: () => void;
  readonly onMarkers: (shown: boolean) => void;
  /** Return to the comparison's settings. `from` takes the focus back. */
  readonly onBack: (from: HTMLElement) => void;
  readonly onClose: () => void;
}

export interface CheckpointReviewPanel {
  readonly element: HTMLElement;
  /** The rows whose markers were picked on the scan: one is selected, several are offered. */
  picked(rows: readonly number[], takeFocus: boolean): void;
  setMarkersShown(shown: boolean): void;
  /** State the outcome of a pick that found no marker. */
  say(text: string): void;
  /** Give the focus to the selected row, or to the first one listed. */
  focusRow(): void;
  dispose(): void;
}

/** Most checkpoints offered at one place on the scan. */
const MAX_OFFERED = 50;

const n = (v: number): string => v.toLocaleString('en-US');

function button(text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { className: 'olv-modal-btn olv-modal-cancel olv-modal-btn-small', text, title, type: 'button' });
  b.addEventListener('click', onClick);
  return b;
}

function choice(label: string, title: string, options: ReadonlyArray<readonly [value: string, text: string]>, onChange: () => void): { readonly row: HTMLElement; readonly select: HTMLSelectElement } {
  const select = el('select', { className: 'olv-modal-input', ariaLabel: label, title });
  for (const [value, text] of options) {
    const o = el('option', { text });
    o.value = value;
    select.append(o);
  }
  select.addEventListener('change', onChange);
  return { row: el('label', { className: 'olv-review-dialog-field' }, [el('span', { text: label }), select]), select };
}

export function createCheckpointReviewPanel(d: CheckpointReviewPanelInput): CheckpointReviewPanel {
  const { samples, tolerance } = d.comparison;
  const rowName = d.rowName ?? 'Line';
  const decimals = resultsCsvDecimals(tolerance);
  let order = orderByDifference(samples);
  let rows = order;
  let selected: number | null = null;
  /** The row that Tab reaches; the arrow keys move it. */
  let active = rows[0] ?? 0;
  const rowButtons = new Map<number, HTMLButtonElement>();

  const describe = (i: number): string => {
    const s = samples[i]!;
    return `${rowName} ${s.row.line}, ${s.row.id}, ${signedDifference(s, tolerance, decimals, d.unit, d.originZ) || HEIGHT_LABEL[heightOf(s)].toLowerCase()}`;
  };

  const sheet = createPagedRows({
    head: [rowName, 'ID', 'Terrain', `Terrain − survey (${d.unit})`],
    row: (i) => {
      const s = samples[i]!;
      const b = el('button', { className: 'olv-checkpoint-row', text: String(s.row.line), type: 'button', title: 'Select this checkpoint and show it on the scan', ariaLabel: describe(i) });
      b.dataset.focusKey = `${d.focusPrefix}-${i}`;
      b.addEventListener('click', () => select(i));
      const tr = el('tr', {}, [
        el('td', {}, [b]),
        el('td', { text: s.row.id }),
        el('td', { text: HEIGHT_LABEL[heightOf(s)] }),
        el('td', { text: signedDifference(s, tolerance, decimals, d.unit, d.originZ) }),
      ]);
      tr.addEventListener('click', (e) => { if (e.target !== b) select(i); });
      rowButtons.set(i, b);
      return tr;
    },
    onPage: () => { rowButtons.clear(); },
    onShown: () => { markRows(); },
  });
  const markRows = (): void => {
    if (!rowButtons.has(active)) active = selected !== null && rowButtons.has(selected) ? selected : [...rowButtons.keys()][0] ?? active;
    for (const [i, b] of rowButtons) {
      b.tabIndex = i === active ? 0 : -1;
      b.setAttribute('aria-pressed', String(i === selected));
      b.parentElement?.parentElement?.classList.toggle('is-selected', i === selected);
    }
  };

  // Filters and order.
  const all = ['', 'All'] as const;
  const height = choice('Terrain', 'List the checkpoints by what the terrain gives at them', [all, ...Object.entries(HEIGHT_LABEL)], () => refilter());
  const usage = choice('Usage', 'List the checkpoints of one usage', [all, ...USAGE_FILTERS.map((u) => [u, USAGE_LABEL[u]] as const)], () => refilter());
  const tol = choice('Tolerance', tolerance === null ? 'The comparison was made with no tolerance' : `List the checkpoints within or past ${tolerance} ${d.unit}`, [all, ...Object.entries(TOLERANCE_LABEL)], () => refilter());
  tol.select.disabled = tolerance === null;
  const sort = choice('Order', 'The order of the list; the results files stay in file order', [['difference', 'Largest difference first'], ['file', 'File order']], () => {
    order = sort.select.value === 'file' ? fileOrder(samples) : orderByDifference(samples);
    refilter();
  });
  const count = politeStatus(el('div', { className: 'olv-checkpoint-count', ariaLabel: 'Checkpoints listed' }));

  const refilter = (): void => {
    const f = {
      height: height.select.value || null,
      usage: usage.select.value || null,
      tolerance: tol.select.value || null,
    } as CheckpointFilter;
    rows = filterRows(order, samples, f);
    offer([]);
    if (selected !== null && !rows.includes(selected)) select(null);
    active = selected ?? rows[0] ?? 0;
    sheet.setRows(rows, Math.max(0, rows.indexOf(active)));
    count.textContent = `${n(rows.length)} of ${n(samples.length)} checkpoints listed.`;
    d.onRows(rows);
  };

  // The selected checkpoint.
  const title = el('h3', { text: 'No checkpoint selected' });
  const facts = el('div', { className: 'olv-checkpoint-facts' });
  const detail = politeStatus(el('div', { ariaLabel: 'Selected checkpoint' }, [title, facts]));
  const centre = button('Centre on the scan', '', () => { if (selected !== null) d.onCentre(selected); });
  const clear = button('Clear selection', 'Select no checkpoint', () => { select(null); focusRow(); });
  const NONE = 'Select a checkpoint in the list or its marker on the scan.';
  const showDetail = (): void => {
    const s = selected === null ? null : samples[selected]!;
    title.textContent = s ? `${rowName} ${s.row.line}, ${s.row.id}` : 'No checkpoint selected';
    facts.replaceChildren(...(s ? checkpointFacts(s, tolerance, decimals, d.unit, d.originZ, rowName) : [NONE]).map((t) => el('p', { text: t })));
    const why = d.unplaced ?? (s ? placeRefusal(s, rowName) : 'Select a checkpoint first.');
    centre.disabled = why !== null;
    centre.title = why ?? 'Bring this checkpoint to the middle of the view';
    clear.disabled = s === null;
    clear.title = s ? 'Select no checkpoint' : 'No checkpoint is selected';
  };
  const note = politeStatus(el('div', { className: 'olv-review-dialog-note', ariaLabel: 'Marker pick' }));
  const select = (row: number | null, from: 'list' | 'marker' = 'list'): void => {
    selected = row;
    note.textContent = '';
    if (row !== null) active = row;
    offer([]);
    markRows();
    showDetail();
    d.onSelect(row, from);
  };
  const reveal = (row: number): void => {
    active = row;
    const place = rows.indexOf(row);
    if (place >= 0 && !rowButtons.has(row)) sheet.showPlace(place);
    else markRows();
    rowButtons.get(row)?.scrollIntoView?.({ block: 'nearest' });
  };
  const focusRow = (): void => {
    if (body.hidden) setList(true);
    reveal(selected ?? (rowButtons.has(active) ? active : rows[0] ?? 0));
    (rowButtons.get(active) ?? close).focus();
  };

  // Several checkpoints at one place on the scan.
  const offered = el('div', { className: 'olv-checkpoint-offered', ariaLabel: 'Checkpoints at this place' });
  offered.setAttribute('role', 'group');
  offered.hidden = true;
  const offer = (list: readonly number[]): HTMLButtonElement[] => {
    const picks = list.slice(0, MAX_OFFERED).map((i) => button(describe(i), 'Select this checkpoint', () => {
      select(i, 'marker');
      focusRow();
    }));
    offered.hidden = picks.length === 0;
    const more = list.length > MAX_OFFERED ? ` The first ${MAX_OFFERED} in file order are listed; zoom in to separate them.` : '';
    offered.replaceChildren(...(picks.length === 0 ? [] : [
      el('p', { text: `${n(list.length)} checkpoints are at this place. Choose one.${more}` }),
      ...picks,
      button('Cancel', 'Choose none of these', () => { offer([]); focusRow(); }),
    ]));
    return picks;
  };

  // Moving between rows with the keyboard. A row is selected by Enter or Space.
  sheet.element.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !(e.target as HTMLElement).dataset.focusKey) return;
    const at = rows.indexOf(active);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + PAGE_ROWS, PageUp: at - PAGE_ROWS, Home: 0, End: rows.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    // The view's own arrow keys do not act while the list has the focus.
    e.stopPropagation();
    reveal(rows[Math.min(Math.max(0, to), rows.length - 1)]!);
    rowButtons.get(active)?.focus();
  });

  // Markers.
  const markers = el('input', { type: 'checkbox', ariaLabel: 'Show markers on the scan' });
  markers.checked = d.unplaced === null;
  markers.disabled = d.unplaced !== null;
  const nearest = button('Select the marker nearest the view centre', '', () => d.onNearest());
  const syncNearest = (): void => {
    nearest.disabled = !markers.checked;
    nearest.title = d.unplaced ?? (markers.checked ? 'The marker nearest the centre of the view among those in view' : 'Show the markers first');
  };
  markers.addEventListener('change', () => { syncNearest(); d.onMarkers(markers.checked); });
  const legend = el('p', { className: 'olv-review-dialog-note', text: d.unplaced ?? '▲ terrain above the survey, ▼ terrain below, ● same height, ○ no height. Each is at the surveyed position. The square is the terrain height on the same X and Y, the line joins the two, and the outline is the cell.' });

  const body = el('div', { className: 'olv-checkpoint-list' }, [
    el('div', { className: 'olv-checkpoint-filters' }, [height.row, usage.row, tol.row, sort.row]),
    count,
    sheet.element,
    legend,
  ]);
  /** On a narrow screen the panel covers the scan, so the list can be put away. */
  const listBtn = button('Hide the list', 'Leave more of the scan in view', () => {
    if (body.hidden) focusRow();
    else setList(false);
  });
  const setList = (shown: boolean): void => {
    body.hidden = !shown;
    // The selected checkpoint is at the top.
    if (!shown) scroller.scrollTop = 0;
    listBtn.textContent = shown ? 'Hide the list' : 'Show the list';
    listBtn.title = shown ? 'Leave more of the scan in view' : 'Return to the list, at the selected checkpoint';
    listBtn.setAttribute('aria-expanded', String(shown));
  };
  const close = button('Close', 'Close the review and remove the markers; the comparison is not changed', () => d.onClose());

  const scroller = el('div', { className: 'olv-review-body' }, [
    el('div', { className: 'olv-review-head' }, [el('h2', { text: 'Checkpoints on the scan' }), el('div', { className: 'olv-review-meta', text: d.about })]),
    detail,
    offered,
    el('div', { className: 'olv-review-actions' }, [centre, clear, nearest]),
    note,
    el('label', { className: 'olv-review-dialog-check' }, [markers, el('span', { text: 'Show markers on the scan' })]),
    body,
  ]);
  const element = el('aside', { className: 'olv-review-panel olv-checkpoint-review', ariaLabel: 'Checkpoints on the scan' }, [
    scroller,
    el('div', { className: 'olv-review-foot' }, [listBtn, button('Back to the comparison', 'Return to the file, its columns and the settings', () => d.onBack(rowButtons.get(selected ?? active) ?? close)), close]),
  ]);
  // Escape puts away the offered checkpoints, or closes the review.
  element.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (offered.hidden) d.onClose();
    else { offer([]); focusRow(); }
  });
  setList(true);
  syncNearest();
  showDetail();
  refilter();

  return {
    element,
    picked(list, takeFocus) {
      if (list.length === 1) {
        select(list[0]!, 'marker');
        reveal(list[0]!);
        if (takeFocus) focusRow();
        return;
      }
      offer(list)[0]?.focus();
    },
    setMarkersShown(shown) {
      markers.checked = shown && d.unplaced === null;
      syncNearest();
    },
    say: (text) => { note.textContent = text; },
    focusRow,
    dispose() {
      element.remove();
    },
  };
}
