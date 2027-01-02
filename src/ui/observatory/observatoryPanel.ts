/**
 * observatoryPanel.ts — OB-UI-01's five sections (Sources, Evidence, Shadow,
 * Planning, Record), lazily loaded behind the `analyse.observatory` command
 * (ASK O9-2: one panel, one chunk, five sections together — not five
 * sub-chunks).
 *
 * UI ONLY (ASK O9-1): this module never calls into `src/observation` itself.
 * It renders whatever `ObservatoryRunnerState` it is given and asks the
 * runner (`src/app/observatoryRunner.ts`) to run again; the science and the
 * run lifecycle live entirely on that side of the seam.
 *
 * WORDING (OB-UI-05): every string this file writes into the DOM avoids
 * "probability", "confidence", "accuracy", "optimal", "guaranteed",
 * "complete coverage" and "free space" (outside the one definitional
 * sentence that equates it with OBSERVED_EMPTY) — `tests/observatoryPanelWording.test.ts`
 * renders this panel and asserts it.
 */
import { sourceCreditsOf } from '../../model/sourceCredit';
import { showRunCard } from '../runCard';
import { el } from '../dom';
import type { ModalHandle } from '../Modal';
import { openLabSurface } from '../labSurface';
import type { ObservatoryNoReturnEvidence } from '../../app/observatoryFromCloud';
import { DEFAULT_VOXEL_EDGE, type ObservatoryRunner, type ObservatoryRunnerState } from '../../app/observatoryRunner';
import { originChip, basisChip, suggestedStationChip, type ObservatoryBasis } from './stateChip';
import type { ObservationRunRecord } from '../../observation/runRecord';
import type { ObservationState } from '../../observation/types';
import type { StationPlanningResult } from '../../observation/stationSuggestion';
import type { CandidateGainTerms } from '../../observation/coverageGain';
import type { ObservatoryOverlayHost } from '../../render/ObservatoryOverlay';
import { triggerDownload } from '../../io/download';
import { announcePolite } from '../politeAnnounce';
import { loadObservatoryOverlay, loadObservatoryPackage } from '../../lazyChunks';
import { sourceDigestOf } from '../../export/exportDigests';
import { sourceDigestReady } from '../../io/sourceFiles';
import { appToast } from '../panelChrome';
import { howToRead, labHeader, methodDetails } from '../labGuide';
import { NEEDS_STATIONS, OBSERVATION_PLAIN } from '../../process/labGuideCopy';

/** Plain lines beside the Observatory's evidence counts. */
export const OBSERVATORY_HOW_TO_READ: readonly string[] = [
  'Each count is a number of small cubes (voxels) in the scan area.',
  'Shadowed cubes sit behind something the scanner hit, so no setup saw them.',
  'Planning below suggests where another setup would see the most of what is hidden.',
];

export interface ObservatoryPanelInput {
  readonly runner: ObservatoryRunner;
  /** Scene membership for the shadow-voxel overlay, `Viewer.derivedLayerHost()`. Omitted ⇒ the overlay is simply not drawn; the panel's own counts still show. */
  readonly overlayHost: ObservatoryOverlayHost | null;
  /** WORLD → LOCAL (render) frame offset, i.e. `cloud.sourceOrigin`, so the overlay draws in the same recentred frame the scan itself renders in. */
  readonly worldToLocal: (p: readonly [number, number, number]) => readonly [number, number, number];
  /** The voxel edge chosen before the next run, in source units; null or omitted uses the runner's own default. */
  readonly voxelEdge?: number | null;
  /** Told whenever the field commits a new choice (or clears back to the default). */
  readonly onVoxelEdgeChange?: (edge: number | null) => void;
  /** Metres per source unit of the scan, or null when it has none; names the unit of the voxel edge. */
  readonly metresPerUnit?: () => number | null;
}

/** The voxel-edge field's accepted range, in the unit the field names, one voxel cube's side length. */
export const VOXEL_EDGE_MIN_METRES = 0.05;
export const VOXEL_EDGE_MAX_METRES = 10;

/** The unit the voxel edge is named in. */
export type VoxelEdgeUnit = 'm' | 'source units';

/** The edge is a length in source units, so it is in metres only when the scan is (not feet, an unknown unit or a Mercator grid). */
export const voxelEdgeUnit = (metresPerUnit: number | null): VoxelEdgeUnit => (metresPerUnit === 1 ? 'm' : 'source units');

let fieldSeq = 0;

/**
 * Parse one voxel-edge field entry. Empty keeps the default, with no error
 * shown. Zero, negative, non-numeric or out-of-range entries are rejected
 * back to the default, with a short reason to show under the field.
 */
export function resolveVoxelEdgeInput(raw: string, unit: VoxelEdgeUnit = 'm'): { readonly value: number | null; readonly error: string | null } {
  const trimmed = raw.trim();
  if (trimmed === '') return { value: null, error: null };
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < VOXEL_EDGE_MIN_METRES || n > VOXEL_EDGE_MAX_METRES) {
    return {
      value: null,
      error: `Enter a voxel edge from ${VOXEL_EDGE_MIN_METRES} to ${VOXEL_EDGE_MAX_METRES} ${unit}. Using the default, ${DEFAULT_VOXEL_EDGE} ${unit}.`,
    };
  }
  return { value: n, error: null };
}

/** The voxel-edge field: label, number input, and an error line shown only on a rejected entry. */
function voxelEdgeField(current: number | null, onChange: (edge: number | null) => void, disabled: boolean, unit: VoxelEdgeUnit): HTMLElement {
  const id = `olv-observatory-voxel-edge-${++fieldSeq}`;
  const input = el('input', {
    className: 'olv-observatory-voxel-edge-input',
    type: 'number',
    ariaLabel: `Voxel edge (${unit})`,
    tip: `Side length of one voxel cube, in ${unit === 'm' ? 'metres' : unit}. Default ${DEFAULT_VOXEL_EDGE} ${unit}.`,
  }) as HTMLInputElement;
  input.id = id;
  input.step = '0.05';
  input.min = String(VOXEL_EDGE_MIN_METRES);
  input.max = String(VOXEL_EDGE_MAX_METRES);
  input.placeholder = String(DEFAULT_VOXEL_EDGE);
  input.value = current !== null ? String(current) : '';
  input.disabled = disabled;
  const label = el('label', { className: 'olv-render-label', text: `Voxel edge (${unit})` });
  label.htmlFor = id;
  const error = el('p', { className: 'olv-observatory-voxel-edge-error' });
  input.addEventListener('change', () => {
    const result = resolveVoxelEdgeInput(input.value, unit);
    error.textContent = result.error ?? '';
    if (result.error) input.value = '';
    onChange(result.value);
  });
  return el('div', { className: 'olv-observatory-voxel-edge' }, [label, input, error]);
}

function sectionCard(title: string, body: HTMLElement): HTMLElement {
  return el('section', { className: 'olv-observatory-section' }, [
    el('h3', { className: 'olv-observatory-section-title', text: title }),
    body,
  ]);
}

function sourcesSection(record: ObservationRunRecord | null): HTMLElement {
  const body = el('div', { className: 'olv-observatory-sources' });
  if (!record) {
    body.append(el('p', { text: 'No run yet.' }));
  } else {
    for (const station of record.stations) {
      const row = el('div', { className: 'olv-observatory-station-row' });
      row.append(el('span', { className: 'olv-observatory-station-id', text: station.id }));
      row.append(originChip(station.originStatus as Parameters<typeof originChip>[0]));
      row.append(basisChip(record.source.basis as ObservatoryBasis));
      body.append(row);
    }
    body.append(el('p', {
      className: 'olv-observatory-marker-key',
      text: 'In 3D: a solid blue diamond marks each observed source station; a hollow dashed orange ring marks each suggested station, which was not observed.',
    }));
  }
  return sectionCard('Sources', body);
}

/** One line on the no-return evidence a run read from the file's own acquisition grid. */
export function noReturnEvidenceText(evidence: ObservatoryNoReturnEvidence | undefined): string {
  const withheld = evidence?.withheldCount ?? 0;
  const cells = `${withheld}${evidence?.rayCount ? ' more' : ''} fired ${withheld === 1 ? 'direction' : 'directions'} with no return`;
  const left = withheld > 0 ? `${cells} in the file ${withheld === 1 ? 'is' : 'are'} not counted, because the scan grid does not give ${withheld === 1 ? 'its angle' : 'their angles'} closely enough.` : '';
  if (!evidence || evidence.rayCount === 0) return `No-return evidence: ${left || 'not in the file.'}`;
  const grids = evidence.stationCount === 1 ? '1 station grid' : `${evidence.stationCount} station grids`;
  return `No-return evidence: ${evidence.rayCount} fired directions with no return, from ${grids} in the file. `
    + `No maximum range is read from the file, so these rays mark directions only and never mark a voxel as empty.${left ? ` ${left}` : ''}`;
}

function evidenceSection(record: ObservationRunRecord | null, noReturn?: ObservatoryNoReturnEvidence): HTMLElement {
  const body = el('div', { className: 'olv-observatory-evidence' });
  if (!record) {
    body.append(el('p', { text: 'No run yet.' }));
  } else {
    const list = el('ul', { className: 'olv-observatory-state-counts' });
    // A plain label for each state, with its code and count kept for experts.
    for (const [state, count] of Object.entries(record.stateCounts)) {
      list.append(el('li', {}, [
        el('span', { className: 'olv-observatory-state-plain', text: OBSERVATION_PLAIN[state] ?? state }),
        el('span', { className: 'olv-observatory-state-code', text: `${state}: ${count}` }),
      ]));
    }
    body.append(howToRead(OBSERVATORY_HOW_TO_READ), list);
    body.append(el('p', { className: 'olv-observatory-no-return', text: noReturnEvidenceText(noReturn) }));
  }
  return sectionCard('Evidence', body);
}

/**
 * OB-PR-02's slice control: one level slider for the empty-space slice plane.
 * The legend and the slider's starting level are filled in once the overlay
 * chunk has drawn the plane (`drawOverlay`).
 */
function sliceControl(nz: number, onLevel: ((iz: number) => void) | undefined): HTMLElement {
  const box = el('div', { className: 'olv-observatory-slice' });
  box.append(el('p', { text: 'Slice plane: one voxel level through the field, drawn in 3D.' }));
  box.append(el('p', { className: 'olv-observatory-slice-legend', text: '' }));
  const label = el('span', { className: 'olv-observatory-slice-label', text: `Level 1 of ${nz}` });
  const slider = el('input', { className: 'olv-observatory-slice-level', type: 'range', ariaLabel: 'Slice level' });
  slider.setAttribute('min', '0');
  slider.setAttribute('max', String(Math.max(0, nz - 1)));
  slider.setAttribute('step', '1');
  slider.addEventListener('input', () => {
    const iz = Number((slider as HTMLInputElement).value);
    label.textContent = `Level ${iz + 1} of ${nz}`;
    onLevel?.(iz);
  });
  box.append(label, slider);
  return box;
}

function shadowSection(record: ObservationRunRecord | null, nz = 0, onLevel?: (iz: number) => void): HTMLElement {
  const body = el('div', { className: 'olv-observatory-shadow' });
  if (!record || !record.frontier) {
    body.append(el('p', { text: 'No run yet.' }));
  } else {
    const f = record.frontier;
    body.append(el('p', { text: `Frontier voxels: ${f.frontierVoxelCount}` }));
    body.append(el('p', { text: `Shadowed voxels: ${record.stateCounts.SHADOWED}` }));
    body.append(el('p', { text: `Not addressed: ${record.stateCounts.UNADDRESSED}` }));
    body.append(el('p', { text: f.areaSquareMetres != null ? `Frontier area: ${f.areaSquareMetres.toFixed(2)} m²` : `Frontier area: unresolved (${record.source.metresWithheld ?? 'unknown linear unit'})` }));
    if (nz > 0) body.append(sliceControl(nz, onLevel));
  }
  return sectionCard('Shadow', body);
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/** OB-UI-04's candidate probe: every Coverage Gain term, one line. */
export function candidateTermsText(t: CandidateGainTerms, redundancyWeight: number): string {
  const c = t.weightedCounts;
  return `weighted sum ${fmt(t.weightedVisibilitySum)} − ${redundancyWeight} × ${t.redundantCount} revisited = gain ${fmt(t.gain)}; `
    + `visible ${t.visibleVoxelCount}: shadowed ${c.SHADOWED}, not addressed ${c.UNADDRESSED}, fired, no return ${c.NO_RETURN_PATH}, `
    + `conflict ${c.CONFLICT}, weak surface ${c.WEAK_SURFACE}, not read in this load ${t.excludedVoxelCount}`;
}

function planningSection(record: ObservationRunRecord | null, planning: StationPlanningResult | null | undefined): HTMLElement {
  const body = el('div', { className: 'olv-observatory-planning' });
  if (!record || !planning) {
    body.append(el('p', { text: record ? 'Coverage Gain was not run for this field.' : 'No run yet.' }));
    return sectionCard('Planning', body);
  }
  const unit = record.source.metresPerUnit != null ? 'm' : 'source units';
  const perUnit = record.source.metresPerUnit ?? 1;
  const len = (v: number): string => `${(v * perUnit).toFixed(2)} ${unit}`;
  const m = planning.instrumentModel;
  const authority = planning.authority;
  body.append(el('p', {
    className: 'olv-observatory-planning-authority',
    text: authority.authority === 'preview'
      ? `Authority: preview (${authority.reasons.join('; ')})`
      : 'Authority: measured',
  }));
  body.append(el('p', {
    text: `Instrument model: height ${len(m.heightAboveSurface)}, range ${len(m.minRange)} to ${len(m.maxRange)}, `
      + `vertical field of view ${m.verticalFieldOfViewDegrees}°, planning step ${m.angularStepDegrees}° (${planning.planningRayCount} rays per candidate)`,
  }));
  body.append(el('p', {
    text: `Candidates: ${planning.candidates.length} scored (${planning.qualifyingCount} qualifying, cap ${planning.candidateCap}, ${planning.droppedByCap} dropped by the cap)`,
  }));
  body.append(el('p', { text: `Not read in this load: ${planning.notReadVoxelCount} voxel(s), weight 0` }));

  const s = planning.suggestion;
  const list = el('ol', { className: 'olv-observatory-suggestions' });
  s.selectedCandidateIndices.forEach((index, rank) => {
    const c = planning.candidates.find((k) => k.candidateIndex === index)!;
    const row = el('li', { className: 'olv-observatory-suggestion' });
    row.append(suggestedStationChip());
    row.append(el('span', { text: ` ${planning.label} ${rank + 1}: candidate ${index} at (${c.position.map((v) => v.toFixed(2)).join(', ')}), gain ${fmt(s.gainAtSelection[rank]!)}` }));
    row.append(el('p', { className: 'olv-observatory-candidate-terms', text: candidateTermsText(s.termsAtSelection[rank]!, planning.parameters.redundancyWeight) }));
    list.append(row);
  });
  if (s.selectedCandidateIndices.length === 0) {
    body.append(el('p', {
      text: s.stopReason === 'no-candidates'
        ? 'No suggested station: no level, clear surface voxel qualified as a candidate.'
        : 'No suggested station: no candidate adds coverage to this field.',
    }));
  } else {
    body.append(list);
  }
  if (s.stopReason === 'no-positive-gain' && s.selectedCandidateIndices.length > 0) {
    body.append(el('p', { text: `Stopped after ${s.selectedCandidateIndices.length} of ${s.declaredStationCount}: no remaining candidate adds coverage.` }));
  }
  body.append(el('p', { text: 'Reachability is not checked: Terrain Access gives no reachability verdict for suggested stations in this release.' }));
  return sectionCard('Planning', body);
}

function recordSection(record: ObservationRunRecord | null, onExport: () => void): HTMLElement {
  const body = el('div', { className: 'olv-observatory-record' });
  if (!record) {
    body.append(el('p', { text: 'No run yet.' }));
  } else {
    const exportBtn = el('button', { className: 'olv-observatory-export', type: 'button', text: 'Export bundle', tip: 'Write the observatory/ export bundle.' });
    exportBtn.addEventListener('click', onExport);
    body.append(exportBtn, methodDetails([
      el('p', { text: `Methods: ${record.methods.join(', ')}` }),
      el('p', { text: `Digest: ${record.digest.slice(0, 16)}…` }),
      el('p', { text: 'Export format: OB-EXP-01' }),
    ]));
  }
  return sectionCard('Record', body);
}

function ineligibleBody(reason: string): HTMLElement {
  return el('div', { className: 'olv-observatory-ineligible' }, [el('p', { text: reason })]);
}

function refusedBody(reason: string): HTMLElement {
  return el('div', { className: 'olv-observatory-refused' }, [
    el('p', { text: `The run was refused: ${reason}. Open a smaller area or a lower-density load, then run again.` }),
  ]);
}

/** Pure render: state -> DOM. No runner calls, no side effects beyond building nodes (unit-tested directly by `tests/observatoryPanel.test.ts`). */
export function renderObservatoryPanel(
  state: ObservatoryRunnerState,
  actions: {
    readonly run: () => void;
    readonly onExport: () => void;
    readonly onSliceLevel?: (iz: number) => void;
    readonly cancel?: () => void;
    /** The voxel edge chosen before the next run, in source units; omitted or null shows the field empty (the default applies). */
    readonly voxelEdge?: number | null;
    readonly onVoxelEdgeChange?: (edge: number | null) => void;
    /** The unit the voxel edge is named in; metres when omitted. */
    readonly voxelEdgeUnit?: VoxelEdgeUnit;
  },
): HTMLElement {
  const root = el('div', { className: 'olv-observatory-panel' });
  const head = labHeader('observatory', state.phase === 'committed' && state.outcome.status === 'ok' ? 2 : 1);
  root.append(head.element);
  root.append(voxelEdgeField(actions.voxelEdge ?? null, actions.onVoxelEdgeChange ?? (() => { /* no-op: no caller to tell */ }), state.phase === 'running', actions.voxelEdgeUnit ?? 'm'));
  const runBtn = el('button', { className: 'olv-observatory-run', type: 'button', text: 'Run Observatory', tip: 'Build the evidence ledger over this scan’s declared stations.' });
  runBtn.addEventListener('click', actions.run);
  root.append(runBtn);

  if (state.phase === 'idle') {
    root.append(el('p', { className: 'olv-observatory-status', text: 'No run yet. Next: run Observatory.' }));
    return root;
  }
  if (state.phase === 'running') {
    const status = el('p', { className: 'olv-observatory-status' });
    let cancel: HTMLElement | undefined;
    if (actions.cancel) {
      cancel = el('button', { className: 'olv-observatory-cancel olv-lt-quiet', type: 'button', text: 'Cancel', tip: 'Stop this run. The result shown before stays.' });
      cancel.addEventListener('click', actions.cancel);
    }
    showRunCard(status, 'Running Observatory', cancel ? { cancel } : {});
    root.append(status);
    return root;
  }
  if (state.phase === 'failed') {
    root.append(el('p', { className: 'olv-observatory-status', text: state.message }));
    return root;
  }
  if (state.phase === 'stale') {
    root.append(el('p', { className: 'olv-observatory-status', text: 'The last run went stale before it could be shown (the scan or CRS changed mid-run). Run again.' }));
    return root;
  }

  const outcome = state.outcome;
  if (outcome.status === 'ineligible') {
    head.setStage(0);
    root.append(ineligibleBody(outcome.reason === 'no-stations' ? NEEDS_STATIONS : 'Observatory is not available for this scan: the scan has no measurable extent.'));
    return root;
  }
  if (outcome.status === 'refused') {
    root.append(refusedBody(String(outcome.reason)));
    return root;
  }

  const record = outcome.record;
  root.append(sourcesSection(record));
  root.append(evidenceSection(record, outcome.noReturnEvidence));
  root.append(shadowSection(record, outcome.grid.nz, actions.onSliceLevel));
  root.append(planningSection(record, outcome.planning));
  root.append(recordSection(record, actions.onExport));
  return root;
}

let openHandle: ModalHandle | null = null;
let overlay: import('../../render/ObservatoryOverlay').ObservatoryOverlay | null = null;
let markers: import('../../render/ObservatoryOverlay').ObservatoryStationMarkers | null = null;

type Committed = Extract<Extract<ObservatoryRunnerState, { phase: 'committed' }>['outcome'], { status: 'ok' }>;

/**
 * The 3D marker input for a committed run, in the render frame: every
 * record station as an observed marker, every selected candidate as a
 * suggested one. Read-only over the record; a suggested station is never
 * added to `record.stations` (OB-INV-05).
 */
export function stationMarkerInput(
  outcome: Pick<Committed, 'record' | 'planning' | 'voxelEdge'>,
  worldToLocal: ObservatoryPanelInput['worldToLocal'],
  size: number,
): import('../../render/ObservatoryStationMarkers').StationMarkerInput {
  const observed = outcome.record.stations.map((s) => ({
    id: s.id,
    position: worldToLocal(s.worldTranslation),
    assumedOrigin: s.originStatus === 'ASSUMED',
  }));
  const planning = outcome.planning;
  const suggested = planning
    ? planning.suggestion.selectedCandidateIndices.map((index, rank) => ({
      rank: rank + 1,
      position: worldToLocal(planning.candidates.find((c) => c.candidateIndex === index)!.position),
    }))
    : [];
  return { observed, suggested, size, suggestedLabel: planning?.label ?? '' };
}

/** The slice level shown, kept across a redraw; `null` until a run picks its default. */
let sliceLevel: number | null = null;

function setSliceLevel(iz: number): void {
  sliceLevel = iz;
  overlay?.setLevel(iz);
}

/** Put the drawn level and the legend into the open panel's slice control, if there is one. */
function syncSliceControl(nz: number, legend: string): void {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return;
  const slider = document.querySelector('.olv-observatory-slice-level') as HTMLInputElement | null;
  if (slider && sliceLevel !== null) slider.value = String(sliceLevel);
  const label = document.querySelector('.olv-observatory-slice-label');
  if (label && sliceLevel !== null) label.textContent = `Level ${sliceLevel + 1} of ${nz}`;
  const legendEl = document.querySelector('.olv-observatory-slice-legend');
  if (legendEl) legendEl.textContent = `Shows ${legend}. Every other state is left clear.`;
}

/** Detach and release both overlays; the next committed run builds fresh ones. */
function clearOverlays(): void {
  sliceLevel = null;
  overlay?.dispose();
  markers?.dispose();
  overlay = null;
  markers = null;
}

/** The panel input the overlays were last drawn for, so a restored context can redraw them. */
let lastInput: ObservatoryPanelInput | null = null;
let restoreListening = false;

export const OVERLAYS_REDRAWN_NOTICE = 'Observatory overlays were redrawn after the graphics context was restored. The run was not recomputed.';

/**
 * After the canvas's WebGL context is restored, rebuild both overlays from the
 * run already in memory: no recompute, and a short notice says so. Listens on
 * the document in the capture phase, because `webglcontextrestored` does not
 * bubble, so nothing in `main.ts` or `Viewer.ts` has to forward it.
 */
async function redrawAfterRestore(): Promise<void> {
  const input = lastInput;
  if (!input || !overlay) return;
  const state = input.runner.getState();
  if (state.phase !== 'committed' || state.outcome.status !== 'ok') return;
  const keep = sliceLevel;
  clearOverlays();
  sliceLevel = keep;
  await drawOverlay(input, state);
  announcePolite(OVERLAYS_REDRAWN_NOTICE);
  const note = document.querySelector('.olv-observatory-panel');
  if (note) {
    // One notice however many restores: replace, never stack.
    note.querySelectorAll('.olv-observatory-redrawn').forEach((n) => n.remove());
    note.prepend(el('p', { className: 'olv-observatory-redrawn', text: OVERLAYS_REDRAWN_NOTICE }));
  }
}

function listenForRestore(): void {
  if (restoreListening || typeof document === 'undefined') return;
  restoreListening = true;
  // Registered once for the page's lifetime and never removed: the overlays
  // outlive the panel, and the handler does nothing while none is drawn.
  document.addEventListener('webglcontextrestored', () => { void redrawAfterRestore(); }, true);
}

async function drawOverlay(input: ObservatoryPanelInput, state: ObservatoryRunnerState): Promise<void> {
  if (!input.overlayHost) return;
  if (state.phase !== 'committed' || state.outcome.status !== 'ok') {
    clearOverlays();
    return;
  }
  const { ObservatoryOverlay, ObservatoryStationMarkers, stationMarkerSize, defaultSliceLevel, sliceLegendText } = await loadObservatoryOverlay();
  // A newer state may have cleared or replaced the run while the chunk loaded.
  const now = input.runner.getState();
  if (now.phase !== 'committed' || now.outcome !== state.outcome) return;
  lastInput = input;
  listenForRestore();
  if (!overlay) overlay = new ObservatoryOverlay(input.overlayHost);
  if (!markers) markers = new ObservatoryStationMarkers(input.overlayHost);
  const outcome = state.outcome;
  const shadowedKeys: number[] = [];
  for (const [key, decision] of outcome.stateByKey) {
    if (decision.state === 'SHADOWED') shadowedKeys.push(key);
  }
  if (sliceLevel === null || sliceLevel >= outcome.grid.nz) sliceLevel = defaultSliceLevel(shadowedKeys, outcome.grid);
  overlay.show({
    stateOf: (key) => outcome.stateByKey.get(key)?.state as ObservationState | undefined,
    frontier: new Set(outcome.frontier.frontierVoxelKeys),
    grid: outcome.grid,
    voxelEdge: outcome.voxelEdge,
    domainMin: input.worldToLocal(outcome.domain.min),
  }, sliceLevel);
  syncSliceControl(outcome.grid.nz, sliceLegendText());
  markers.show(stationMarkerInput(outcome, input.worldToLocal, stationMarkerSize(outcome.voxelEdge)));
}

/**
 * Open the panel on its Analyse page, subscribing to `input.runner` so it re-renders on
 * every state change and draws (or clears) the shadow overlay through
 * `input.overlayHost` — visible in the 3D scene the moment a run commits, per
 * SPEC's own "not only behind a modal" requirement; the overlay's host add()
 * happens independently of whether this panel stays open.
 */
export function openObservatoryPanel(input: ObservatoryPanelInput): ModalHandle {
  const body = el('div');
  /** The field's own held value, kept across a rerender triggered by a run (not by the field itself, so typing is never reset mid-edit). */
  let currentVoxelEdge = input.voxelEdge ?? null;
  function rerender(): void {
    body.replaceChildren(renderObservatoryPanel(input.runner.getState(), {
      run: () => input.runner.run(),
      cancel: () => input.runner.cancel(),
      onExport: () => { void exportCurrent(input.runner.getState()); },
      onSliceLevel: setSliceLevel,
      voxelEdge: currentVoxelEdge,
      ...(input.metresPerUnit ? { voxelEdgeUnit: voxelEdgeUnit(input.metresPerUnit()) } : {}),
      onVoxelEdgeChange: (edge) => { currentVoxelEdge = edge; input.onVoxelEdgeChange?.(edge); },
    }));
    void drawOverlay(input, input.runner.getState());
  }
  rerender();
  const unsubscribe = input.runner.subscribe(rerender);
  input.runner.setOverlayClear(clearOverlays);

  openHandle?.close();
  const handle = openLabSurface('observatory', 'Observatory', body, () => { unsubscribe(); if (openHandle === handle) openHandle = null; });
  openHandle = handle;
  return handle;
}

async function exportCurrent(state: ObservatoryRunnerState): Promise<void> {
  if (state.phase !== 'committed' || state.outcome.status !== 'ok') return;
  const outcome = state.outcome;
  const { buildObservatoryPackage } = await loadObservatoryPackage();
  if (!sourceDigestReady(state.source?.key)) appToast().show('Checking the source file. The bundle is saved when that is done.');
  const source = await sourceDigestOf(state.source);
  const pkg = buildObservatoryPackage(outcome.record, outcome.rows, outcome.frontier.frontierVoxelKeys, { planning: outcome.planning ?? null, declaredStepBudget: outcome.declaredStepBudget ?? null, interpretationLevel: state.interpretationLevel, ...(state.crs !== undefined ? { crs: state.crs } : {}), sourceCredits: sourceCreditsOf(state.source?.key), sourceSha256: source.sha256, sourceSha256Note: source.note });
  triggerDownload(new Blob([pkg as unknown as BlobPart], { type: 'application/zip' }), `observatory-${outcome.record.id}.zip`);
}
