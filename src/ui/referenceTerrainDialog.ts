/**
 * referenceTerrainDialog.ts: choose an elevation raster, state what its heights
 * show, see what stands in the way of a comparison, then subtract it from the
 * terrain on screen and read the figures.
 *
 * A file chosen here or dropped on this dialog never goes through the scan or
 * the image opener.
 */
import { el, focusIfLost, politeStatus } from './dom';
import { openModal, type ModalHandle } from './Modal';
import type { HeightSurface, ReferenceGrid } from '../io/referenceGrid';
import type { ComparisonIssue, DifferenceFigures, ReferenceDifference } from '../terrain/change/referenceComparison';

/** What the person states and chooses. */
export interface ReferenceChoice {
  /** Null until stated. */
  readonly surface: HeightSurface | null;
  /** For a file that names no NoData value: `default` takes -9999 as no height, `none` takes every value as a height. */
  readonly missing: 'default' | 'none' | null;
  readonly read: 'whole' | 'crop' | null;
}

export interface ReferenceRead {
  readonly id: 'whole' | 'crop';
  readonly label: string;
  /** Why it cannot be read, or null. */
  readonly refusal: string | null;
}

export type ReferenceRunResult =
  | { readonly state: 'ready'; readonly name: string; readonly value: ReferenceDifference; readonly reference: Pick<ReferenceGrid, 'source' | 'window' | 'provenance'>;
      /** Save the figures and the raster of this comparison. Gives the file name; throws when it was not saved. */
      readonly save: (dropped: AbortSignal) => Promise<string> }
  | { readonly state: 'refused' | 'stale' | 'cancelled' | 'failed'; readonly message: string };

export interface ReferencePreview {
  readonly name: string;
  readonly facts: ReadonlyArray<readonly [label: string, value: string]>;
  readonly notes: readonly string[];
  /** The file does not say how it marks a cell with no height. */
  readonly asksMissing: boolean;
  readonly reads: readonly ReferenceRead[];
  /** What blocks the comparison with these choices, empty when nothing does. */
  readonly issues: (choice: ReferenceChoice) => readonly ComparisonIssue[];
  /** Read and subtract. Settles once; aborting `signal` ends it as cancelled. */
  readonly run: (choice: ReferenceChoice, signal: AbortSignal, line: (text: string) => void) => Promise<ReferenceRunResult>;
}

/** Which points the terrain on screen was built from. */
export interface TerrainBasis {
  /** In one or more sentences. */
  readonly basis: string;
  /** It is something other than every point of one scan, or it is not known. */
  readonly limited: boolean;
}

export interface ReferenceTerrainDialogDeps {
  readonly scanLabel: string;
  readonly terrain: TerrainBasis;
  readonly preview: (files: readonly File[], signal: AbortSignal) => Promise<ReferencePreview | { readonly refusal: string }>;
  /** Call back once the terrain on screen is another one than the dialog was opened for. Returns how to stop. */
  readonly onTerrainChange: (changed: () => void) => () => void;
}

const fmt = (n: number): string => n.toLocaleString('en-US');

/** Metres to the millimetre, without a sign on a zero. */
export function metres(v: number | null): string {
  if (v === null) return 'None';
  const text = v.toFixed(3);
  return `${/^-0\.0+$/.test(text) ? text.slice(1) : text} m`;
}

function row(cells: readonly string[], head = false): HTMLElement {
  return el('tr', {}, cells.map((text, i) => {
    const cell = el(head || i === 0 ? 'th' : 'td', { text });
    if (head || i === 0) cell.setAttribute('scope', head ? 'col' : 'row');
    return cell;
  }));
}

function drawResult({ name, value: v, reference: r }: Extract<ReferenceRunResult, { state: 'ready' }>, basis: string): HTMLElement[] {
  const share = (n: number): string => `${fmt(n)} (${((100 * n) / v.cells).toFixed(1)} %)`;
  const sets: readonly DifferenceFigures[] = [v.all, v.measured, v.interpolated];
  const line = (label: string, of: (f: DifferenceFigures) => number | null): HTMLElement => row([label, ...sets.map((f) => metres(of(f)).replace(' m', ''))]);
  return [
    el('h3', { text: 'Difference' }),
    el('p', { className: 'olv-review-dialog-note', text: `Terrain minus ${name}. A positive value is where the terrain is higher.` }),
    el('p', { className: 'olv-review-dialog-note', text: basis }),
    el('div', { className: 'olv-reference-tables' }, [
      el('table', {}, [
        el('caption', { text: 'Cells both grids cover' }),
        el('tbody', {}, [
          row(['Shared cells', fmt(v.cells)]),
          row(['Compared', share(v.compared)]),
          row(['No height in the terrain', share(v.missingInTerrain)]),
          row(['No height in the file', share(v.missingInReference)]),
          row(['No height in either', share(v.missingInBoth)]),
        ]),
      ]),
      el('table', {}, [
        el('caption', { text: 'Height difference of the compared cells, in metres' }),
        el('thead', {}, [row(['', 'All', 'Terrain measured', 'Terrain interpolated'], true)]),
        el('tbody', {}, [
          row(['Cells', ...sets.map((f) => fmt(f.cells))]),
          line('Mean', (f) => f.mean),
          line('Lowest', (f) => f.lowest),
          line('Highest', (f) => f.highest),
          line('Mean size, sign left out', (f) => f.meanAbsolute),
          line('Largest size, sign left out', (f) => f.largestAbsolute),
        ]),
      ]),
    ]),
    el('p', { className: 'olv-review-dialog-note', text: 'The file does not say which of its heights are measured, so its support is unknown. A difference does not say which surface is right, and it is not an accuracy figure for either one.' }),
    ...(r.provenance.absentCells > 0 ? [el('p', { className: 'olv-review-dialog-note', text: `The file leaves out the data of ${fmt(r.provenance.absentCells)} cells. They count as cells with no height.` })] : []),
    el('p', { className: 'olv-review-dialog-note olv-reference-digest', text: `Read ${fmt(r.window.width)} by ${fmt(r.window.height)} cells from column ${fmt(r.window.col)}, row ${fmt(r.window.row)} of ${name}. SHA-256 of the file: ${r.source.sha256}` }),
  ];
}

const PICK = 'Choose an elevation raster';
const PICK_TITLE = 'Choose a .tif or .asc file, with the .prj of the same name for an .asc file, or drop them on this dialog.';
const REOPEN = 'Close this dialog and open it again.';
const COMPARE_TITLE = 'Read the heights and subtract them from the terrain';

const SAVE = 'Save difference (ZIP)';
const SAVE_TITLE = 'Save the figures as JSON and the difference of each cell as a GeoTIFF, with the names and SHA-256 of both files';

const SURFACE_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ['', 'Not stated'],
  ['dtm', 'Bare-earth terrain (DTM)'],
  ['dsm:all-returns', 'Top surface of every return (DSM)'],
  ['dsm:exclude-noise-7-18', 'Top surface without noise classes 7 and 18 (DSM)'],
];
const MISSING_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ['', 'Not stated'],
  ['default', '-9999 marks a cell with no height'],
  ['none', 'Every value is a height'],
];

export function openReferenceTerrainDialog(d: ReferenceTerrainDialogDeps): ModalHandle {
  const file = el('input', { type: 'file', ariaLabel: 'Elevation raster (GeoTIFF or Esri ASCII Grid)' });
  file.accept = '.tif,.tiff,.asc,.prj';
  file.multiple = true;
  file.hidden = true;
  const pick = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: PICK, title: PICK_TITLE });
  const fileName = el('span', { className: 'olv-reference-file-name' });
  const status = politeStatus(el('p', { className: 'olv-reference-status', ariaLabel: 'Reference terrain status', text: 'No file chosen.' }));
  const factsBox = el('section', { className: 'olv-reference-facts-box', ariaLabel: 'What the file states' });
  const resultBox = el('section', { className: 'olv-reference-result', ariaLabel: 'Difference' });
  const blocks = politeStatus(el('div', { className: 'olv-reference-blocks', ariaLabel: 'What blocks the comparison' }));

  // Beside the button, since the list can be out of view on a short screen. The list is the one read aloud.
  const waits = el('p', { className: 'olv-reference-why' });

  const select = (label: string, options: ReadonlyArray<readonly [string, string]>): { box: HTMLElement; input: HTMLSelectElement } => {
    const input = el('select', { className: 'olv-reference-select', ariaLabel: label, title: label }, options.map(([value, text]) => {
      const o = el('option', { text });
      o.value = value;
      return o;
    }));
    return { box: el('label', { className: 'olv-review-dialog-field' }, [el('span', { text: label }), input]), input };
  };
  const surface = select('What the heights of the file show', SURFACE_OPTIONS);
  const missing = select('How the file marks a cell with no height', MISSING_OPTIONS);
  const read = select('What to read', []);
  const readWhy = el('p', { className: 'olv-review-dialog-note' });
  const choices = el('section', { className: 'olv-reference-choices', ariaLabel: 'Choices' }, [surface.box, missing.box, read.box, readWhy]);

  const run = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Compare', title: COMPARE_TITLE });
  const cancel = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Cancel reading', title: 'Stop reading' });
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close this dialog. A read in progress is cancelled.' });

  let shown: ReferencePreview | null = null;
  let probing: AbortController | null = null;
  let running: AbortController | null = null;
  /** Raised by every file choice and by closing; an answer whose number is not current is dropped. */
  let generation = 0;
  /** Aborted once the figures shown are taken away, which ends a save of them. */
  let onShow: AbortController | null = null;
  /** The terrain this dialog was opened for is gone, and nothing more is read or shown. */
  let gone = false;

  const chosen = (): ReferenceChoice => ({
    surface: (surface.input.value || null) as ReferenceChoice['surface'],
    missing: shown?.asksMissing ? ((missing.input.value || null) as ReferenceChoice['missing']) : null,
    read: (read.input.value || null) as ReferenceChoice['read'],
  });

  /** What stands in the way of a comparison, first the ones that can be settled here. */
  const drawBlocks = (): string | null => {
    if (!shown) { blocks.replaceChildren(); waits.textContent = ''; return 'Choose an elevation raster first.'; }
    const c = chosen();
    const issues = [...shown.issues(c), ...(c.read === null ? [{ label: 'What to read', detail: 'Choose what to read above.' }] : [])];
    blocks.replaceChildren(...(issues.length === 0 ? [] : [
      el('p', { text: 'Not compared yet, because:' }),
      el('ul', {}, issues.map((i) => el('li', {}, [el('strong', { text: `${i.label}: ` }), i.detail]))),
    ]));
    waits.textContent = issues.length === 0 ? '' : `Compare waits for: ${[...new Set(issues.map((i) => i.label))].join(', ')}. The reasons are listed above.`;
    return issues.length === 0 ? null : issues.map((i) => i.detail).join(' ');
  };

  const sync = (): void => {
    const blocked = drawBlocks();
    const busy = probing !== null || running !== null;
    const openWhy = busy ? 'The file is being read.' : blocked;
    const why = gone ? REOPEN : openWhy;
    run.disabled = why !== null;
    run.title = why ?? COMPARE_TITLE;
    cancel.disabled = !busy;
    cancel.title = busy ? 'Stop reading. The terrain stays as it is.' : 'Nothing is being read.';
    file.disabled = pick.disabled = gone || running !== null;
    const pickTitle = running ? 'Cancel reading to choose another file.' : PICK_TITLE;
    pick.title = gone ? REOPEN : pickTitle;
    choices.hidden = !shown;
    missing.box.hidden = !shown?.asksMissing;
    for (const s of [surface, missing, read]) s.input.disabled = gone || running !== null;
  };

  const dropResult = (): void => {
    onShow?.abort();
    onShow = null;
    resultBox.replaceChildren();
  };

  /** The button that saves the comparison shown. */
  const saveButton = (r: Extract<ReferenceRunResult, { state: 'ready' }>, dropped: AbortSignal): HTMLElement => {
    const save = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: SAVE, title: SAVE_TITLE });
    save.addEventListener('click', () => {
      save.disabled = true;
      save.title = 'The difference is being saved.';
      status.textContent = 'Saving the difference.';
      void r.save(dropped).then((name) => `Saved ${name}.`, (e: unknown) => `The difference was not saved: ${e instanceof Error ? e.message : String(e)}`).then((text) => {
        if (dropped.aborted) return;
        save.disabled = false;
        save.title = SAVE_TITLE;
        status.textContent = text;
        focusIfLost(save);
      });
    });
    return el('div', { className: 'olv-modal-actions' }, [save]);
  };

  const clear = (): void => {
    generation++;
    probing?.abort();
    probing = null;
    shown = null;
    fileName.textContent = '';
    factsBox.replaceChildren();
    dropResult();
    sync();
  };

  const show = (p: ReferencePreview): void => {
    shown = p;
    surface.input.value = '';
    missing.input.value = '';
    const fits = p.reads.filter((r) => r.refusal === null);
    // The whole file is the choice when it fits; a part of it is only ever chosen by hand.
    const whole = fits.some((r) => r.id === 'whole');
    read.input.replaceChildren(...[...(whole ? [] : [{ id: '', label: 'Not chosen', refusal: null }]), ...p.reads].map((r) => {
      const o = el('option', { text: r.refusal === null ? r.label : `${r.label} (cannot be read)` });
      o.value = r.id;
      o.disabled = r.refusal !== null;
      return o;
    }));
    read.input.value = whole ? 'whole' : '';
    readWhy.textContent = p.reads.flatMap((r) => (r.refusal === null ? [] : [`${r.label}: ${r.refusal}`])).join(' ');
    factsBox.replaceChildren(
      el('dl', { className: 'olv-reference-facts' }, p.facts.flatMap(([label, value]) => [el('dt', { text: label }), el('dd', { text: value })])),
      ...p.notes.map((text) => el('p', { className: 'olv-review-dialog-note', text })),
    );
  };

  const take = (files: readonly File[]): void => {
    clear();
    const gen = generation;
    if (files.length === 0) { status.textContent = 'No file chosen.'; return; }
    const names = files.map((f) => f.name).join(', ');
    fileName.textContent = names;
    const mine = new AbortController();
    probing = mine;
    status.textContent = 'Reading what the file states.';
    sync();
    void d.preview(files, mine.signal).then(
      (p) => ('run' in p ? p : { refusal: `${names} was not used. ${p.refusal}` }),
      () => ({ refusal: `${names} could not be read.` }),
    ).then((p) => {
      if (gen !== generation) return;
      const hadFocus = document.activeElement === cancel;
      probing = null;
      if ('run' in p) {
        show(p);
        status.textContent = `${p.name} is ready. No height has been read yet.`;
      } else {
        status.textContent = p.refusal;
      }
      sync();
      if (hadFocus) pick.focus(); else focusIfLost(pick);
    });
  };
  pick.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const files = [...(file.files ?? [])];
    // Emptied at once: choosing the same file again raises no event while it is still held.
    file.value = '';
    take(files);
  });
  for (const s of [surface, missing, read]) {
    s.input.addEventListener('change', () => {
      // The figures shown belong to the choices they were made with.
      if (resultBox.firstChild) {
        dropResult();
        status.textContent = 'A choice changed. Press Compare for its figures.';
      }
      sync();
    });
  }

  run.addEventListener('click', () => {
    if (!shown || running || probing || gone) return;
    const gen = generation;
    const mine = new AbortController();
    running = mine;
    dropResult();
    status.textContent = `Reading ${shown.name}.`;
    sync();
    cancel.focus();
    const failed = (err: unknown): ReferenceRunResult => ({ state: 'failed', message: `The comparison stopped: ${err instanceof Error ? err.message : String(err)}` });
    void shown.run(chosen(), mine.signal, (text) => { if (running === mine && !mine.signal.aborted) status.textContent = text; }).catch(failed).then((r) => {
      if (gen !== generation) return;
      const hadFocus = document.activeElement === cancel;
      running = null;
      sync();
      if (hadFocus) run.focus(); else focusIfLost(run);
      if (r.state !== 'ready') { status.textContent = r.message; return; }
      onShow = new AbortController();
      resultBox.replaceChildren(...drawResult(r, d.terrain.basis), ...(r.value.compared > 0 ? [saveButton(r, onShow.signal)] : []));
      status.textContent = r.value.compared === 0
        ? `${r.name} was read. No shared cell has a height in both grids.`
        : `${r.name} is compared: mean difference ${metres(r.value.all.mean)} over ${fmt(r.value.compared)} of ${fmt(r.value.cells)} shared cells.`;
    });
  });
  cancel.addEventListener('click', () => {
    if (probing) {
      clear();
      status.textContent = 'Cancelled. No file is open here.';
      pick.focus();
      return;
    }
    if (!running) return;
    status.textContent = 'Cancelling.';
    running.abort();
  });

  const body = el('div', { className: 'olv-review-dialog olv-reference-dialog' }, [
    el('p', {
      className: 'olv-review-dialog-note',
      text: `Choose or drop here a GeoTIFF with one band of heights, or an Esri ASCII Grid with its .prj file. Its heights are subtracted from the terrain of ${d.scanLabel} where the cells of the two grids coincide. Nothing is resampled or converted to another coordinate system. The file is not drawn and is not saved in the session.`,
    }),
    ...(d.terrain.limited ? [el('p', { className: 'olv-review-dialog-note', text: d.terrain.basis })] : []),
    el('div', { className: 'olv-review-dialog-field' }, [el('span', { text: 'Elevation raster' }), el('div', { className: 'olv-reference-file' }, [file, pick, fileName])]),
    status,
    resultBox,
    choices,
    blocks,
    factsBox,
  ]);
  const handle = openModal({
    title: 'Open reference terrain',
    body,
    footer: el('div', {}, [waits, el('div', { className: 'olv-modal-actions' }, [close, cancel, run])]),
    onClose: () => { generation++; probing?.abort(); running?.abort(); onShow?.abort(); probing = running = null; unwatch(); },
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
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length > 0 && !running && !gone) take(files);
  });
  const unwatch = d.onTerrainChange(() => {
    if (gone) return;
    gone = true;
    running?.abort();
    running = null;
    const lost = [pick, run, cancel].includes(document.activeElement as HTMLButtonElement);
    clear();
    status.textContent = `The terrain on screen changed, so nothing is shown for it here. ${REOPEN}`;
    if (lost) close.focus(); else focusIfLost(close);
  });
  close.addEventListener('click', () => handle.close());
  sync();
  return handle;
}
