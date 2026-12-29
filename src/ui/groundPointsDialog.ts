/**
 * groundPointsDialog.ts: choose how ground returns are selected, preview the
 * exact selection, then save it.
 *
 * The preview reads the whole file and selects the rows; Save writes that
 * same selection. Changing a selection setting clears the preview, so the
 * saved file is always the one previewed. The coordinate frame and the
 * attribution change only the written files, not the selection.
 */
import { el } from './dom';
import { openModal } from './Modal';
import type { Footprint, GroundSelection, CoordinateFrame } from '../terrain/export/groundPointsExport';

export interface GroundPointsDialogInput {
  readonly sourceName: string;
  /** Horizontal unit symbol of the file's CRS, e.g. "m". */
  readonly unitLabel: string;
  readonly ladder: readonly number[];
  /** A note that the scan is set to another system than the one the export uses, or null. */
  readonly crsNote: string | null;
  readonly preview: (
    req: { readonly spacing?: number; readonly budget?: number; readonly footprint?: Footprint },
    signal: AbortSignal,
    progress: (pass: number, fraction: number) => void,
  ) => Promise<GroundSelection>;
  readonly save: (selection: GroundSelection, opts: { readonly signal?: AbortSignal; readonly frame: CoordinateFrame; readonly attribution?: string; readonly license?: string; readonly footprint?: Footprint }) => Promise<void>;
  /** The dialog was closed while the ZIP was being made. */
  readonly notSaved: () => void;
}

const SAVE_STOPPED = 'The save was stopped, since its settings changed.';

const n = (v: number): string => v.toLocaleString('en-US');

function field(label: string, input: HTMLElement, note?: string): HTMLElement {
  return el('label', { className: 'olv-review-dialog-field' }, [el('span', { text: label }), input, ...(note ? [el('span', { className: 'olv-review-dialog-note', text: note })] : [])]);
}

function radio(name: string, value: string, label: string, checked: boolean): { row: HTMLElement; input: HTMLInputElement } {
  const input = el('input', { type: 'radio', ariaLabel: label });
  input.name = name;
  input.value = value;
  input.checked = checked;
  return { row: el('label', { className: 'olv-review-dialog-check' }, [input, el('span', { text: label })]), input };
}

/** A footprint from four optional fields: all empty is none; partly filled or empty is refused. */
export function footprintOf(values: readonly string[]): Footprint | null | 'invalid' {
  if (values.every((v) => v.trim() === '')) return null;
  const nums = values.map((v) => Number(v.trim()));
  if (values.some((v) => v.trim() === '') || nums.some((x) => !Number.isFinite(x))) return 'invalid';
  const [minX, minY, maxX, maxY] = nums as [number, number, number, number];
  if (!(minX < maxX && minY < maxY)) return 'invalid';
  return { minX, minY, maxX, maxY };
}

export function selectionSummary(s: GroundSelection, unitLabel: string): string[] {
  const c = s.counts;
  const lines = [
    `Records in the file: ${n(c.records)}. The whole file was read.`,
    `Ground (class 2): ${n(c.ground)}. Withheld: ${n(c.withheld)}. Synthetic: ${n(c.synthetic)}. Outside the footprint: ${n(c.outsideFootprint)}.`,
    `Eligible ground returns: ${n(c.eligible)}.`,
  ];
  if (s.ladder) lines.push(`Occupied cells by spacing: ${s.ladder.map((l) => `${l.spacing} ${unitLabel}: ${l.cells === null ? `more than ${n(l.moreThan)}` : n(l.cells)}`).join('; ')}.`);
  lines.push(`Spacing: ${s.spacing} ${unitLabel}. Rows to write: ${n(s.rows.length)}, one source return per occupied cell.`);
  return lines;
}

export function openGroundPointsDialog(d: GroundPointsDialogInput): void {
  const byGrid = radio('olv-ground-mode', 'spacing', 'Grid spacing', true);
  const byBudget = radio('olv-ground-mode', 'budget', 'Point budget', false);
  const spacing = el('select', { className: 'olv-modal-input', ariaLabel: 'Grid spacing', title: 'Cell width and height of the selection grid' });
  for (const s of d.ladder) {
    const o = el('option', { text: `${s} ${d.unitLabel}` });
    o.value = String(s);
    if (s === 2) o.selected = true;
    spacing.append(o);
  }
  const budget = el('input', { type: 'number', ariaLabel: 'Point budget' });
  budget.min = '1';
  budget.step = '1';
  budget.value = '10000';
  budget.disabled = true;
  const fp = ['Footprint min X', 'Footprint min Y', 'Footprint max X', 'Footprint max Y'].map((label) => {
    const i = el('input', { type: 'text', ariaLabel: label });
    i.inputMode = 'decimal';
    return i;
  });
  const survey = radio('olv-ground-frame', 'survey', 'Survey coordinates', true);
  const local = radio('olv-ground-frame', 'local', 'Local frame: survey coordinates minus the grid origin', false);
  const attribution = el('input', { type: 'text', ariaLabel: 'Source attribution (optional)' });
  const license = el('input', { type: 'text', ariaLabel: 'Redistribution terms (optional)' });
  const status = el('div', { className: 'olv-review-dialog-note', ariaLabel: 'Selection status' });
  const summary = el('ul', { className: 'olv-ground-summary' });

  const previewBtn = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Preview selection', title: 'Read the whole file and select the rows that will be written' });
  const saveBtn = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Save ZIP', title: 'Write the previewed rows as CSV with metadata.json and README.md' });
  const cancel = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Cancel', title: 'Close without saving' });
  saveBtn.disabled = true;

  let selection: GroundSelection | null = null;
  let selectionFootprint: Footprint | undefined;
  let run: AbortController | null = null;

  const saving = (): boolean => selection !== null && run !== null;
  const cancelRun = (): void => {
    run?.abort();
    run = null;
  };
  const cancelSave = (): void => {
    if (!saving()) return;
    cancelRun();
    saveBtn.disabled = false;
    status.textContent = `${SAVE_STOPPED} Save again to use them.`;
  };
  const clear = (): void => {
    // A select sends two events for one choice and a text field one for each character, so the message stays.
    const stopped = saving() || status.textContent?.startsWith(SAVE_STOPPED);
    cancelRun();
    selection = null;
    saveBtn.disabled = true;
    summary.replaceChildren();
    status.textContent = stopped ? `${SAVE_STOPPED} Preview the selection again.` : '';
    previewBtn.disabled = false;
  };
  const syncMode = (): void => {
    spacing.disabled = !byGrid.input.checked;
    budget.disabled = !byBudget.input.checked;
    clear();
  };
  byGrid.input.addEventListener('change', syncMode);
  byBudget.input.addEventListener('change', syncMode);
  for (const i of [spacing, budget, ...fp]) i.addEventListener('input', clear);
  spacing.addEventListener('change', clear);
  for (const i of [local.input, survey.input]) i.addEventListener('change', cancelSave);
  for (const i of [attribution, license]) i.addEventListener('input', cancelSave);

  previewBtn.addEventListener('click', () => {
    const foot = footprintOf(fp.map((i) => i.value));
    if (foot === 'invalid') {
      status.textContent = 'Give all four footprint values, with each minimum below its maximum, or leave all four empty.';
      return;
    }
    let req: { spacing?: number; budget?: number; footprint?: Footprint };
    if (byGrid.input.checked) req = { spacing: Number(spacing.value) };
    else {
      const b = Number(budget.value);
      if (!Number.isInteger(b) || b < 1) {
        status.textContent = 'The point budget must be a whole number of at least 1.';
        return;
      }
      req = { budget: b };
    }
    if (foot) req.footprint = foot;
    clear();
    const ctl = new AbortController();
    run = ctl;
    previewBtn.disabled = true;
    status.textContent = 'Reading the file…';
    void d
      .preview(req, ctl.signal, (pass, fraction) => {
        if (run === ctl) status.textContent = `Reading the file (pass ${pass} of ${req.spacing !== undefined ? 2 : 3})… ${Math.floor(fraction * 100)}%`;
      })
      .then(
        (s) => {
          if (run !== ctl) return;
          run = null;
          selection = s;
          selectionFootprint = foot ?? undefined;
          status.textContent = '';
          summary.replaceChildren(...selectionSummary(s, d.unitLabel).map((t) => el('li', { text: t })));
          saveBtn.disabled = false;
          previewBtn.disabled = false;
        },
        (e: unknown) => {
          if (run !== ctl) return;
          run = null;
          previewBtn.disabled = false;
          status.textContent = ctl.signal.aborted ? '' : e instanceof Error ? e.message : String(e);
        },
      );
  });

  const body = el('div', { className: 'olv-review-dialog' }, [
    el('div', { className: 'olv-review-dialog-note', text: `Source: ${d.sourceName}. Ground returns as classified in the file (class 2); withheld and synthetic returns are left out. Each occupied grid cell keeps the return nearest its centre.` }),
    ...(d.crsNote ? [el('div', { className: 'olv-review-dialog-note', text: d.crsNote })] : []),
    el('h3', { text: 'Selection' }),
    byGrid.row,
    field('Spacing', spacing),
    byBudget.row,
    field('Most rows', budget, 'The smallest offered spacing whose row count fits.'),
    el('h3', { text: 'Footprint' }),
    el('div', { className: 'olv-review-dialog-note', text: `Survey coordinates, in ${d.unitLabel}. Minimum edges are included, maximum edges are not. Leave all four empty for the whole file.` }),
    ...fp.map((i) => field(i.getAttribute('aria-label') ?? '', i)),
    el('h3', { text: 'Coordinates' }),
    survey.row,
    local.row,
    el('h3', { text: 'Terms' }),
    field('Source attribution (optional)', attribution),
    field('Redistribution terms (optional)', license),
    previewBtn,
    status,
    summary,
  ]);
  const handle = openModal({
    title: 'Ground points',
    body,
    footer: el('div', { className: 'olv-modal-actions' }, [cancel, saveBtn]),
    onClose: () => { if (saving()) d.notSaved(); cancelRun(); },
  });
  cancel.addEventListener('click', () => handle.close());
  saveBtn.addEventListener('click', () => {
    if (!selection || run) return;
    const ctl = new AbortController();
    run = ctl;
    status.textContent = 'Preparing ZIP…';
    saveBtn.disabled = true;
    const a = attribution.value.trim();
    const l = license.value.trim();
    void d
      .save(selection, { signal: ctl.signal, frame: local.input.checked ? 'local' : 'survey', ...(a ? { attribution: a } : {}), ...(l ? { license: l } : {}), ...(selectionFootprint ? { footprint: selectionFootprint } : {}) })
      .then(
        () => {
          if (run !== ctl) return;
          run = null;
          handle.close();
        },
        (e: unknown) => {
          if (run !== ctl) return;
          run = null;
          saveBtn.disabled = false;
          status.textContent = `The files could not be written: ${e instanceof Error ? e.message : String(e)}`;
        },
      );
  });
}
