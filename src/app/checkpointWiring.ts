/**
 * checkpointWiring.ts: compare a checkpoint file with the terrain on screen.
 *
 * Reads the Analyse panel's current result and its frame. Refuses when there
 * is no current terrain, when the terrain has no world position, when its
 * coordinate system is geographic, for a Y-up scan, or when the height unit
 * differs from the horizontal unit. Compare and both saves refuse once the
 * terrain on screen has changed, and a save takes only the comparison made
 * last.
 */
import { triggerDownload } from '../io/download';
import { spreadsheetCsvBlob } from '../io/spreadsheetCsv';
import { UNIT_FACTORS } from '../units/units';
import { checkpointResultsCsv, compareCheckpoints, resultsCsvDecimals, type CheckpointComparison } from '../validation/checkpointTerrain';
import { CHECKPOINT_METHOD, checkpointResultsZip, comparisonIdentity, summaryOf } from '../validation/checkpointExport';
import { basisOf, basisWarnings, inputKey, runKey, RunSequence, type Outcome } from '../process/runRecord';
import { sourceSha256Text, type ExportDigests } from '../science/exportDigestRecord';
import { gridIdentity } from '../terrain/ground/gridIdentity';
import { openCheckpointDialog } from '../ui/checkpointDialog';
import { holdCheckpointComparison } from './heldCheckpointComparison';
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
    onResultChange: (fn) => panel.subscribeResult(fn),
    isStale: () => panel.currentResultForProvenance() !== input.result,
  };
}

const EARLIER = 'These results are from an earlier comparison. Press Compare again.';
const TERRAIN_CHANGED = 'The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.';

/** The unit symbol for a metres-per-unit factor, or null when it is not one of the three linear units. */
export function unitSymbol(toMetres: number | null): string | null {
  if (toMetres === null) return null;
  if (Math.abs(toMetres - 1) < 1e-12) return 'm';
  if (Math.abs(toMetres - UNIT_FACTORS.M_PER_FT) < 1e-12) return 'ft';
  if (Math.abs(toMetres - UNIT_FACTORS.M_PER_US_FT) < 1e-12) return 'US ft';
  return null;
}

export async function openCheckpointCheck(shell: CheckpointShell): Promise<void> {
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
  const crs = dtm.crs ?? inp.crsName ?? 'the scan\'s coordinate system';
  const requireCurrentTerrain = (): void => {
    if (inp.isStale()) throw new Error(TERRAIN_CHANGED);
  };
  /** The comparison made last, the only one a save takes. */
  let current: CheckpointComparison | null = null;
  let terrainKey: string | null = null;
  const terrainId = (): string => (terrainKey ??= gridIdentity(dtm, { x: ox, y: oy, z: oz }, { crs, horizontalUnitToMetres: inp.resolvedUnitToMetres, verticalUnitToMetres: v }));
  const runs = new RunSequence();

  const saveVersioned = async (shown: unknown, signal: AbortSignal): Promise<Outcome<null>> => {
    const c = current;
    if (inp.isStale()) return { state: 'stale', code: 'source.changed', detail: TERRAIN_CHANGED };
    if (c === null || shown !== c) return { state: 'stale', code: 'comparison.changed', detail: EARLIER };
    const cancelled: Outcome<null> = { state: 'cancelled', code: 'save.cancelled', detail: 'The save was cancelled.' };
    if (signal.aborted) return cancelled;
    const ticket = runs.begin();
    signal.addEventListener('abort', () => { if (runs.isCurrent(ticket)) runs.invalidate(); }, { once: true });
    let code = 'source.unreadable';
    try {
      // The timer lets the dialog paint its status before the digests of the grid and the rows are taken.
      const waited = await runs.current(ticket, Promise.all([inp.exportDigests?.() ?? null, new Promise((r) => { setTimeout(r, 0); })]));
      if (!waited) return cancelled;
      const [digests] = waited.value;
      if (inp.isStale()) return { state: 'stale', code: 'source.changed', detail: TERRAIN_CHANGED };
      if (c !== current) return { state: 'stale', code: 'comparison.changed', detail: EARLIER };
      code = 'artifact.mismatch';
      const source = inputKey(inp.layerId ?? 'scan', digests?.sourceSha256 ?? null);
      const known = source.identity === 'sha256';
      const frame = { sourceId: `${known ? 'sha256' : 'session'}:${source.value}`, terrainId: terrainId(), crs, unit };
      const zip = checkpointResultsZip(c, summaryOf(c, frame));
      const key = runKey(ticket, [source], comparisonIdentity(c, frame).parametersSha256, CHECKPOINT_METHOD);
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

  openCheckpointDialog({
    crsLabel: crs,
    unitLabel: unit,
    compare: (rows, tolerance, meaning) => {
      requireCurrentTerrain();
      current = compareCheckpoints(dtm, { x: ox, y: oy, z: oz }, rows, tolerance, meaning);
      holdCheckpointComparison({ comparison: current, layerId: inp.layerId ?? null, analysedBasis: inp.analysedBasis ?? null, crs, unit, terrainId, isStale: inp.isStale }, inp.onResultChange);
      return current;
    },
    save: (shown) => {
      requireCurrentTerrain();
      if (shown !== current) throw new Error(EARLIER);
      const { samples, summary, tolerance } = shown;
      triggerDownload(spreadsheetCsvBlob(checkpointResultsCsv(samples, summary, resultsCsvDecimals(tolerance))), `${stem}-checkpoints.csv`);
    },
    saveVersioned,
  });
}
