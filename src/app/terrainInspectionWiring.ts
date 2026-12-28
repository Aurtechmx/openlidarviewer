/**
 * terrainInspectionWiring.ts: inspect the terrain result on screen.
 *
 * One inspection is open at a time. It holds the result it was opened on, and
 * after every wait, and before any scene change, profile or save, it checks
 * that the panel still shows that same result. A new analysis of the same scan
 * counts as a change. A change, a closed scan or Close ends the run and takes
 * the cells out of the scene. The terrain result itself is only read.
 *
 * Text typed in the Note box is held with the cell it was typed for until it
 * is saved. It is shown for copying when the terrain changes, and closing the
 * panel asks before it is dropped.
 */
import type { SavedCameraState, Vec3Object } from '../render/annotate/types';
import type { WorkOwnership } from '../model/workOwnership';
import { cellBuffers, cellsBox, groupBuffers, inspectionFrame, stepBuffers, surveyPosition, type InspectionBuffers, type InspectionFrame } from '../render/terrainInspectionGeometry';
import { TerrainInspectionOverlay } from '../render/TerrainInspectionOverlay';
import type { SceneOverlayHost } from '../render/sceneLineOverlay';
import type { MeasureController } from '../render/measure/MeasureController';
import type { AnnotationController } from '../render/annotate/AnnotationController';
import { profileSampleCovered } from '../render/measure/civilProfileStats';
import { basisWarnings, RunSequence, type RunTicket } from '../process/runRecord';
import { GeographicLatitudeError } from '../terrain/ground/horizontalScale';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';
import { analysedBasisLine, type AnalysedBasis } from '../terrain/export/analysedBasis';
import { attentionScaleOf } from '../terrain/export/attentionInputs';
import { heldSensitivityRange, runDemSensitivity } from '../terrain/export/demSensitivity';
import { groupAt, type InspectionGroup } from '../terrain/inspection/attentionGroups';
import type { TerrainFinding } from '../terrain/inspection/findingRecord';
import type { Inspection, InspectionSource } from '../terrain/inspection/inspectTerrain';
import { findingText, groupText, groupTitle, isolatedText, isolatedTitle, stepMethodText, stepText, stepTitle, terrainFindingOf } from '../terrain/inspection/saveFinding';
import { cellAt, groupSection, sectionProblem, stepCell, stepSection, type Cell, type Section } from '../terrain/inspection/section';
import type { StepPreview, StepThresholds } from '../terrain/inspection/stepPreview';
import { findStepsInWorker, inspectInWorker, InspectionTooLargeError } from '../terrain/inspection/terrainInspectionWorkerClient';
import { openConfirm } from '../ui/Modal';
import { createTerrainInspectionPanel, type InspectionItem, type SavedFindingRow, type SelectedDetail, type TerrainInspectionPanel } from '../ui/terrainInspectionPanel';
import { overlayRegistry } from './overlayRegistry';
import { marksHeldBack, ownSceneMarks } from './packagePictureHold';
import { onTerrainSurfacesChanged } from './results/resultSignals';
import { showSidePanel } from './sidePanelRoom';
import { placedGrid } from '../terrain/ground/gridIdentity';

type LinearUnit = 'metre' | 'foot' | 'us-survey-foot' | 'unknown';

/** The terrain result and its frame, as the Analyse panel hands them out. */
export interface InspectedTerrain {
  readonly result: AnalyseContoursResult;
  readonly isGeographic: boolean;
  readonly worldOriginX: number | null;
  readonly worldOriginY: number | null;
  readonly worldOriginZ: number | null;
  readonly crsName: string | null;
  readonly linearUnit: LinearUnit | null;
  readonly resolvedUnitToMetres: number | null;
  readonly verticalUnitToMetres: number | null;
  readonly layerId: string | null;
  readonly filename: string | null;
  readonly sceneUpAxis: 'z' | 'y' | null;
  readonly overlayHost: SceneOverlayHost | null;
}

export interface InspectedPanel {
  readonly flowPulseInput: () => InspectedTerrain | null;
  /** Why the result on screen cannot be inspected, or null. */
  readonly inspectionRefusal: () => string | null;
  readonly currentAnalysedBasis: () => AnalysedBasis | null;
  readonly currentResultForProvenance: () => AnalyseContoursResult | null;
  readonly currentResult: () => AnalyseContoursResult | null;
  /** `sources`: the loaded scans the run read, none for a streamed scan; null when not recorded. */
  readonly resultRef: () => { readonly sources: readonly string[] | null } | null;
  readonly subscribeResult: (fn: () => void) => () => void;
}

export interface InspectionViewer {
  frameExtent(min: readonly [number, number, number], max: readonly [number, number, number]): void;
  getCameraState(): SavedCameraState;
  getCloud(id: string): unknown;
  readonly streamingCloud: unknown;
  readonly measure: Pick<MeasureController, 'active' | 'draftPointCount' | 'kind' | 'snapMode' | 'setActive' | 'setKind' | 'setSnapMode' | 'addPoint' | 'getMeasurements' | 'removeMeasurement' | 'getSummaries'>;
  readonly annotate: Pick<AnnotationController, 'add' | 'getAnnotations' | 'pickedOwner' | 'subscribe'>;
}

export interface TerrainInspectionShell {
  readonly panel: () => Promise<InspectedPanel>;
  readonly viewer: InspectionViewer;
  readonly toast: (message: string) => void;
  /** Open the clip box, which limits what a terrain run reads. */
  readonly openClipBox: () => void;
}

const OVERLAY_ID = 'terrain-inspection';
const CHANGED = 'The terrain result changed, so these cells were taken out of the scene. Inspect again to see the terrain on screen. Saved notes are kept.';
const CLOSED = 'The scan was closed, so the inspection ended. The typed text below is not saved.';
const CANCELLED = 'The run was cancelled.';
const GROUP_HINT = 'The figures above are kept with the note. A review package holds them only when the terrain record is ticked.';
const CANDIDATE_HINT = 'The figures are part of the note text, and a review package holds them with the note.';
/** Cells kept round a group when the view moves to it. */
const FOCUS_MARGIN = 4;

/** What the panel has selected: where it is, how it is drawn and what a note of it holds. */
interface Selection extends SelectedDetail {
  readonly anchor: Cell;
  readonly bounds: readonly [number, number, number, number];
  readonly draw: () => InspectionBuffers;
  readonly finding: () => TerrainFinding | null;
  /** Closes the note whatever the author wrote; empty for a group. */
  readonly noteEnd: string;
}

/** Text typed for a cell and not saved. */
interface Draft {
  readonly kind: InspectionItem['kind'];
  readonly cell: number;
  readonly title: string;
  readonly text: string;
}

interface OpenInspection {
  readonly result: AnalyseContoursResult;
  readonly close: () => void;
  readonly focus: () => void;
  /** Typed text that is not saved, for the next inspection to show. */
  readonly typedText: () => string;
  readonly returnTo: HTMLElement | null;
}

let open: OpenInspection | null = null;

/** Close the open inspection, if there is one. */
export function closeTerrainInspection(): void {
  open?.close();
}

export async function openTerrainInspection(shell: TerrainInspectionShell): Promise<void> {
  const panel = await shell.panel();
  const refusal = panel.inspectionRefusal();
  const input = refusal === null ? panel.flowPulseInput() : null;
  if (!input) { shell.toast(refusal ?? 'Run a terrain analysis first.'); return; }
  if (open?.result === input.result) { open.focus(); return; }
  // Opened again from its own button, it keeps the control it was first opened from.
  const returnTo = open ? open.returnTo : document.activeElement as HTMLElement | null;
  const typedText = open?.typedText() ?? '';
  closeTerrainInspection();
  try {
    open = inspect(shell, panel, input, returnTo, typedText);
  } catch (e) {
    // Nothing is on the page yet: the scale of the grid is the first thing read.
    if (!(e instanceof GeographicLatitudeError)) throw e;
    shell.toast(e.message);
  }
}

function inspect(shell: TerrainInspectionShell, panel: InspectedPanel, input: InspectedTerrain, returnTo: HTMLElement | null, typedBefore: string): OpenInspection {
  const { dtm } = input.result;
  const { worldOriginX: ox, worldOriginY: oy, worldOriginZ: oz } = input;
  const origin = ox !== null && oy !== null && oz !== null ? { x: ox, y: oy, z: oz } : null;
  const upAxis = input.sceneUpAxis ?? 'z';
  const scale = attentionScaleOf(input.result, {
    worldOrigin: origin,
    isGeographic: input.isGeographic,
    linearUnit: input.linearUnit ?? undefined,
    horizontalUnitToMetres: input.resolvedUnitToMetres,
    verticalUnitToMetres: input.verticalUnitToMetres,
  });
  const loaded = (): boolean => Boolean(input.layerId && shell.viewer.getCloud(input.layerId));
  const wasLoaded = loaded();
  const { streamingCloud } = shell.viewer;
  /** Whether the inspected scan is open. The panel keeps the result of a scan that another one replaced. */
  const scanOpen = (): boolean => (wasLoaded ? loaded() : shell.viewer.streamingCloud === streamingCloud);
  const basis = panel.currentAnalysedBasis();
  const at: InspectionFrame = inspectionFrame(dtm, upAxis);
  const runs = new RunSequence();
  const overlay = input.overlayHost ? new TerrainInspectionOverlay(input.overlayHost) : null;
  let inspection: Inspection | null = null;
  let steps: StepPreview | null = null;
  let selection: Selection | null = null;
  let visible = true;
  let closed = false;
  let drafts: readonly Draft[] = [];
  /** Text whose cells are gone, as the panel shows it. */
  let typedText = typedBefore;
  /** The note saved last from the open selection, while its text is unchanged. */
  let savedNote: { readonly id: string; readonly text: string } | null = null;

  const isCurrent = (): boolean => !closed && panel.currentResultForProvenance() === input.result;

  /**
   * The scan a profile and a note made here are recorded on when the run left out
   * `input.layerId`, the active scan, because it was hidden, locked or not
   * combined: the first open scan it read, or the stream when it read no loaded
   * scan. Undefined when it read the active scan.
   */
  function otherScanRead(): { readonly name?: string } | undefined {
    const sources = panel.resultRef()?.sources;
    if (!sources || sources.includes(input.layerId ?? '')) return undefined;
    const read = sources.length > 0 ? sources.map((id) => shell.viewer.getCloud(id)).find(Boolean) : loaded() ? shell.viewer.streamingCloud : undefined;
    return (read ?? undefined) as { readonly name?: string } | undefined;
  }

  const source = (): InspectionSource => ({
    dtm,
    scale,
    sensitivityRange: heldSensitivityRange(dtm),
    // The same facts the checkpoint summary and a report series name their terrain by.
    ...placedGrid(dtm, input),
  });

  const heightAt = ([col, row]: Cell, otherwise: number): number => {
    const z = dtm.z[row * dtm.cols + col]!;
    return Number.isFinite(z) ? z : otherwise;
  };

  function redraw(): void {
    if (selection && visible && !marksHeldBack()) overlay?.show(selection.draw());
    else overlay?.clear();
    overlayRegistry.changed();
  }

  function setShown(next: boolean): void {
    if (next && !requireCurrent()) return;
    visible = next;
    view.setShown(next);
    redraw();
  }

  function groupSelection(i: Inspection, group: InspectionGroup, place: number): Selection {
    return {
      item: { kind: 'group', at: place },
      title: groupTitle(group),
      text: groupText(group, scale),
      section: groupSection(group, dtm),
      anchor: cellAt(group.focus, dtm.cols),
      bounds: group.bounds,
      draw: () => groupBuffers(dtm, i.labels, i.level, { label: place + 1, bounds: group.bounds, cells: group.cells, focus: group.focus }, at),
      finding: () => terrainFindingOf(i, group, scale, basis),
      noteEnd: '',
      note: '',
      noteHint: GROUP_HINT,
    };
  }

  function selectionOf(item: InspectionItem): Selection | null {
    if (item.kind === 'group') return inspection && groupSelection(inspection, groupAt(inspection.table, item.at), item.at);
    if (!steps) return null;
    const rest = { noteEnd: stepMethodText(steps.thresholds), noteHint: CANDIDATE_HINT, finding: () => null };
    if (item.kind === 'step') {
      const run = steps.runs[item.at]!;
      const bounds = run.axis === 'east' ? [run.at, run.from, run.at + 1, run.to] as const : [run.from, run.at, run.to, run.at + 1] as const;
      return { item, title: stepTitle(run), text: stepText(run), note: stepText(run), section: stepSection(run, dtm), anchor: stepCell(run), bounds, draw: () => stepBuffers(dtm, run, at), ...rest };
    }
    const single = steps.cells[item.at]!;
    const [col, row] = cellAt(single.cell, dtm.cols);
    const bounds = [col, row, col, row] as const;
    const text = isolatedText(single, dtm.cols);
    return { item, title: isolatedTitle(single), text, note: text, section: groupSection({ bounds, focus: single.cell }, dtm), anchor: [col, row], bounds, draw: () => cellBuffers(dtm, single.cell, at), ...rest };
  }

  /** Whether text was typed for these cells: for a cell of the group, or for the same candidate. */
  const typedFor = (s: Selection) => (d: Draft): boolean =>
    d.kind === s.item.kind && (s.item.kind === 'group' ? inspection?.labels[d.cell] === s.item.at + 1 : d.cell === s.anchor[1] * dtm.cols + s.anchor[0]);

  /** The selection as the panel shows it, with the text typed for it before. */
  function detailOf(s: Selection): SelectedDetail {
    const typed = drafts.filter(typedFor(s)).map((d) => d.text);
    return typed.length === 0 ? s : { ...s, note: typed.join('\n') };
  }

  function noteTyped(text: string): void {
    savedNote = null;
    if (!selection) return;
    const { item, anchor, title, note } = selection;
    drafts = drafts.filter((d) => !typedFor(selection!)(d));
    if (text.trim() !== '' && text !== note) drafts = [...drafts, { kind: item.kind, cell: anchor[1] * dtm.cols + anchor[0], title, text }];
  }

  function setSelection(next: Selection | null): void {
    selection = next;
    savedNote = null;
  }

  function select(item: InspectionItem): void {
    if (!requireCurrent()) return;
    setSelection(selectionOf(item));
    visible = true;
    view.setDetail(selection && detailOf(selection), true);
    redraw();
  }

  function focus(): void {
    if (!selection || !requireCurrent()) return;
    const [c0, r0, c1, r1] = selection.bounds;
    const box = cellsBox(dtm, [Math.max(0, c0 - FOCUS_MARGIN), Math.max(0, r0 - FOCUS_MARGIN), Math.min(dtm.cols - 1, c1 + FOCUS_MARGIN), Math.min(dtm.rows - 1, r1 + FOCUS_MARGIN)], at);
    if (!box) return;
    shell.viewer.frameExtent(box.min, box.max);
    view.showScene();
  }

  function drawProfile(section: Section): string {
    if (!selection || !requireCurrent()) return '';
    const problem = sectionProblem(section, dtm);
    if (problem) return problem;
    const m = shell.viewer.measure;
    if (m.draftPointCount > 0) return 'Finish or cancel the measurement in progress first.';
    const before = new Set(m.getMeasurements().map((x) => x.id));
    const was = { active: m.active, kind: m.kind, snap: m.snapMode };
    const layer = otherScanRead() ?? (input.layerId ? shell.viewer.getCloud(input.layerId) : null) ?? shell.viewer.streamingCloud ?? undefined;
    const anchorHeight = heightAt(selection.anchor, 0);
    try {
      if (!was.active) m.setActive(true);
      // A snapped end would leave the cell named in the panel.
      m.setSnapMode('off');
      m.setKind('profile');
      for (const cell of [section.from, section.to]) m.addPoint([...at(cell[0], cell[1], heightAt(cell, anchorHeight))], layer);
    } finally {
      m.setSnapMode(was.snap);
      m.setKind(was.kind);
      if (!was.active) m.setActive(false);
    }
    const made = m.getMeasurements().find((x) => !before.has(x.id));
    if (!made) return 'The profile could not be drawn.';
    const samples = made.profileChart ?? [];
    const covered = samples.filter(profileSampleCovered).length;
    if (covered === 0) {
      const why = m.getSummaries().find((s) => s.id === made.id)?.profileChartWithheld;
      m.removeMeasurement(made.id);
      return `Insufficient support: ${why ?? 'the loaded points give no height along this line.'} No profile was kept.`;
    }
    const points = samples.reduce((sum, s) => sum + (s.count ?? 0), 0);
    return `${made.name} was added to the measurements. ${covered} of ${samples.length} stations have points, ${points.toLocaleString('en-US')} points in all.${made.profileChartResidentOnly ? ' Only the points loaded so far were read.' : ''}`;
  }

  function save(note: string): { saved: boolean; text: string } {
    if (!selection || !requireCurrent()) return { saved: false, text: 'Not saved: the terrain result changed.' };
    const [col, row] = selection.anchor;
    const scene = at(col, row, heightAt(selection.anchor, 0));
    const point = ([x, y, z]: readonly [number, number, number]): Vec3Object => ({ x, y, z });
    const finding = selection.finding();
    const text = [note.trim(), selection.noteEnd].filter(Boolean).join('\n\n');
    const { annotate, streamingCloud: stream } = shell.viewer, other = otherScanRead(), file = other?.name ?? input.filename;
    const made = annotate.add({
      title: selection.title,
      note: text,
      type: 'note',
      localPosition: point(scene),
      ...(origin ? { worldPosition: point(surveyPosition(scene, origin, upAxis)), ...(file ? { layerId: file } : {}), ...(input.crsName ? { crs: input.crsName } : {}) } : {}),
      cameraState: shell.viewer.getCameraState(),
      ...(finding ? { terrainFinding: finding } : {}),
    }, other === undefined ? undefined : annotate.pickedOwner(other === stream ? { pickedStream: other } : { pickedCloud: other }));
    noteTyped('');
    savedNote = { id: made.id, text: note };
    return { saved: true, text: `Saved as the note "${made.title}".` };
  }

  /** The notes changed here or elsewhere: one can be removed, or come back, by an undo. */
  function onNotes(): void {
    listSaved();
    if (!savedNote) return;
    const was = savedNote;
    const kept = shell.viewer.annotate.getAnnotations().some((a) => a.id === was.id);
    noteTyped(kept ? '' : was.text);
    savedNote = was;
    view.setNoteKept(kept);
  }

  /** The group a saved note names, when the open inspection holds the same one. */
  function groupOf(f: TerrainFinding): { group: InspectionGroup; at: number } | null {
    if (!inspection || f.payload.gridId !== inspection.gridId) return null;
    const label = inspection.labels[f.payload.componentKey] ?? 0;
    if (label === 0) return null;
    const group = groupAt(inspection.table, label - 1);
    const p = f.payload;
    const same = group.key === p.componentKey && group.reason === p.reasonCode && group.measured === p.measured && group.interpolated === p.interpolated && group.bounds.every((v, k) => v === p.bounds[k]);
    return same ? { group, at: label - 1 } : null;
  }

  function blockedBy(note: { readonly owner?: WorkOwnership; readonly sourceRecord?: unknown; readonly terrainFinding?: TerrainFinding }): string | null {
    const f = note.terrainFinding!;
    if (note.sourceRecord !== undefined) return 'The note is kept. The open scan is not confirmed to be the one it was made on, so its cells are not shown.';
    if (!inspection) return 'The note is kept. Its cells can be checked once the terrain is inspected.';
    if (f.payload.gridId !== inspection.gridId) return 'The note is kept. It was made on another terrain grid, so its cells are not shown on this one.';
    if (groupOf(f)) return null;
    if (f.payload.sensitivityIncluded === inspection.sensitivityIncluded) return 'The note is kept. This inspection holds no group with the same cells.';
    return `The note is kept. It was made ${f.payload.sensitivityIncluded ? 'with' : 'without'} sensitivity, and the groups differ.`;
  }

  function listSaved(): void {
    view.setSaved(shell.viewer.annotate.getAnnotations().filter((a) => a.terrainFinding).map((a): SavedFindingRow => ({ id: a.id, title: a.title, text: findingText(a.terrainFinding!.payload), blocked: blockedBy(a) })));
  }

  function showSaved(id: string): void {
    const f = shell.viewer.annotate.getAnnotations().find((a) => a.id === id)?.terrainFinding;
    const found = f ? groupOf(f) : null;
    if (found) select({ kind: 'group', at: found.at });
    else listSaved();
  }

  /** Take the cells out of the scene and empty the panel. */
  function release(): void {
    runs.invalidate();
    inspection = null;
    steps = null;
    setSelection(null);
    overlay?.clear();
    overlayRegistry.changed();
  }

  function requireCurrent(): boolean {
    if (isCurrent()) return true;
    if (!closed) terrainChanged();
    return false;
  }

  function terrainChanged(): void {
    typedText = unsavedText();
    drafts = [];
    const gone = panel.currentResult() === null || !scanOpen();
    if (gone && typedText === '') { close(); return; }
    release();
    view.setInspection(null);
    view.setNotice(gone ? CLOSED : CHANGED, { again: !gone });
    view.setTypedText(typedText);
    listSaved();
  }

  /** Every typed text that is not saved, each with the title of its cells. */
  function unsavedText(): string {
    return [typedText, ...drafts.map((d) => `${d.title}: ${d.text}`)].filter(Boolean).join('\n\n');
  }

  async function askToClose(): Promise<void> {
    const n = drafts.length + (typedText === '' ? 0 : 1);
    if (n > 0 && !await openConfirm({
      title: 'Close the inspection?',
      message: n === 1 ? 'A typed note is not saved.' : `${n} typed notes are not saved.`,
      confirmLabel: 'Close without saving',
      confirmTip: 'Drop the typed text and close the inspection',
      cancelLabel: 'Keep it open',
      cancelTip: 'Go back to the inspection',
      risk: true,
      returnFocusTo: document.activeElement as HTMLElement | null,
    })) return;
    close();
  }

  function onSignal(): void {
    if (!closed && !isCurrent()) terrainChanged();
  }

  /** Run `work` under one ticket. A cancelled, replaced or stale answer changes nothing. */
  async function run<T>(busy: string, work: (ticket: RunTicket) => Promise<T | null>, done: (value: T) => void): Promise<void> {
    if (!requireCurrent()) return;
    const ticket = runs.begin();
    view.setBusy(busy);
    try {
      const got = await runs.current(ticket, work(ticket));
      if (!got || got.value === null || !requireCurrent()) return;
      view.setNotice('');
      done(got.value);
    } catch (e) {
      if (!requireCurrent()) return;
      const tooLarge = e instanceof InspectionTooLargeError;
      view.setNotice(`${e instanceof Error ? e.message : String(e)}`, { again: !tooLarge, area: tooLarge });
    }
  }

  const inspectNow = (): Promise<void> => run('Inspecting the terrain…', (ticket) => inspectInWorker(source(), ticket), (value) => {
    const was = selection;
    inspection = value;
    if (was?.item.kind === 'group') {
      // Sensitivity can change the groups. The selected cell stays flagged, so a group still holds it.
      const label = value.labels[was.anchor[1] * dtm.cols + was.anchor[0]] ?? 0;
      setSelection(label > 0 ? selectionOf({ kind: 'group', at: label - 1 }) : null);
    }
    view.setInspection({ inspection: value, scale }, selection && detailOf(selection), visible);
    const { count } = value.table;
    const need = count === 1 ? 'group needs' : 'groups need';
    view.setNotice(count === 0 ? 'No cell was flagged.' : `${count.toLocaleString('en-US')} ${need} a check.`);
    listSaved();
    redraw();
  });

  const withSensitivity = async (): Promise<void> => {
    let ready = false;
    await run('Running the terrain model for sensitivity…', (ticket) => runDemSensitivity(dtm, (k, of) => {
      if (runs.isCurrent(ticket)) view.setBusy(k === 0 ? 'Sensitivity: reading the area again.' : `Sensitivity: running member ${k} of ${of}.`);
    }, ticket.signal), () => { ready = true; });
    if (ready) await inspectNow();
  };

  const searchSteps = (thresholds: StepThresholds): Promise<void> => run('Searching for height steps…', (ticket) => findStepsInWorker(dtm, scale.verticalUnitToMetres!, thresholds, ticket), (value) => {
    steps = value;
    if (selection && selection.item.kind !== 'group') { setSelection(null); view.setDetail(null, false); }
    view.setSteps(value);
    redraw();
  });

  const view: TerrainInspectionPanel = createTerrainInspectionPanel({
    scanName: input.filename ?? 'Terrain result',
    basis: [`Made from ${basis ? analysedBasisLine(basis) : 'an unknown number of points'}.`, ...(basis ? basisWarnings(basis) : [])],
    select,
    setShown,
    focus,
    drawProfile,
    noteTyped,
    save,
    showSaved,
    runSensitivity: () => { void withSensitivity(); },
    searchSteps: (t) => { void searchSteps(t); },
    stepRefusal: scale.verticalUnitToMetres === null ? 'The height unit of this terrain is not known, so a floor in metres cannot be applied.' : null,
    inspectAgain: () => {
      if (isCurrent()) void inspectNow();
      else void openTerrainInspection(shell);
    },
    smallerArea: () => { close(); shell.openClipBox(); },
    cancel: () => { runs.invalidate(); view.setNotice(CANCELLED, { again: inspection === null }); },
    onClose: () => { void askToClose(); },
  });

  const unregister = overlayRegistry.register({
    id: OVERLAY_ID,
    label: 'Inspected terrain cells',
    saved: false,
    isAvailable: () => overlay !== null && selection !== null,
    get: () => visible,
    set: setShown,
  });
  const offPicture = ownSceneMarks({
    note: 'The cells selected in Inspect terrain are left out of the picture.',
    shown: () => overlay !== null && selection !== null && visible,
    redraw,
  });
  const stop = [offPicture, panel.subscribeResult(onSignal), onTerrainSurfacesChanged(onSignal), shell.viewer.annotate.subscribe(onNotes), unregister];

  function close(): void {
    if (closed) return;
    closed = true;
    release();
    overlay?.dispose();
    for (const fn of stop) fn();
    view.element.remove();
    if (open === self) open = null;
    if (returnTo?.isConnected) returnTo.focus();
  }

  const self: OpenInspection = { result: input.result, close, focus: () => view.focus(), typedText: unsavedText, returnTo };
  stop.push(showSidePanel(view.element, () => view.fold()));
  view.focus();
  view.setTypedText(typedText);
  listSaved();
  void inspectNow();
  return self;
}
