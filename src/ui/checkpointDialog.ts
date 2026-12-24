/**
 * checkpointDialog.ts: choose a checkpoint file, map its columns, and compare
 * the checkpoints with the terrain on screen.
 */
import { el } from './dom';
import { openModal } from './Modal';
import { CHECKPOINT_ROLES, guessCheckpointColumns, mapCheckpointRows, readCheckpointTable, type CheckpointMapping, type CheckpointRole, type CheckpointRow, type CheckpointTable } from '../validation/checkpointCsv';
import type { CheckpointUsage, ReferenceUncertaintyMeaning, AccuracyStats, CheckpointRefusal } from '../validation/checkpointAccuracy';
import { CHECKPOINT_MIN_SAMPLE, differenceText, resultsCsvDecimals, type CheckpointSample, type CheckpointSummary } from '../validation/checkpointTerrain';

/** One comparison as shown, with the tolerance it used. */
export interface CheckpointComparison {
  readonly samples: readonly CheckpointSample[];
  readonly summary: CheckpointSummary;
  readonly tolerance: number | null;
}

export interface CheckpointDialogInput {
  /** The terrain's horizontal coordinate system, e.g. "EPSG:26919". */
  readonly crsLabel: string;
  /** Unit symbol of the terrain's coordinates and heights, e.g. "m". */
  readonly unitLabel: string;
  readonly compare: (
    rows: readonly CheckpointRow[],
    tolerance: number | null,
    meaning: ReferenceUncertaintyMeaning,
  ) => CheckpointComparison;
  /** Writes the results; throws with the reason when it refuses. */
  readonly save: (comparison: CheckpointComparison) => void;
}

const ROLE_LABEL: Record<CheckpointRole, string> = {
  id: 'ID', x: 'X (easting)', y: 'Y (northing)', z: 'Surveyed Z', usage: 'Usage', stratum: 'Stratum', sigma: 'Reference uncertainty',
};
const REQUIRED: readonly CheckpointRole[] = ['x', 'y', 'z'];
const MEANINGS: ReadonlyArray<[ReferenceUncertaintyMeaning, string]> = [
  ['standard-deviation', 'Standard deviation (1σ)'],
  ['rmse', 'RMSE'],
  ['95-percent', '95 % figure'],
  ['manufacturer-bound', 'Manufacturer bound'],
  ['unknown', 'Not stated'],
];

const n = (v: number): string => v.toLocaleString('en-US');

/** "X (easting)", "X (easting) and Surveyed Z", "X (easting), Y (northing) and Surveyed Z". */
function listRoles(roles: readonly CheckpointRole[]): string {
  const names = roles.map((r) => ROLE_LABEL[r]);
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function field(label: string, input: HTMLElement): HTMLElement {
  return el('label', { className: 'olv-review-dialog-field' }, [el('span', { text: label }), input]);
}

function statsLine(s: AccuracyStats, u: string): string {
  const f = (v: number | null): string => (v === null ? 'n/a' : v.toFixed(3));
  const ci = s.biasCiLower !== null && s.biasCiUpper !== null ? ` (95 % interval ${f(s.biasCiLower)} to ${f(s.biasCiUpper)})` : '';
  const note = s.nmad === 0 && s.medianResidual !== null && s.maxAbsResidual !== null &&
    (s.maxAbsResidual > Math.abs(s.medianResidual) || (s.bias !== null && Math.abs(s.bias - s.medianResidual) > 1e-12 * Math.max(1, s.maxAbsResidual)))
    ? ' NMAD is zero even though the residuals vary.'
    : '';
  return `RMSE ${f(s.rmse)} ${u}, mean ${f(s.bias)} ${u}${ci}, median (nearest rank) ${f(s.medianResidual)} ${u}, NMAD (about the nearest-rank median) ${f(s.nmad)} ${u}, 95th percentile of |difference| ${f(s.p95AbsResidual)} ${u} (nearest rank).${note}`;
}

/**
 * The line for a refused figure. `lead` opens the line, `count` is the number
 * of checkpoints the figure was computed over and `over` names them.
 */
function refusalLine(r: CheckpointRefusal, lead: string, count: number, over: string): string {
  const ids = (r.offendingIds ?? []).slice(0, 5).join(', ');
  switch (r.reason) {
    case 'insufficient':
      return `${lead}: ${n(count)} ${over}, fewer than ${CHECKPOINT_MIN_SAMPLE}.`;
    case 'no-valid-residuals':
      return `${lead}: there are no ${over}.`;
    case 'duplicate-id':
      return `${lead}: checkpoint IDs repeat (${ids}).`;
    case 'leakage':
      return `${lead}: an independent checkpoint ID is also listed as control, registration, parameter tuning or manual correction (${ids}).`;
    case 'unknown-usage':
      return `${lead}: a line with an independent checkpoint ID states a usage that cannot be read (${ids}).`;
    case 'invalid-reference-sigma':
      return `${lead}: a reference uncertainty cannot be read (${ids}).`;
    case 'invalid-min-sample':
      return `${lead}: the minimum number of checkpoints is not a whole number of 1 or more.`;
    case 'invalid-ci-z':
      return `${lead}: the width of the interval on the mean is not a number above zero.`;
    case 'invalid-uncertainty-combination':
      return `${lead}: the reference uncertainty and the differences give a combined uncertainty that cannot be used.`;
  }
}

/** Refusals that leave it open whether the rows are independent, so no share of them is given either. */
const INDEPENDENCE_REFUSALS: ReadonlySet<CheckpointRefusal['reason']> = new Set(['duplicate-id', 'leakage', 'unknown-usage']);

/** The result lines shown after a comparison. */
export function checkpointSummaryLines(sum: CheckpointSummary, tolerance: number | null, u: string): string[] {
  const lines = [
    `Checkpoints in the file: ${n(sum.total)}. Not read: ${n(sum.rejected)}. Outside the terrain: ${n(sum.outside)}. Not independent: ${n(sum.notIndependent)}.`,
    `Independent checkpoints on the terrain: ${n(sum.eligible)}. With a height: ${n(sum.returned)}. Over a cell with no height: ${n(sum.nodata)}.`,
  ];
  if (sum.interpolated > 0) lines.push(`Of those with a height, ${n(sum.interpolated)} ${sum.interpolated === 1 ? 'is' : 'are'} on interpolated cells.`);
  const a = sum.accuracy;
  const noShare = tolerance !== null && a.status !== 'reported' && INDEPENDENCE_REFUSALS.has(a.reason);
  if (tolerance !== null && sum.withinTolerance !== null && !noShare) {
    lines.push(`Within ±${tolerance} ${u}: ${n(sum.withinTolerance)} of the ${n(sum.eligible)} independent checkpoints on the terrain.`);
  }
  if (a.status !== 'reported') {
    lines.push(refusalLine(a, noShare ? 'No accuracy figure and no share within the tolerance' : 'No accuracy figure', sum.returned, 'independent checkpoints with a height'));
    return lines;
  }
  lines.push(`Terrain minus survey over ${n(a.pooled.n)} checkpoints: ${statsLine(a.pooled, u)}`);
  if (a.strata.length > 1 || (a.strata.length === 1 && a.strata[0]!.stratum !== 'unstratified')) {
    for (const st of a.strata) {
      lines.push(st.status === 'reported'
        ? `${st.stratum} (${n(st.stats.n)}): ${statsLine(st.stats, u)}`
        : `${st.stratum} (${n(st.stats.n)}): fewer than ${CHECKPOINT_MIN_SAMPLE} checkpoints, no figure.`);
    }
  }
  const m = sum.measuredOnly;
  if (m === null) return lines;
  lines.push(m.status === 'reported'
    ? `Terrain minus survey over the ${n(m.pooled.n)} checkpoints on measured cells only: ${statsLine(m.pooled, u)}`
    : refusalLine(m, 'No figure over measured cells only', sum.measured, 'independent checkpoints with a height on measured cells'));
  if (tolerance !== null && sum.withinToleranceMeasured !== null) {
    lines.push(`Within ±${tolerance} ${u} on measured cells: ${n(sum.withinToleranceMeasured)} of the ${n(sum.measured)} independent checkpoints with a height on measured cells.`);
  }
  lines.push('Cells are interpolated where the scan has no ground returns, so checkpoints on measured cells and on interpolated cells sit on different ground. The gap between the two figures is not a measure of interpolation error.');
  return lines;
}

const statusText: Record<CheckpointSample['status'], string> = { returned: 'height', nodata: 'no height', outside: 'outside', rejected: 'not read' };

export function openCheckpointDialog(d: CheckpointDialogInput): void {
  const file = el('input', { type: 'file', ariaLabel: 'Checkpoint file' });
  file.accept = '.csv,.txt,.tsv,text/csv,text/plain';
  const status = el('div', { className: 'olv-review-dialog-note', ariaLabel: 'Checkpoint status' });
  const mapBox = el('div');
  const mapNote = el('div', { className: 'olv-review-dialog-note', ariaLabel: 'Column check' });
  const results = el('ul', { className: 'olv-ground-summary' });
  const tableBox = el('div', { className: 'olv-checkpoint-table' });
  const usageDefault = el('select', { className: 'olv-modal-input', ariaLabel: 'Usage of every checkpoint', title: 'Applies when the file has no usage column' });
  for (const [v, t] of [['', 'Not stated: kept out of the accuracy figures'], ['independent', 'Independent checkpoints']] as const) {
    const o = el('option', { text: t });
    o.value = v;
    usageDefault.append(o);
  }
  const meaning = el('select', { className: 'olv-modal-input', ariaLabel: 'Meaning of the reference uncertainty', title: 'What the uncertainty column states' });
  for (const [v, t] of MEANINGS) {
    const o = el('option', { text: t });
    o.value = v;
    if (v === 'unknown') o.selected = true;
    meaning.append(o);
  }
  const tolerance = el('input', { type: 'text', ariaLabel: `Tolerance in ${d.unitLabel} (optional)` });
  tolerance.inputMode = 'decimal';
  const compareBtn = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Compare', title: 'Place each checkpoint on the terrain and read the height of its cell' });
  const saveBtn = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Save results CSV', title: 'One row per checkpoint with its status and difference' });
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close the comparison' });
  compareBtn.disabled = true;
  saveBtn.disabled = true;

  /** The file whose table is loaded, kept together so a name never labels another file's rows. */
  let loaded: { readonly table: CheckpointTable; readonly name: string } | null = null;
  let selects: Partial<Record<CheckpointRole, HTMLSelectElement>> = {};
  let shown: CheckpointComparison | null = null;
  /** Bumped on every file choice and on close; a read whose number is not current is dropped. */
  let generation = 0;

  const clearResults = (): void => {
    shown = null;
    saveBtn.disabled = true;
    results.replaceChildren();
    tableBox.replaceChildren();
  };
  const mapping = (): CheckpointMapping => {
    const m: CheckpointMapping = {};
    for (const role of CHECKPOINT_ROLES) {
      const v = selects[role]?.value ?? '';
      if (v !== '') m[role] = Number(v);
    }
    return m;
  };
  /** Required roles set to a column another required role already uses. */
  const sharedColumns = (m: CheckpointMapping): CheckpointRole[] => {
    const set = REQUIRED.filter((r) => m[r] !== undefined);
    return set.filter((r) => set.some((o) => o !== r && m[o] === m[r]));
  };
  const syncMapping = (): void => {
    clearResults();
    const m = mapping();
    usageDefault.disabled = m.usage !== undefined;
    meaning.disabled = m.sigma === undefined;
    const shared = sharedColumns(m);
    mapNote.textContent = shared.length > 0
      ? `${listRoles(shared)} are set to the same column. Choose a separate column for each.`
      : '';
    compareBtn.disabled = !loaded || REQUIRED.some((r) => m[r] === undefined) || shared.length > 0;
  };

  file.addEventListener('change', () => {
    const gen = ++generation;
    const f = file.files?.[0];
    loaded = null;
    selects = {};
    mapBox.replaceChildren();
    mapNote.textContent = '';
    usageDefault.value = '';
    clearResults();
    compareBtn.disabled = true;
    if (!f) { status.textContent = ''; return; }
    status.textContent = 'Reading the file…';
    void f.text().then(
      (text) => {
        if (gen !== generation) return;
        const t = readCheckpointTable(text);
        if ('refusal' in t) { status.textContent = t.refusal; return; }
        loaded = { table: t, name: f.name };
        status.textContent = `${n(t.rows.length)} lines read from ${f.name}.`;
        const guess = guessCheckpointColumns(t.header);
        const rows: HTMLElement[] = [];
        for (const role of CHECKPOINT_ROLES) {
          const s = el('select', { className: 'olv-modal-input', ariaLabel: `Column for ${ROLE_LABEL[role]}`, title: `The file column that holds ${ROLE_LABEL[role].toLowerCase()}` });
          const none = el('option', { text: REQUIRED.includes(role) ? 'Choose a column' : 'Not in the file' });
          none.value = '';
          s.append(none);
          t.header.forEach((h, i) => {
            const o = el('option', { text: h || `Column ${i + 1}` });
            o.value = String(i);
            if (guess[role] === i) o.selected = true;
            s.append(o);
          });
          s.addEventListener('change', syncMapping);
          selects[role] = s;
          rows.push(field(ROLE_LABEL[role], s));
        }
        mapBox.replaceChildren(...rows);
        syncMapping();
      },
      () => {
        if (gen !== generation) return;
        status.textContent = 'The file could not be read.';
      },
    );
  });
  usageDefault.addEventListener('change', clearResults);
  meaning.addEventListener('change', clearResults);
  tolerance.addEventListener('input', clearResults);

  compareBtn.addEventListener('click', () => {
    clearResults();
    if (!loaded || sharedColumns(mapping()).length > 0) return;
    const tolText = tolerance.value.trim();
    const tol = tolText === '' ? null : Number(tolText);
    if (tol !== null && !(Number.isFinite(tol) && tol > 0)) { status.textContent = 'The tolerance must be a number above zero, or empty.'; return; }
    const rows = mapCheckpointRows(loaded.table, mapping(), usageDefault.value === '' ? null : (usageDefault.value as CheckpointUsage));
    try {
      const out = d.compare(rows, tol, meaning.value as ReferenceUncertaintyMeaning);
      const decimals = resultsCsvDecimals(tol);
      results.replaceChildren(...checkpointSummaryLines(out.summary, tol, d.unitLabel).map((t) => el('li', { text: t })));
      const first = out.samples.slice(0, 500);
      const head = el('tr', {}, ['Line', 'ID', 'Usage', 'Status', 'Cell', `Terrain − survey (${d.unitLabel})`].map((h) => el('th', { text: h })));
      const body = first.map((s) => el('tr', {}, [
        String(s.row.line), s.row.id, s.row.usage ?? `not read: ${s.row.usageText}`,
        s.status === 'rejected' ? `not read: ${s.row.problem ?? ''}` : statusText[s.status],
        s.provenance ?? '',
        differenceText(s, tol, decimals),
      ].map((v) => el('td', { text: v }))));
      tableBox.replaceChildren(el('table', {}, [el('thead', {}, [head]), el('tbody', {}, body)]),
        ...(out.samples.length > first.length ? [el('div', { className: 'olv-review-dialog-note', text: `First ${n(first.length)} of ${n(out.samples.length)} rows. The results CSV holds every row.` })] : []));
      shown = out;
      saveBtn.disabled = false;
      status.textContent = '';
    } catch (e) {
      clearResults();
      status.textContent = e instanceof Error ? e.message : String(e);
    }
  });

  const body = el('div', { className: 'olv-review-dialog' }, [
    el('div', { className: 'olv-review-dialog-note', text: `Checkpoints are compared with the terrain on screen. X, Y and Z must be in ${d.crsLabel}, in ${d.unitLabel}, with heights in the scan's vertical frame. Each checkpoint reads the height of the cell that contains it.` }),
    field('Checkpoint file (CSV)', file),
    status,
    mapBox,
    mapNote,
    field('Usage when the file has none', usageDefault),
    field('Reference uncertainty states', meaning),
    field(`Tolerance in ${d.unitLabel} (optional)`, tolerance),
    compareBtn,
    results,
    tableBox,
  ]);
  const handle = openModal({
    title: 'Checkpoints',
    body,
    footer: el('div', { className: 'olv-modal-actions' }, [close, saveBtn]),
    onClose: () => { generation++; },
  });
  close.addEventListener('click', () => { generation++; handle.close(); });
  saveBtn.addEventListener('click', () => {
    if (!shown) return;
    try {
      d.save(shown);
    } catch (e) {
      clearResults();
      status.textContent = e instanceof Error ? e.message : String(e);
    }
  });
}
