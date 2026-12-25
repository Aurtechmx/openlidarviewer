/**
 * checkpointDialog.ts: choose a checkpoint file and map its columns, or choose
 * survey points from a LandXML file, and compare them with the terrain on
 * screen. One file is loaded at a time.
 */
import { el, focusIfLost } from './dom';
import { openModal, type ModalHandle } from './Modal';
import { createPagedRows } from './pagedRows';
import { CHECKPOINT_ROLES, guessCheckpointColumns, isPastHeader, mapCheckpointRows, maybeSplitNumbers, pastHeaderFix, readCheckpointTable, REQUIRED_CHECKPOINT_ROLES as REQUIRED, sharedCheckpointColumns as sharedColumns, type CheckpointMapping, type CheckpointRole, type CheckpointRow, type CheckpointTable } from '../validation/checkpointCsv';
import type { CheckpointUsage, ReferenceUncertaintyMeaning, AccuracyStats, CheckpointRefusal } from '../validation/checkpointAccuracy';
import { CHECKPOINT_MIN_SAMPLE, differenceText, fixedText, isTolerance, resultsCsvDecimals, type CheckpointComparison, type CheckpointSample, type CheckpointSummary } from '../validation/checkpointTerrain';
import { lineList } from '../io/delimitedText';
import type { Outcome } from '../process/runRecord';
import type { SurveySource } from '../validation/landXmlRecord';
import { createSurveyPointsInput, type SurveyPointsOptions } from './surveyPointsInput';

/** The parts of a comparison the dialog shows. A save hands back the object Compare returned. */
type ShownComparison = Pick<CheckpointComparison, 'samples' | 'summary' | 'tolerance'>;

export interface CheckpointDialogInput {
  /** The terrain's horizontal coordinate system, e.g. "EPSG:26919". */
  readonly crsLabel: string;
  /** Unit symbol of the terrain's coordinates and heights, e.g. "m". */
  readonly unitLabel: string;
  readonly compare: (
    rows: readonly CheckpointRow[],
    tolerance: number | null,
    meaning: ReferenceUncertaintyMeaning,
    survey?: SurveySource,
  ) => ShownComparison;
  /** Takes survey points from a LandXML file as well. Absent: checkpoint tables only. */
  readonly survey?: SurveyPointsOptions;
  /** Writes the results; throws with the reason when it refuses. */
  readonly save: (comparison: ShownComparison) => void;
  /** Writes the version 2 CSV and its summary. Absent when there is nothing to write them. */
  readonly saveVersioned?: (comparison: ShownComparison, signal: AbortSignal) => Promise<Outcome<null>>;
  /** What the comparison takes as given about the file, stated before it is made. */
  readonly assumptions?: readonly string[];
  /** Returns what opens the review of the comparison shown, run once this dialog is closed; throws with the reason when it refuses. */
  readonly review?: (comparison: ShownComparison) => () => void;
  /** The comparison shown was cleared: its file, columns, settings or terrain changed. */
  readonly dropped?: () => void;
}

const ROLE_LABEL: Record<CheckpointRole, string> = {
  id: 'ID', x: 'X (easting)', y: 'Y (northing)', z: 'Surveyed Z', usage: 'Usage', stratum: 'Stratum', sigma: 'Reference uncertainty',
};
const MEANINGS: ReadonlyArray<[ReferenceUncertaintyMeaning, string]> = [
  ['standard-deviation', 'Standard deviation (1σ)'],
  ['rmse', 'RMSE'],
  ['95-percent', '95 % figure'],
  ['manufacturer-bound', 'Manufacturer bound'],
  ['unknown', 'Not stated'],
];

const MEANING_TITLE = 'What the uncertainty column states';

const n = (v: number): string => v.toLocaleString('en-US');

/** "X (easting)", "X (easting) and Surveyed Z", "X (easting), Y (northing) and Surveyed Z". */
export function listRoles(roles: readonly CheckpointRole[]): string {
  const names = roles.map((r) => ROLE_LABEL[r]);
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export function field(label: string, input: HTMLElement): HTMLElement {
  return el('label', { className: 'olv-review-dialog-field' }, [el('span', { text: label }), input]);
}

/** The column choices of a checkpoint file, one per role, starting from the guess its header gives. */
export interface CheckpointColumns {
  readonly fields: readonly HTMLElement[];
  readonly mapping: () => CheckpointMapping;
}

export function checkpointColumns(header: readonly string[], onChange: () => void): CheckpointColumns {
  const guess = guessCheckpointColumns(header);
  const selects = CHECKPOINT_ROLES.map((role) => {
    const s = el('select', { className: 'olv-modal-input', ariaLabel: `Column for ${ROLE_LABEL[role]}`, title: `The file column that holds ${ROLE_LABEL[role].toLowerCase()}` });
    const none = el('option', { text: REQUIRED.includes(role) ? 'Choose a column' : 'Not in the file' });
    none.value = '';
    s.append(none);
    header.forEach((h, i) => {
      const o = el('option', { text: h || `Column ${i + 1}` });
      o.value = String(i);
      if (guess[role] === i) o.selected = true;
      s.append(o);
    });
    s.addEventListener('change', onChange);
    return [role, s] as const;
  });
  return {
    fields: selects.map(([role, s]) => field(ROLE_LABEL[role], s)),
    mapping: () => {
      const m: CheckpointMapping = {};
      for (const [role, { value }] of selects) if (value !== '') m[role] = Number(value);
      return m;
    },
  };
}

/** The usage given to a file with no usage column, and what its uncertainty column states. */
export function checkpointReadingSelects(): { readonly usageDefault: HTMLSelectElement; readonly meaning: HTMLSelectElement } {
  const usageDefault = el('select', { className: 'olv-modal-input', ariaLabel: 'Usage of every checkpoint', title: 'Applies when the file has no usage column' });
  for (const [v, t] of [['', 'Not stated: kept out of the accuracy figures'], ['independent', 'Independent checkpoints']] as const) {
    const o = el('option', { text: t });
    o.value = v;
    usageDefault.append(o);
  }
  const meaning = el('select', { className: 'olv-modal-input', ariaLabel: 'Meaning of the reference uncertainty', title: MEANING_TITLE });
  for (const [v, t] of MEANINGS) {
    const o = el('option', { text: t });
    o.value = v;
    if (v === 'unknown') o.selected = true;
    meaning.append(o);
  }
  return { usageDefault, meaning };
}

function statsLine(s: AccuracyStats, u: string): string {
  const f = (v: number | null): string => (v === null ? 'n/a' : fixedText(v, 3));
  const ci = s.biasCiLower !== null && s.biasCiUpper !== null ? ` (95 % interval ${f(s.biasCiLower)} to ${f(s.biasCiUpper)})` : '';
  const note = s.nmad === 0 && s.medianResidual !== null && s.maxAbsResidual !== null &&
    (s.maxAbsResidual > Math.abs(s.medianResidual) || (s.bias !== null && Math.abs(s.bias - s.medianResidual) > 1e-12 * Math.max(1, s.maxAbsResidual)))
    ? ' NMAD is zero even though the residuals vary.'
    : '';
  return `RMSE ${f(s.rmse)} ${u}, mean ${f(s.bias)} ${u}${ci}, median (nearest rank) ${f(s.medianResidual)} ${u}, NMAD (about the nearest-rank median) ${f(s.nmad)} ${u}, 95th percentile of |difference| ${f(s.p95AbsResidual)} ${u} (nearest rank).${note}`;
}

/**
 * The line for a refused figure. `lead` opens the line, `count` is the number
 * of checkpoints the figure was computed over and `over` names them. `points`
 * is set when they come from a survey file, whose points have roles.
 */
function refusalLine(r: CheckpointRefusal, lead: string, count: number, over: string, points: boolean): string {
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
      return points
        ? `${lead}: a point with no role has the ID of an independent checkpoint (${ids}).`
        : `${lead}: a line with an independent checkpoint ID states a usage that cannot be read (${ids}).`;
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

/** The result lines shown after a comparison. `points` is set when the checkpoints come from a survey file. */
export function checkpointSummaryLines(sum: CheckpointSummary, tolerance: number | null, u: string, points = false): string[] {
  const dispute = sum.toleranceDispute;
  const lines = [
    `Checkpoints in the file: ${n(sum.total)}. Not read: ${n(sum.rejected)}. Outside the terrain: ${n(sum.outside)}. Not independent: ${n(sum.notIndependent)}.`,
    `${dispute ? 'Checkpoints declared independent' : 'Independent checkpoints'} on the terrain: ${n(sum.eligible)}. With a height: ${n(sum.returned)}. Over a cell with no height: ${n(sum.nodata)}.`,
  ];
  if (sum.interpolated > 0) lines.push(`Of those with a height, ${n(sum.interpolated)} ${sum.interpolated === 1 ? 'is' : 'are'} on interpolated cells.`);
  const a = sum.accuracy;
  const noShare = tolerance === null ? null : dispute;
  const sameReason = noShare !== null && a.status !== 'reported' && a.reason === noShare.reason;
  if (tolerance !== null && sum.withinTolerance !== null && sum.eligible > 0 && !noShare) {
    const k = sum.withinByRounding;
    const [are, counted] = k === 1 ? ['is', 'counts'] : ['are', 'count'];
    const rounding = k > 0 ? ` ${n(k)} of these ${are} past the tolerance only by the rounding of the heights and ${counted} as within it.` : '';
    lines.push(`Within ±${tolerance} ${u}: ${n(sum.withinTolerance)} of the ${n(sum.eligible)} independent checkpoints on the terrain.${rounding}`);
  }
  if (noShare && !sameReason) lines.push(refusalLine(noShare, 'No share within the tolerance', sum.eligible, 'independent checkpoints on the terrain', points));
  if (a.status !== 'reported') {
    lines.push(sameReason
      ? refusalLine(noShare, 'No accuracy figure and no share within the tolerance', sum.returned, 'independent checkpoints with a height', points)
      : refusalLine(a, 'No accuracy figure', sum.returned, 'independent checkpoints with a height', points));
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
    : refusalLine(m, 'No figure over measured cells only', sum.measured, 'independent checkpoints with a height on measured cells', points));
  if (tolerance !== null && sum.withinToleranceMeasured !== null && !noShare) {
    lines.push(`Within ±${tolerance} ${u} on measured cells: ${n(sum.withinToleranceMeasured)} of the ${n(sum.measured)} independent checkpoints with a height on measured cells.`);
  }
  lines.push('Cells are interpolated where the scan has no ground returns, so checkpoints on measured cells and on interpolated cells sit on different ground. The gap between the two figures is not a measure of interpolation error.');
  return lines;
}

/** The lines of a file with more fields than its header names, by number. */
const pastHeaderLines = (table: CheckpointTable): number[] => table.rows.filter((r) => isPastHeader(table, r.fields)).map((r) => r.line);

/** What to check in a file before it is compared, or '': the lines that are not read, and the values that may be one number split in two. */
export function columnNotes(table: CheckpointTable, mapping: CheckpointMapping): string {
  const notes: string[] = [];
  const past = pastHeaderLines(table);
  if (past.length > 0) {
    const which = past.length === 1 ? `Line ${past[0]} is not read: it has` : `${n(past.length)} lines are not read (lines ${lineList(past)}): they have`;
    notes.push(`${which} more fields than the header names. ${pastHeaderFix(table)}`);
  }
  const split = maybeSplitNumbers(table, mapping);
  const [pair] = split;
  if (pair) {
    const { line, first, next } = pair;
    const which = split.length === 1 ? `Line ${line} has ${first},${next}` : `${n(split.length)} lines have a pair such as ${first},${next} on line ${line}`;
    notes.push(`${which}, read as ${first} and then ${next}. If that is one number, write it with no comma inside, such as 100.75 or 1250.5.`);
  }
  return notes.join(' ');
}

/** What the two downloads and the share count, shown under the results. */
const DENOMINATOR_NOTE = 'The share within the tolerance counts every independent checkpoint on the terrain, with or without a height. In the results CSV, eligible counts only those with a height.';
const ZIP_TITLE = 'checkpoint-v2.csv, one row per checkpoint at full precision, and summary.json with the counts and figures. The summary holds no checkpoint IDs or coordinates.';
const SURVEY_ZIP_TITLE = `${ZIP_TITLE} survey-points.json holds what the LandXML file declares, what was confirmed, and each point as written.`;

const COMPARE_TITLE = 'Place each checkpoint on the terrain and read the height of its cell';

const statusText: Record<CheckpointSample['status'], string> = { returned: 'height', nodata: 'no height', outside: 'outside', rejected: 'not read' };

/** Opens the dialog. The returned function opens it again as it was left; `from` takes the focus back when it closes. */
export function openCheckpointDialog(d: CheckpointDialogInput): (from: HTMLElement | null) => void {
  const file = el('input', { type: 'file', ariaLabel: 'Checkpoint file' });
  file.accept = '.csv,.txt,.tsv,text/csv,text/plain';
  const status = el('div', { className: 'olv-review-dialog-note', ariaLabel: 'Checkpoint status' });
  status.setAttribute('role', 'status');
  /** State the outcome of a button press. The status sits above the settings, so it is scrolled into view. */
  const say = (text: string): void => {
    status.textContent = text;
    status.scrollIntoView?.({ block: 'nearest' });
  };
  const mapBox = el('div');
  const mapNote = el('div', { className: 'olv-review-dialog-note', ariaLabel: 'Column check' });
  const results = el('ul', { className: 'olv-ground-summary' });
  const tableBox = el('div');
  const { usageDefault, meaning } = checkpointReadingSelects();
  const tolerance = el('input', { type: 'text', ariaLabel: `Tolerance in ${d.unitLabel} (optional)` });
  tolerance.inputMode = 'decimal';
  const compareBtn = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Compare', title: COMPARE_TITLE });
  const saveBtn = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Save results CSV', title: 'One row per checkpoint with its status and difference' });
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close the comparison' });
  const zipBtn = d.saveVersioned ? el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Save CSV and summary (ZIP)', title: 'Press Compare first' }) : null;
  const reviewBtn = d.review ? el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Review on scan', title: 'Press Compare first' }) : null;
  const denominator = el('div', { className: 'olv-review-dialog-note' });
  compareBtn.disabled = true;
  /** The save of a ZIP that has not settled. */
  let saving: AbortController | null = null;
  const stopSaving = (): void => {
    saving?.abort();
    saving = null;
  };
  const allowSaves = (on: boolean): void => {
    saveBtn.disabled = !on;
    if (reviewBtn) {
      reviewBtn.disabled = !on;
      reviewBtn.title = on ? 'List every checkpoint beside the scan, with a marker at each one' : 'Press Compare first';
    }
    if (!zipBtn) return;
    zipBtn.disabled = !on;
    const title = survey?.loaded() ? SURVEY_ZIP_TITLE : ZIP_TITLE;
    zipBtn.title = on ? title : 'Press Compare first';
  };
  const survey = d.survey ? createSurveyPointsInput(d.survey, {
    chosen: () => {
      file.value = '';
      forgetTable();
      meaning.value = 'unknown';
      syncCompare();
    },
    changed: () => {
      clearResults();
      syncCompare();
    },
    say: (text) => { status.textContent = text; },
  }) : null;
  allowSaves(false);

  /** The file whose table is loaded, kept together so a name never labels another file's rows. */
  let loaded: { readonly table: CheckpointTable; readonly name: string } | null = null;
  let columns: CheckpointColumns | null = null;
  let shown: ShownComparison | null = null;
  /** Bumped on every file choice and on close; a read whose number is not current is dropped. */
  let generation = 0;

  const clearResults = (): void => {
    if (shown) d.dropped?.();
    shown = null;
    if (saving) status.textContent = '';
    stopSaving();
    allowSaves(false);
    denominator.textContent = '';
    results.replaceChildren();
    tableBox.replaceChildren();
  };
  const mapping = (): CheckpointMapping => columns?.mapping() ?? {};
  /** Turn Compare on or off for the file that is loaded, with the reason while it is off. */
  const syncCompare = (): void => {
    const points = survey?.loaded() ?? false;
    tableNotes.hidden = points;
    usageField.hidden = points;
    if (survey && points) {
      const why = survey.refusal();
      meaning.disabled = !survey.hasUncertainty();
      meaning.title = meaning.disabled ? 'The file gives no standard error of its elevations' : 'What the standard errors of the file state';
      mapNote.textContent = '';
      compareBtn.disabled = why !== null;
      compareBtn.title = why ?? COMPARE_TITLE;
      return;
    }
    compareBtn.title = COMPARE_TITLE;
    const m = mapping();
    usageDefault.disabled = m.usage !== undefined;
    meaning.disabled = m.sigma === undefined;
    meaning.title = MEANING_TITLE;
    const shared = sharedColumns(m);
    mapNote.textContent = shared.length > 0
      ? `${listRoles(shared)} are set to the same column. Choose a separate column for each.`
      : loaded ? columnNotes(loaded.table, m) : '';
    compareBtn.disabled = !loaded || REQUIRED.some((r) => m[r] === undefined) || shared.length > 0;
  };
  const syncMapping = (): void => {
    clearResults();
    syncCompare();
  };
  /** Drop the table that is loaded and any read of one that has not ended. */
  const forgetTable = (): void => {
    generation++;
    loaded = null;
    columns = null;
    mapBox.replaceChildren();
    mapNote.textContent = '';
    usageDefault.value = '';
    clearResults();
    compareBtn.disabled = true;
  };

  file.addEventListener('change', () => {
    forgetTable();
    const gen = generation;
    const f = file.files?.[0];
    if (survey) {
      if (survey.loaded()) meaning.value = 'unknown';
      survey.clear();
      syncCompare();
    }
    if (!f) { status.textContent = ''; return; }
    status.textContent = 'Reading the file…';
    void f.text().then(
      (text) => {
        if (gen !== generation) return;
        const t = readCheckpointTable(text);
        if ('refusal' in t) { status.textContent = t.refusal; return; }
        loaded = { table: t, name: f.name };
        status.textContent = `${n(t.rows.length - pastHeaderLines(t).length)} lines read from ${f.name}.`;
        columns = checkpointColumns(t.header, syncMapping);
        mapBox.replaceChildren(...columns.fields);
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
    const points = survey?.loaded() ? survey : null;
    if (points ? points.refusal() !== null : !loaded || sharedColumns(mapping()).length > 0) return;
    const tolText = tolerance.value.trim();
    const tol = tolText === '' ? null : Number(tolText);
    if (tol !== null && !isTolerance(tol)) { status.textContent = 'The tolerance must be a number above zero, or empty.'; return; }
    const states = meaning.value as ReferenceUncertaintyMeaning;
    try {
      const from = points?.read(states);
      const usage = usageDefault.value === '' ? null : (usageDefault.value as CheckpointUsage);
      const out = from
        ? d.compare(from.rows, tol, states, from.source)
        : d.compare(mapCheckpointRows(loaded!.table, mapping(), usage), tol, states);
      const decimals = resultsCsvDecimals(tol);
      results.replaceChildren(...checkpointSummaryLines(out.summary, tol, d.unitLabel, points !== null).map((t) => el('li', { text: t })));
      const sheet = createPagedRows({
        head: [points ? 'Point' : 'Line', 'ID', 'Usage', 'Status', 'Cell', `Terrain − survey (${d.unitLabel})`],
        row: (i) => {
          const s = out.samples[i]!;
          return el('tr', {}, [
            String(s.row.line), s.row.id, s.row.usage ?? `not read: ${s.row.usageText}`,
            s.status === 'rejected' ? `not read: ${s.row.problem ?? ''}` : statusText[s.status],
            s.provenance ?? '',
            differenceText(s, tol, decimals),
          ].map((v) => el('td', { text: v })));
        },
      });
      sheet.setRows(out.samples.map((_, i) => i));
      tableBox.replaceChildren(sheet.element);
      denominator.textContent = DENOMINATOR_NOTE;
      shown = out;
      allowSaves(true);
      status.textContent = '';
      results.scrollIntoView?.({ block: 'start' });
    } catch (e) {
      clearResults();
      say(e instanceof Error ? e.message : String(e));
    }
  });

  const usageField = field('Usage when the file has none', usageDefault);
  /** What a checkpoint table is taken to hold. It is hidden for a LandXML file, whose frame the operator confirms. */
  const tableNotes = el('div', { className: 'olv-review-dialog-notes' }, [
    el('div', { className: 'olv-review-dialog-note', text: `Checkpoints are compared with the terrain on screen. X, Y and Z must be in ${d.crsLabel}, in ${d.unitLabel}, with heights in the scan's vertical frame. Each checkpoint reads the height of the cell that contains it.` }),
    ...(d.assumptions ?? []).map((text) => el('div', { className: 'olv-review-dialog-note', text })),
    ...(survey ? [el('div', { className: 'olv-review-dialog-note', text: 'This applies to a CSV file. Survey points in LandXML can be in metres, international feet or US survey feet, and you confirm their frame once the file is read.' })] : []),
  ]);
  const body = el('div', { className: 'olv-review-dialog' }, [
    tableNotes,
    field('Checkpoint file (CSV)', file),
    ...(survey ? [field('Or survey points (LandXML)', survey.file), survey.cancel] : []),
    status,
    mapBox,
    mapNote,
    ...(survey ? [survey.element] : []),
    usageField,
    field('Reference uncertainty states', meaning),
    field(`Tolerance in ${d.unitLabel} (optional)`, tolerance),
    compareBtn,
    results,
    tableBox,
    denominator,
  ]);
  const footer = el('div', { className: 'olv-modal-actions' }, [close, saveBtn, ...(zipBtn ? [zipBtn] : []), ...(reviewBtn ? [reviewBtn] : [])]);
  let handle: ModalHandle | null = null;
  /** Takes the focus when the control the dialog was opened again from is gone. */
  const opener = typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null);
  const open = (from: HTMLElement | null): void => {
    if (handle) return;
    handle = openModal({
      title: 'Checkpoints',
      body,
      footer,
      returnFocusTo: from,
      onClose: () => {
        handle = null;
        generation++;
        survey?.stop();
        if (saving) status.textContent = '';
        stopSaving();
        if (shown) allowSaves(true);
        if (from && opener) focusIfLost(opener);
      },
    });
  };
  open(null);
  close.addEventListener('click', () => { generation++; handle?.close(); });
  reviewBtn?.addEventListener('click', () => {
    if (!shown || !d.review) return;
    try {
      const show = d.review(shown);
      handle?.close();
      show();
    } catch (e) {
      clearResults();
      say(e instanceof Error ? e.message : String(e));
    }
  });
  saveBtn.addEventListener('click', () => {
    if (!shown) return;
    try {
      d.save(shown);
    } catch (e) {
      clearResults();
      say(e instanceof Error ? e.message : String(e));
    }
  });
  zipBtn?.addEventListener('click', () => {
    if (!shown || !d.saveVersioned || saving) return;
    const run = new AbortController();
    saving = run;
    say('Preparing the ZIP…');
    zipBtn.disabled = true;
    zipBtn.title = 'Preparing the ZIP';
    void d.saveVersioned(shown, run.signal).then((r) => {
      if (saving !== run) return;
      saving = null;
      if (r.state === 'stale') clearResults();
      else allowSaves(true);
      say(r.state === 'ready' ? ['ZIP saved.', ...r.warnings].join(' ') : r.detail);
    });
  });
  return open;
}
