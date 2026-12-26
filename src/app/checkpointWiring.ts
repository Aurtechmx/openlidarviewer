/**
 * checkpointWiring.ts: compare a checkpoint file with the terrain on screen.
 *
 * Reads the Analyse panel's current result and its frame. Refuses when there
 * is no current terrain, when the terrain has no world position, when its
 * coordinate system is geographic, for a Y-up scan, or when the height unit
 * differs from the horizontal unit. Compare and both saves refuse once the
 * terrain on screen has changed, and a save takes only the comparison made
 * last. Survey points from a LandXML file are compared in the same way; what
 * the file declares and what was confirmed about it go in a file of their own
 * in the ZIP. Review on scan hands that comparison to the side panel; a change of
 * file, columns or settings drops the comparison and ends its review.
 */
import { triggerDownload } from '../io/download';
import { spreadsheetCsvBlob } from '../io/spreadsheetCsv';
import { UNIT_FACTORS } from '../units/units';
import { checkpointResultsCsv, compareCheckpoints, resultsCsvDecimals, type CheckpointComparison } from '../validation/checkpointTerrain';
import { CHECKPOINT_METHOD, checkpointResultsZip, comparisonIdentitySteps, summaryOf } from '../validation/checkpointExport';
import { basisOf, basisWarnings, inputKey, runKey, RunSequence, type Outcome } from '../process/runRecord';
import { sourceSha256Text, type ExportDigests } from '../science/exportDigestRecord';
import { gridFrameOf, gridIdentitySteps } from '../terrain/ground/gridIdentity';
import { runSteps, type Steps } from '../simulation/simulationSteps';
import { runPaced } from './pagePause';
import { openCheckpointDialog } from '../ui/checkpointDialog';
import type { SurveyScanFrame } from '../validation/landXmlFrame';
import { surveyPointsEntry, surveySourceNote, type SurveySource } from '../validation/landXmlRecord';
import type { CheckpointScanCanvas, CheckpointScanViewer } from './checkpointReview';
import { endCheckpointReview, reopenCheckpointSettings, showCheckpointReview } from './checkpointReview';
import { onTerrainSurfacesChanged } from './results/resultSignals';
import { dropCheckpointComparison, holdCheckpointComparison } from './heldCheckpointComparison';
import type { SceneOverlayHost } from '../render/sceneLineOverlay';
import type { AnalysedBasis } from '../terrain/export/analysedBasis';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';

export interface CheckpointTerrainInput {
  readonly result: AnalyseContoursResult;
  readonly isGeographic: boolean;
  readonly worldOriginX: number | null;
  readonly worldOriginY: number | null;
  readonly worldOriginZ: number | null;
  readonly crsName: string | null;
  readonly resolvedUnitToMetres: number | null;
  /** Metres per Z unit, or null when the height unit is not known. */
  readonly verticalUnitToMetres?: number | null;
  /** False when the scan states no height unit; `verticalUnitToMetres` is then taken from its horizontal unit. */
  readonly verticalUnitDeclared?: boolean;
  readonly filename: string | null;
  readonly sceneUpAxis: 'z' | 'y' | null;
  readonly isStale: () => boolean;
  /** The viewer's ID of the analysed scan. */
  readonly layerId?: string | null;
  readonly analysedBasis?: AnalysedBasis | null;
  /** Resolves the scan's whole-file SHA-256. */
  readonly exportDigests?: () => Promise<ExportDigests>;
  /** Tells when the terrain result may have changed. Returns an unsubscribe. */
  readonly onResultChange?: (fn: () => void) => () => void;
  /** Where markers are drawn. Null or absent: the review lists the checkpoints only. */
  readonly overlayHost?: SceneOverlayHost | null;
  readonly scanPick?: { readonly viewer: CheckpointScanViewer; readonly canvas: CheckpointScanCanvas } | null;
}

export interface CheckpointShell {
  readonly input: () => Promise<CheckpointTerrainInput | null>;
  readonly toast: (message: string) => void;
}

/** What the check reads from the terrain panel. */
export interface TerrainResultPanel {
  readonly flowPulseInput: () => Omit<CheckpointTerrainInput, 'analysedBasis' | 'onResultChange'> | null;
  readonly currentAnalysedBasis: () => AnalysedBasis | null;
  /** The result on screen, or null when it does not describe the open scan. */
  readonly currentResultForProvenance: () => AnalyseContoursResult | null;
  readonly subscribeResult: (fn: () => void) => () => void;
}

/** The terrain a panel shows. It is stale once the panel shows another result, one of the same scan included. */
export function checkpointInputOf(panel: TerrainResultPanel): CheckpointTerrainInput | null {
  const input = panel.flowPulseInput();
  return input && {
    ...input,
    analysedBasis: panel.currentAnalysedBasis(),
    onResultChange: (fn) => {
      const leave = [panel.subscribeResult(fn), onTerrainSurfacesChanged(fn)];
      return () => { for (const l of leave) l(); };
    },
    isStale: () => panel.currentResultForProvenance() !== input.result,
  };
}

const EARLIER = 'These results are from an earlier comparison. Press Compare again.';
const TERRAIN_CHANGED = 'The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.';

/** The unit symbol for a metres-per-unit factor, or null when it is not one of the three linear units. */
export function unitSymbol(toMetres: number | null): SurveyScanFrame['unit'] | null {
  if (toMetres === null) return null;
  if (Math.abs(toMetres - 1) < 1e-12) return 'm';
  if (Math.abs(toMetres - UNIT_FACTORS.M_PER_FT) < 1e-12) return 'ft';
  if (Math.abs(toMetres - UNIT_FACTORS.M_PER_US_FT) < 1e-12) return 'US ft';
  return null;
}

export async function openCheckpointCheck(shell: CheckpointShell): Promise<void> {
  if (reopenCheckpointSettings()) return;
  const inp = await shell.input();
  if (!inp) { shell.toast('Run terrain analysis first. Checkpoints are compared with its current terrain.'); return; }
  if (inp.isGeographic) { shell.toast('Checkpoints are compared on terrain in a projected coordinate system.'); return; }
  if (inp.sceneUpAxis === 'y') { shell.toast('Checkpoints are compared on Z-up scans.'); return; }
  const { worldOriginX: ox, worldOriginY: oy, worldOriginZ: oz } = inp;
  if (ox === null || oy === null || oz === null) {
    shell.toast('The terrain has no world position, so surveyed coordinates cannot be placed on it.');
    return;
  }
  const unit = unitSymbol(inp.resolvedUnitToMetres);
  if (!unit) { shell.toast('The terrain\'s horizontal unit is not known, so surveyed coordinates cannot be placed on it.'); return; }
  const v = inp.verticalUnitToMetres ?? null;
  if (v !== null && Math.abs(v - inp.resolvedUnitToMetres!) > 1e-12) {
    shell.toast(`The terrain's height unit differs from its horizontal unit (${unitSymbol(v) ?? 'another unit'} against ${unit}). Checkpoints are compared when both are the same unit.`);
    return;
  }
  const dtm = inp.result.dtm;
  const stem = (inp.filename ?? 'terrain').replace(/\.[^.]+$/, '') || 'terrain';
  const namedCrs = dtm.crs ?? inp.crsName;
  const gridFrame = gridFrameOf(dtm, inp);
  const { crs } = gridFrame;
  const datum = inp.result.contours?.verticalDatum ?? null;
  const requireCurrentTerrain = (): void => {
    if (inp.isStale()) throw new Error(TERRAIN_CHANGED);
  };
  /** The comparison made last, the only one a save takes. */
  let current: CheckpointComparison | null = null;
  /** The survey file it was made from, or null for a checkpoint table. */
  let source: SurveySource | null = null;
  const scanFrame: SurveyScanFrame = { crs, crsNamed: Boolean(namedCrs), verticalReference: datum, unit };
  let terrainKey: string | null = null;
  let digesting: Steps<string> | null = null;
  /** The ID of the grid. Every caller advances the same digest, so it is taken once. */
  function* terrainIdSteps(): Steps<string> {
    while (terrainKey === null) {
      const work = (digesting ??= gridIdentitySteps(dtm, { x: ox!, y: oy!, z: oz! }, gridFrame));
      try {
        const step = work.next();
        if (step.done) { terrainKey = step.value; digesting = null; }
      } catch (e) {
        digesting = null;
        throw e;
      }
      if (terrainKey === null) yield;
    }
    return terrainKey;
  }
  /** The ID at once: what is left of the digest runs in this call. */
  const terrainId = (): string => runSteps(terrainIdSteps());
  const runs = new RunSequence();

  const saveVersioned = async (shown: unknown, signal: AbortSignal): Promise<Outcome<null>> => {
    const c = current;
    if (inp.isStale()) return { state: 'stale', code: 'source.changed', detail: TERRAIN_CHANGED };
    if (c === null || shown !== c) return { state: 'stale', code: 'comparison.changed', detail: EARLIER };
    const cancelled: Outcome<null> = { state: 'cancelled', code: 'save.cancelled', detail: 'The save was cancelled.' };
    if (signal.aborted) return cancelled;
    const ticket = runs.begin();
    signal.addEventListener('abort', () => { if (runs.isCurrent(ticket)) runs.invalidate(); }, { once: true });
    const stopped = (): Outcome<null> | null => {
      if (!runs.isCurrent(ticket)) return cancelled;
      if (inp.isStale()) return { state: 'stale', code: 'source.changed', detail: TERRAIN_CHANGED };
      return c !== current ? { state: 'stale', code: 'comparison.changed', detail: EARLIER } : null;
    };
    let code = 'source.unreadable';
    try {
      // The timer lets the dialog paint its status before the digests of the grid and the rows start.
      const waited = await runs.current(ticket, Promise.all([inp.exportDigests?.() ?? null, new Promise((r) => { setTimeout(r, 0); })]));
      if (!waited) return cancelled;
      const [digests] = waited.value;
      const changed = stopped();
      if (changed) return changed;
      code = 'artifact.mismatch';
      const scan = inputKey(inp.layerId ?? 'scan', digests?.sourceSha256 ?? null);
      const known = scan.identity === 'sha256';
      const sourceId = `${known ? 'sha256' : 'session'}:${scan.value}`;
      const made = await runPaced((function* () {
        const frame = { sourceId, terrainId: yield* terrainIdSteps(), crs, unit };
        return { frame, identity: yield* comparisonIdentitySteps(c, frame) };
      })(), () => stopped() === null);
      if (made === null) return stopped() ?? cancelled;
      const zip = checkpointResultsZip(c, summaryOf(c, made.frame, made.identity), source ? [surveyPointsEntry(source, scanFrame)] : []);
      const key = runKey(ticket, [scan], made.identity.parametersSha256, CHECKPOINT_METHOD);
      triggerDownload(new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), `${stem}-checkpoints-v2.zip`);
      const basis = inp.analysedBasis ?? null;
      const why = digests ? sourceSha256Text(digests) : 'not recorded';
      return {
        state: 'ready',
        key,
        basis: basis ? basisOf(basis) : null,
        value: null,
        warnings: [...(basis ? basisWarnings(basis) : []), ...(known ? [] : [`The summary names the scan for this session only: its SHA-256 is ${why}.`])],
      };
    } catch (e) {
      return { state: 'failed', code, detail: `The results were not saved: ${e instanceof Error ? e.message : String(e)}` };
    }
  };

  const noCrs = namedCrs ? [] : ['The scan names no coordinate system.'];
  const noHeightUnit = v === null || inp.verticalUnitDeclared === false ? [`The scan does not state its height unit. Its heights are taken as ${unit}.`] : [];
  const scanVertical = datum ? `The scan's heights are in ${datum}.` : 'The scan states no vertical reference.';
  const reopen = openCheckpointDialog({
    crsLabel: crs,
    unitLabel: unit,
    survey: { scan: scanFrame, notes: [...noCrs, ...noHeightUnit] },
    assumptions: [
      ...noCrs,
      `The coordinate system and the vertical reference of the file are not read, so they are not checked. ${scanVertical} An offset between two vertical references shows in every difference.`,
      ...noHeightUnit,
    ],
    compare: (rows, tolerance, meaning, survey) => {
      requireCurrentTerrain();
      const c = compareCheckpoints(dtm, { x: ox, y: oy, z: oz }, rows, tolerance, meaning);
      current = c;
      source = survey ?? null;
      holdCheckpointComparison({ comparison: current, layerId: inp.layerId ?? null, analysedBasis: inp.analysedBasis ?? null, crs, unit, terrainId, isStale: inp.isStale, ...(noHeightUnit[0] ? { unitNote: noHeightUnit[0] } : {}), ...(source ? { sourceNote: surveySourceNote(source, scanFrame) } : {}) }, inp.onResultChange);
      // Taken ahead, so a save or a review package finds the digest ready. A failure is reported where the ID is used.
      runPaced(terrainIdSteps(), () => c === current && !inp.isStale()).catch(() => {});
      return c;
    },
    save: (shown) => {
      requireCurrentTerrain();
      if (shown !== current) throw new Error(EARLIER);
      const { samples, summary, tolerance } = shown;
      triggerDownload(spreadsheetCsvBlob(checkpointResultsCsv(samples, summary, resultsCsvDecimals(tolerance))), `${stem}-checkpoints.csv`);
    },
    saveVersioned,
    dropped: () => {
      if (current === null) return;
      current = null;
      source = null;
      dropCheckpointComparison();
      endCheckpointReview();
    },
    review: (shown) => {
      requireCurrentTerrain();
      const c = current;
      if (c === null || shown !== c) throw new Error(EARLIER);
      const sourceNote = source ? ` ${surveySourceNote(source, scanFrame)}` : '';
      return () => showCheckpointReview({
        comparison: c,
        frame: { worldOrigin: { x: ox, y: oy, z: oz }, originH1: dtm.originH1, originH2: dtm.originH2, cellSizeM: dtm.cellSizeM },
        unit,
        about: `${inp.filename ?? 'The open scan'}, ${crs}, ${unit}. Differences are terrain minus survey.${sourceNote}`,
        ...(source ? { rowName: 'Point' as const } : {}),
        unplaced: namedCrs ? null : 'Markers are not drawn: the scan names no coordinate system, so the surveyed positions cannot be placed on it.',
        host: inp.overlayHost ?? null,
        scan: inp.scanPick ?? null,
        isStale: () => inp.isStale() || c !== current,
        ...(inp.onResultChange ? { onResultChange: inp.onResultChange } : {}),
        toast: shell.toast,
        reopen,
      })();
    },
  });
}
